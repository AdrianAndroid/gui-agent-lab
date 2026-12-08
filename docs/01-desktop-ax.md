# 01 · 桌面原生：无障碍树、观察与注入

> 对应源码：`third_party/atomacos`（Python 高层封装）、`third_party/axuielement-rs`（Rust 安全绑定 + AXObserver）、
> `third_party/SwiftAutoGUI`（Swift 侧键鼠/截屏/图像匹配完整实现）
> 平台：本文以 macOS 为主，末尾给出 Windows UIA / Linux AT-SPI2 的对照。

## 1. 桌面 Agent 的两条观察路径

| 路径 | 拿到什么 | 优点 | 代价 |
|---|---|---|---|
| ① 无障碍树（AXUIElement） | 控件角色、标题、值、位置、可执行动作 | 结构化、语义明确、坐标由系统给，点得准 | 需要辅助功能授权；不是所有应用都暴露完整树 |
| ② 纯视觉（截屏 + 视觉模型） | 像素 | 对 Canvas 自绘应用（Figma / PS / 游戏）唯一可行 | 慢、贵、坐标靠猜、分辨率/缩放敏感 |

判断用哪条路的实用规则：

- 标准 AppKit/UIKit 控件（按钮、输入框、列表、菜单）→ 优先 ①，命中率高且稳定。
- 应用自带 AppleScript 脚本字典（少数老牌应用，如 Finder、Mail、部分 Adobe）→ 直接走脚本，比模拟点击更稳。
- Figma / Photoshop / Blender / 游戏 / 远程桌面渲染区域 → 只能 ②，因为 AX 树在这些自绘区域里几乎是空的。
- 再兜底才是「像素级键鼠」（`pyautogui` 那一层）：知道绝对坐标但不知道语义时用。

## 2. 权限模型（TCC）：这是第一个坑

macOS 把「读别人的窗口内容」「模拟输入」都归到 TCC（Transparency, Consent, and Control）管理：

| 能力 | 授权项 | 用途 |
|---|---|---|
| 读 AX 树 | 辅助功能（Accessibility） | 遍历控件、读标题、发 AXPress |
| 截屏 / 抓窗口 | 屏幕录制（Screen Recording） | ScreenCaptureKit / CGWindowListCreateImage |
| 模拟键鼠 | 辅助功能（Accessibility） | CGEventPost |
| 控制浏览器 | 无需 TCC | 走 CDP，纯 socket |

关键事实：

- 授权是**按「调用方 App」**授予的，不是按脚本。终端里跑 `python3` 时，被授权的是终端（iTerm/Terminal）或该 Python 解释器；换一个宿主程序就要重新授权。
- 授权**不可由程序自动授予**，只能弹系统面板让用户点：`AXIsProcessTrusted()` 只读；要弹面板需带 `kAXTrustedCheckOptionPrompt` 调 `AXIsProcessTrustedWithOptions`。
- 未授权时读 AX 不会抛异常，而是返回空树或错误码 `-25211 (kAXErrorAPIDisabled)`，非常容易误判为「窗口没有控件」。所以任何示例第一步都应该是检查授权并打印引导。
- 授权变更后**通常需要重启进程**（部分场景需要重启宿主 App），因为 TCC 结果在进程内被缓存。

## 3. AXUIElement 数据结构

一个 `AXUIElement` 是一个跨进程句柄，本身不携带数据；所有字段都要**逐项 IPC 拉取**。可把它想成「一张挂在别的进程里的对象引用 + 一个小型属性字典」。

常用属性（attribute）：

| attribute | 说明 |
|---|---|
| `kAXRoleAttribute` / `kAXSubroleAttribute` | 角色字符串（`AXButton`、`AXTextField`、`AXRow`…）。macOS 用**字符串**表示角色，不像 Windows 用枚举 |
| `kAXTitleAttribute` | 控件标题（按钮文字、窗口标题） |
| `kAXValueAttribute` | 值（输入框内容、滑块位置、复选框状态） |
| `kAXDescriptionAttribute` | 辅助描述，有时是唯一的语义来源 |
| `kAXPositionAttribute` / `kAXSizeAttribute` | `AXValue` 包装的 CGPoint / CGSize，屏幕坐标系 |
| `kAXChildrenAttribute` | 子节点数组（递归即得整棵树） |
| `kAXParentAttribute` | 反向指针，可用来从焦点回溯窗口 |
| `kAXFocusedAttribute` / `kAXEnabledAttribute` | 焦点/可用状态 |
| `kAXIdentifierAttribute` | 部分应用给的稳定 id（比 title 更适合定位） |

