# 02 · 浏览器：CDP 协议与 DOM/无障碍树快照

> 对应源码：`third_party/chrome-remote-interface`（1:1 协议映射，学协议首选）、
> `third_party/nodriver`（无 Selenium 的纯 CDP 实现，AGPL）、`third_party/cdpilot`（单文件极简实现）
> 协议权威参考：https://chromedevtools.github.io/devtools-protocol/

## 1. 为什么浏览器侧不走「截屏猜点」

浏览器自己就能给出「这个按钮在哪」。默认层应当是**读 DOM / 无障碍树快照 → 按选择器或元素引用点击**，截图只在兜底时用。原因：

- 元素位置由浏览器计算，滚动、缩放、iframe 偏移都已由布局引擎处理完。
- a11y 树自带语义（role、name、是否可点击），比像素更接近 Agent 需要的动作空间。
- 一次快照能覆盖整页，比逐块截屏便宜。

## 2. 开启 CDP：三行启动参数

```bash
# macOS 示例路径
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/cdp-profile-1 \
  --no-first-run --no-default-browser-check
```

要点：

- `--user-data-dir` 必须独立：默认 profile 已被用户正在使用的 Chrome 占用，直接开 9222 会连不上（Chrome 会复用已有实例而不开调试端口）。
- 端口扫描：`9222` 被占用时 Chrome 不会自动换到 9223，而是拒绝调试；Agent 侧应支持「探测 9222..9232」。
- 无头模式仍然可调试：`--headless=new` 也能开 9222。

## 3. 第一步：`GET /json/list`

```bash
curl -s http://127.0.0.1:9222/json/list
```

返回一组 target，每条含 `id` / `type` / `title` / `url` / `webSocketDebuggerUrl`。区分类型非常重要：

| type | 含义 | 用途 |
|---|---|---|
| `page` | 普通标签页 | 绝大多数操作目标 |
| `iframe` / `webview` | OOPIF（跨进程 iframe） | 需要在其中执行 JS 时必须单独 attach |
| `worker` / `service_worker` | 后台线程 | 一般不用 |
| `browser` | 浏览器级（`/json/version` 里也有） | `Target.*`、`Browser.*` 域 |

拿 `webSocketDebuggerUrl` 连 WebSocket，之后所有交互都是 JSON-RPC 2.0：

```json
{"id": 1, "method": "Runtime.evaluate", "params": {"expression": "1+1", "returnByValue": true}}
```

## 4. 命令空间速查

| 域 | 关键方法 | 用途 |
|---|---|---|
| `Target` | `getTargets` / `attachToTarget` / `createTarget` | 多标签、多会话管理 |
| `Runtime` | `evaluate` / `enable` / `callFunctionOn` | 执行 JS，拿选择器结果、拿 boundingRect |
| `DOM` | `getDocument` / `querySelector` / `getBoxModel` | 结构化 DOM，`getBoxModel` 直接给四角坐标（含 iframe 偏移补偿） |
| `Input` | `dispatchMouseEvent` / `dispatchKeyEvent` / `insertText` | 事件注入 |
| `Page` | `navigate` / `captureScreenshot` / `addScriptToEvaluateOnNewDocument` | 导航、截图、**导航后自动注入**（可见光标用） |
| `Network` / `Fetch` | — | 拦截、mock |
| `Accessibility` | `getFullAXTree` / `queryAXTree` | a11y 树快照（playwright-mcp 走的是这条路） |

### 「元素引用」两种取法

1. **选择器**：`Runtime.evaluate` 里 `document.querySelector(sel)`，再 `getBoundingClientRect()`。
2. **元素引用**：`DOM.getDocument` → `DOM.querySelector` 得到 `nodeId` → `DOM.getBoxModel(nodeId)`。这条路是浏览器内部算的，**不走页面 JS**，更不容易被页面 monkey-patch 掉。

## 5. 坐标：从 rect 到一次真实点击

```js
const r = el.getBoundingClientRect();
({ x: r.x + r.width / 2, y: r.y + r.height / 2 })   // 视口坐标，CSS px
```

然后：

```json
{"method":"Input.dispatchMouseEvent","params":{"type":"mouseMoved","x":120,"y":340}}
{"method":"Input.dispatchMouseEvent","params":{"type":"mousePressed","x":120,"y":340,"button":"left","clickCount":1,"buttons":1}}
{"method":"Input.dispatchMouseEvent","params":{"type":"mouseReleased","x":120,"y":340,"button":"left","clickCount":1,"buttons":0}}
```

必踩的坑：

