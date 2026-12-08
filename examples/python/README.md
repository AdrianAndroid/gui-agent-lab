# examples/python

桌面 AX 通道的最小可读示例。两个脚本都**面向 macOS**编写，都先检查辅助功能授权再动手。

## 文件

| 文件 | 作用 | 危险度 |
|---|---|---|
| `read_ax_tree.py` | 限深打印前台/指定应用的 AX 树（角色、标题、值、坐标、尺寸） | 只读，安全 |
| `click_by_axtitle.py` | 按 `AXRole` + `AXTitle` 定位控件，并可用 `Press` 语义动作触发 | **默认 dry-run**，加 `--yes` 才会真点 |

## 依赖与前提

1. **系统**：macOS（AX / CGEvent 仅在 macOS 存在）。
2. **Python 包**：`atomacos`（含 `pyobjc-core`、`pyobjc-framework-{Cocoa,Quartz,ApplicationServices,CoreText}`）。
   ```bash
   # 方式一：用子仓源码（推荐，脚本会自动把 third_party/atomacos 塞进 sys.path）
   git submodule update --init third_party/atomacos
   pip install pyobjc-framework-ApplicationServices pyobjc-framework-Quartz \
               pyobjc-framework-Cocoa pyobjc-framework-CoreText pyobjc-core

   # 方式二：直接用 PyPI 包（依赖一次装齐）
   git submodule update --init third_party/atomacos
   pip install atomacos
   ```
3. **TCC 授权**：系统设置 → 隐私与安全性 → 辅助功能 → 勾选**运行脚本的宿主程序**（Terminal / iTerm / 你的 .app），然后**重启该宿主程序**。
   未授权时 `AXIsProcessTrusted()` 为 false，脚本会直接报错退出，不会静默返回空树。

## 用法

```bash
python3 read_ax_tree.py                                  # 前台应用
python3 read_ax_tree.py --app 访达 --max-depth 3          # 指定应用（见下方「本地化名称」坑）
python3 read_ax_tree.py --max-depth 6 --max-children 30 --max-nodes 2000

python3 click_by_axtitle.py --app 访达 --title 前往 --role AXMenuBarItem          # dry-run
python3 click_by_axtitle.py --app 访达 --title 前往 --role AXMenuBarItem --yes    # 真按
```

## 验证状态（真实记录，未跑通的部分不会写成「已跑通」）

验证环境：`Darwin 27.2.0 arm64`（Apple Silicon），`/tmp/gal-venv` 内 `Python 3.13.13`，
`atomacos` 由 `third_party/atomacos` 子仓源码导入（`__version__ 3.3.0` 的依赖，源码为子仓当前 commit），
宿主程序已获辅助功能授权。

| 脚本 | 结果 | 证据 |
|---|---|---|
| `read_ax_tree.py`（前台应用） | ✅ 跑通 | 打印 `AXApplication 通知中心` / `AXMenuBar` 及其 `AXMenuBarItem` 子节点，带真实坐标（如 `@(0,0) 1728x33`） |
| `read_ax_tree.py --app 访达` | ✅ 跑通 | 打印访达菜单栏 + `AXScrollArea 桌面` + 桌面 `AXImage` 图标节点 |
| `click_by_axtitle.py`（dry-run） | ✅ 跑通 | 输出 `[0] AXMenuBarItem '前往' center=(250,16) actions=['Cancel', 'Press', 'Pick']` |
| `click_by_axtitle.py --yes`（真按） | ✅ 跑通 | `Press()` 后该 `AXMenu` 子节点数变为 25，首项 `['返回','前进','上层文件夹',…]`，即菜单确实被展开；随后已用 Esc 关闭 |

> 未验证的部分：`docs/` 中提到的 `ScreenCaptureKit` 截屏、`CGEvent` 级鼠标注入、多屏/Retina 缩放换算，
> 本次没有写示例脚本，因此**没有实机验证**，不要当成已验证结论。

## 踩到的真实坑（都是脚本里已处理或注释过的）

1. **`AttributeError` 不是 `atomacos.Error`**：控件不支持的属性（例如桌面上取 `AXSubrole` / `AXDescription`）抛的是
   `AttributeError`，因为 `atomacos` 会先比对该元素实际支持的 `ax_attributes` 列表。只 catch `atomacos.Error` 会崩。
2. **`--app` 用的是「本地化名称」**：中文系统里 Finder 是 `访达`，`--app Finder` 会抛
   `ValueError: Specified application not found in running apps.`。脚本已把它转成可读提示。
3. **`getRunningApps()` 返回的是 `NSRunningApplication`**，不是 AX 元素；要对它 `.localizedName()` / `.processIdentifier()`。
   真正拿 AX 元素是 `getAppRefByLocalizedName()` / `getAppRefByPid()`。
4. **动作名不带 `AX` 前缀**：`AXUIElementCopyActionNames` 返回的是 `Press` / `Pick` / `Cancel`，所以调用是
   `element.Press()`（大写 P）而不是 `press()`；属性名反过来都带 `AX`（`AXTitle`、`AXPosition`）。
5. **坐标单位是点（point）不是像素**：`AXPosition`/`AXSize` 是屏幕坐标点值。若拿去和 Retina 截图的像素比对，
   需要除以 `NSScreen.backingScaleFactor`，否则在副屏/Retina 上整体偏移。
6. **别全量递归**：`findAllR` 在每个节点上都要做多次跨进程 IPC。脚本默认 `--max-depth 4`、`--max-children 20`、
   `--max-nodes 400`，就是为了避免在 Electron 应用上卡死。

## 对应文档

- `docs/01-desktop-ax.md` §2（TCC 授权）、§3（AXUIElement 属性与遍历成本）、§5（语义动作 vs 事件注入）、§8（源码索引）