常用动作（action）：`kAXPressAction`（最常用的「点击」）、`kAXIncrementAction` / `kAXDecrementAction`（滑块、步进器）、`kAXShowMenuAction`、`kAXConfirmAction`。

### 遍历的真实成本

拉一整棵树是 **N 个控件 × M 个属性次 IPC**。一个复杂的 Electron 应用（VS Code、Slack）可以轻松到几千个节点，全量拉取会明显卡顿。三个必做优化：

1. **只拉需要的属性**：先 `role` + `title` 过滤，命中目标再拉 `position` / `size`。
2. **限制深度**：窗口 → 顶层容器 → 有意义的子层，不要无脑递归到叶子。
3. **优先走通知而不是轮询**：`AXObserver` 订阅 `kAXLayoutChangedNotification` / `kAXFocusedUIElementChangedNotification` / `kAXValueChangedNotification`，只在变化时重拉。

顺手记录一个 macOS 与 Windows 的结构性差异：Windows UIA 支持 **CacheRequest 预取整棵树**（一次 IPC 拿回批量结构）并有 control pattern（Invoke/Value/Toggle 分模式调用）；macOS AX 没有等价的一等公民批量预取，只能按节点、按属性拉。这是 macOS 桌面 Agent 在复杂应用上更慢的根因之一。

## 4. 两套封装怎么选

### `third_party/atomacos`（Python，GPLv2）

把 AXUIElement 包成近似 Qt/Web 的 `Application → Window → Sheet/Panel → 控件` 对象树，属性用 attribute 直接取值，找控件用 `findFirst(AXTitle="Save")` 这类谓词。适合**上手第一个示例**和写一次性脚本，代价是每次属性访问都可能触发 IPC，且异常处理较薄。

```python
app = atomacos.getAppRefByLocalizedName("Finder")
win = app.windows()[0]
win.findFirst(AXRole="AXButton").press()
```

### `third_party/axuielement-rs`（Rust，MIT OR Apache-2.0）

提供 Type-safe 的 `AXUIElement` 绑定与 `AXObserver` 封装（回调注册、run loop 挂载）。适合**要读协议底层**、或要做一个不会因为 GIL/解释器卡顿而丢事件的监听器。Rust 侧写出来的 CLI/MCP 服务也更容易长跑。

选型建议：**先 atomacos 把链路摸通，再 axuielement-rs 读实现与做常驻监听**。两者最终都落到同一套 `AXUIElementCopyAttributeValue` / `AXUIElementPerformAction`。

## 5. 事件注入：CGEvent

AX 动作（`AXPress`）走的是**语义层**：应用收到的是「按下这个按钮」，不经过鼠标。很多场景（拖拽、Canvas 绘制、hover 菜单、游戏）语义层给不了，必须走**事件层**：

| API | 作用 |
|---|---|
| `CGEventCreateMouseEvent(src, type, point, button)` + `CGEventPost(kCGHIDEventTap, e)` | 投递鼠标事件（`mouseMoved` / `mouseDown` / `mouseUp` / `mouseDragged` / scroll） |
| `CGWarpMouseCursorPosition(point)` | 直接搬光标（不产生事件） |
| `CGEventCreateKeyboardEvent` + `CGEventKeyboardSetUnicodeString` | 键盘事件；中文/emoji 必须走 unicode string 而不能只发 keycode |
| `CGEventSetIntegerValueField(e, kCGMouseEventClickState, n)` | 双击=2、三击=3；不发该字段就永远只是单击 |

坐标系：CGEvent 用**全局屏幕坐标，原点在主屏左上角，单位是点（point）不是像素**。三个必踩的坑：