1. **只有 pressed + released 才算一次点击**；且多数页面需要先有 `mouseMoved`，否则 hover 态/依赖 `mousemove` 的前端框架（很多下拉菜单）不展开。
2. **`buttons` 位掩码**：按下时 `1`，抬起时 `0`。写成常量会导致拖拽、右键菜单异常。
3. **坐标系是视口 CSS px**，不是设备像素。设备像素比（`devicePixelRatio` / `Emulation.setDeviceMetricsOverride`）会让人误乘 2。
4. **元素在视口外**：`getBoundingClientRect()` 给的是相对视口的负值或超出值，必须先 `el.scrollIntoView({block:'center'})` 再取一次 rect。
5. **被固定层遮挡**（cookie 弹窗、sticky header）：坐标是对的，但点到了覆盖层。Agent 需要判断「点击位置最顶层元素是不是目标」。
6. **iframe 偏移**：`rect` 是**相对该 iframe 自己的视口**的。点顶层页面必须加上 iframe 元素的 `getBoundingClientRect()` 偏移，并考虑逐层嵌套。跨进程 iframe（OOPIF）还需要 `Target.attachToTarget` 到那个 target 上执行，此时坐标系又回到它自己的视口。
7. **文本输入**：不要拼 `dispatchKeyEvent` 打字符串，用 `Input.insertText`；需要逐字符的输入法行为时才发 key 事件。

## 6. 快照策略：DOM vs a11y vs 截图

| 观察方式 | 得到 | 适合 | 缺点 |
|---|---|---|---|
| DOM 序列化（剔除 script/style，压缩） | 结构 + 属性 | 需要具体 CSS 选择器、要写精确脚本 | 长、token 多；语义弱（div 里套 div） |
| 无障碍树（`Accessibility.getFullAXTree`） | role/name/可交互性 + 后端 nodeId | Agent 决策（agent 只看「可点的东西」） | 不含视觉样式；部分站点 a11y 差 |
| 截图 + 视觉模型 | 像素 | 兜底、验证结果、视觉回归 | 慢、贵、坐标可能偏 |
| 元素标注截图（set-of-marks） | 截图 + 数字标签 | 给视觉模型一个可点的编号 | 需要额外注入与编号→节点映射 |

实践建议：**决策用 a11y 树，执行用元素引用/选择器，验证用截图**——三者各司其职，而不是选一个全包。

## 7. 三层抽象，读哪个

| 子仓 | 抽象层 | 读它的价值 |
|---|---|---|
| `third_party/chrome-remote-interface` | 从 `/json/protocol` 描述符**动态生成**每个 method 的绑定 | 看清「一个 method 一个函数」的直白绑法，最贴近协议文档 |
| `third_party/nodriver` | 纯 CDP、无 Selenium/WebDriver | 看清连接管理、target 选择、事件等待、反检测参数的工程化处理 |
| `third_party/cdpilot` | 零依赖 CLI（`bin/cdpilot.js`，另附单文件 Python 版） | 最少的量要做成「能点」的全流程 + 视觉反馈，适合当模板抄 |

**不要**从高层封装开始读：先看 `chrome-remote-interface` 的一两个 method 实现，再看 `cdpilot` 的全流程，最后看 `nodriver` 的工程细节。

## 8. 源码索引（路径已核实）

`git submodule update --init third_party/chrome-remote-interface third_party/nodriver third_party/cdpilot` 后可直接对照：

| 想读什么 | 文件 |
|---|---|
| HTTP 侧发现（`/json/list` / `/json/new` / `/json/version` / `/json/close`） | `third_party/chrome-remote-interface/lib/devtools.js`（`List` / `New` / `Version` / `Close`） |
| 协议描述符怎么变成 API | `third_party/chrome-remote-interface/lib/devtools.js`（`Protocol()` 拉 `/json/protocol`）+ `lib/api.js`（`decorate` 把 commands/events/types 解成对象） |
| WebSocket 收发与回调注册 | `third_party/chrome-remote-interface/lib/chrome.js`（`send` 与响应回调表）、`lib/websocket-wrapper.js` |
| 离线协议快照（读协议不用连浏览器） | `third_party/chrome-remote-interface/lib/protocol.json` |

## 9. 完整 CDP 权限（这是 Codex / 各类 Agent 的真实约束）

完整 CDP 的威力等价于「可以读写这个站点的一切」，因此产品层面通常加门禁：

- 浏览器侧「开发者模式」开关（例如 Codex 的 `Enable full CDP access`），需**逐站授权**，不是一次授权全网。
- 管理员可用企业策略禁用（如 `browser_use_full_cdp_access`）。
- 未开完整 CDP 时，Agent 退回到「默认层」：只读 DOM/无障碍树 + 受限动作，不暴露原始协议。

设计自己的 Agent 时同理：**把「观察」与「执行」都做成两级能力**，默认层窄权限、可用；完整 CDP 显式开启、有审计。

## 10. 落地检查清单

- [ ] 独立 `--user-data-dir`，探测端口而非硬编码
- [ ] 先 `/json/list` 选 `type=page`，处理多标签
- [ ] 元素定位优先 `DOM.getBoxModel`（不经页面 JS）
- [ ] 点击 = move + pressed + released，`buttons` 掩码正确
- [ ] 视口外先 `scrollIntoView` 再取 rect
- [ ] iframe 逐层补偏移；OOPIF 单独 attach
- [ ] 导航后重注入可见光标（见 `03-visible-cursor.md`）