1. **Retina 缩放**：截屏拿到的是像素（2x），`CGEvent` 要的是点。必须除以 `NSScreen.backingScaleFactor`，否则点的位置永远偏右下 2 倍。
2. **多屏**：副屏可能在主屏左侧（负坐标）或上方。要遍历 `NSScreen.screens` 找包含该点的屏幕并取其 `backingScaleFactor`，不能全局用一个缩放比。
3. **菜单栏/外接屏的坐标原点**：混用 AX 坐标（点是屏幕坐标系）与截图像素坐标时，最容易在副屏出错。

## 6. Web 前端类应用的特殊性

Electron / Tauri / WebView 应用同时存在两套树：AX 树（粗，往往只有一个 `AXWebArea`）和内部 DOM。能连 CDP 就走 CDP（见 `02-browser-cdp.md`），连不上再回退 AX 或视觉。这也是「桌面通道」与「浏览器通道」在实现上会互相渗透的原因。

## 7. 三平台无障碍对照

| | macOS | Windows | Linux |
|---|---|---|---|
| API | AXUIElement（Carbon/AX） | UIA（UI Automation） | AT-SPI2（D-Bus） |
| 角色表示 | 字符串（`AXButton`） | 枚举 + ControlType | 字符串角色名 |
| 整树预取 | 无等价能力，逐节点拉 | 有 CacheRequest，可批量 | 中等，逐节点但走 D-Bus 批量接口 |
| 动作模型 | AXAction 列表（字符串） | Control Pattern（Invoke/Value/Toggle…） | Action 接口（字符串动作名） |
| 授权 | TCC（辅助功能） | 无（默认开，UAC 提权除外） | 需开 accessibility bus，无授权弹窗 |

结论：**Windows 的结构化能力最强，macOS 的语义最干净但最慢，Linux 居中**。跨平台 Agent 想复用同一套「观察」抽象，必须容忍这三者在树深与属性命名上的巨大差异。

## 8. 源码索引（路径已核实）

`git submodule update --init third_party/atomacos third_party/axuielement-rs third_party/SwiftAutoGUI` 后可直接对照：

| 想读什么 | 文件 |
|---|---|
| 属性名/动作名怎么变成 IPC | `third_party/atomacos/atomacos/_a11y.py`（`__getattr__` 分发 → `_get_ax_attribute` / `_perform_ax_actions`） |
| AXValue 怎么解成坐标 | `third_party/atomacos/atomacos/_converter.py`（`CGPoint` / `CGSize` / `CGRect` namedtuple） |
| TCC 授权怎么查 | `third_party/atomacos/atomacos/_a11y.py`（`axenabled()` → `AXIsProcessTrusted`） |
| 搜索谓词怎么实现 | `third_party/atomacos/atomacos/_mixin/_search.py`（`findFirstR` / `findAllR`） |
| AXObserver 注册与回调 | `third_party/axuielement-rs/src/ax_observer.rs`、`src/observer/`、示例 `examples/02_axobserver_basic.rs` |
| 异步通知流（不用自己跑 run loop） | `third_party/axuielement-rs/src/async_api.rs`、`examples/11_async_notification_stream.rs` |
| 进程信任状态 | `third_party/axuielement-rs/src/process_trust.rs`、`examples/10_process_trust_status.rs` |
| 键鼠注入 / 缓动函数 | `third_party/SwiftAutoGUI/Sources/SwiftAutoGUI/Input/TweeningFunction.swift`、`Sources/SwiftAutoGUI/Core/InputEvent.swift` |
| 截屏 | `third_party/SwiftAutoGUI/Sources/SwiftAutoGUI/Screen/Screenshot.swift` |
| 模板匹配（视觉定位） | `third_party/SwiftAutoGUI/Sources/ImageRecognition/TemplateMatcher.swift` |
| AX 搜索的 Swift 侧实现 | `third_party/SwiftAutoGUI/Sources/SwiftAutoGUI/Accessibility/AXSearch.swift` |

## 9. 落地检查清单

- [ ] 启动先查 `AXIsProcessTrusted()`，未授权就打印引导而不是静默返回空树
- [ ] 遍历限深 + 只拉需要的属性
- [ ] 坐标统一：内部一律用「点」，只在截屏边界做 scale 换算
- [ ] 双击/右键要显式设置 `clickState` / button
- [ ] 常驻监听用 AXObserver，不要 `while True: 重拉整树`
