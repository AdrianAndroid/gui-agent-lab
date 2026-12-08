# 04 · Agent 方案对照：观察、动作、坐标从哪来

> 对应源码：`third_party/browser-use`、`third_party/playwright-mcp`、`third_party/stagehand`、`third_party/skyvern`
> 本文只做架构层面对照，标注「公开行为观察」的部分不涉及任何内部实现细节。

## 1. 一条主线：三条通道

一个能操作电脑的 Agent，本质上只需要三件事：**观察 → 决策 → 注入**。差别全在「观察」用什么、注入走哪条通道：

| 通道 | 观察 | 注入 | 坐标来源 | 适用 |
|---|---|---|---|---|
| A. Computer Use（桌面） | 截屏 + AX 文本 + 窗口截图（Appshots） | 系统级键鼠（CGEvent / SendInput） | 视觉模型给的像素坐标 → 换算 | 任意 App、Canvas 自绘、跨 App 流程 |
| B. Browser Use 默认层 | DOM / 无障碍树快照 | 选择器或元素引用点击 | 浏览器布局引擎给的 rect | Web 任务，稳定且便宜 |
| C. 完整 CDP | 同上 + 原始协议（Network/Console/Emulation） | `Input.*` 原始事件 | 同上 | 需要深度控制/调试的 Web 任务 |

现实中的产品是三通道**并存**并按任务选路：Web 任务默认 B，遇到 B 打不通（Canvas 渲染、跨域怪异行为）降级 A；需要协议级能力时显式开 C。

### Codex 的三通道（公开行为观察）

- **① Computer Use**：截屏 + AX 文本 + 系统键鼠注入；有 Appshots（⌘⌘ 抓前台窗口）这类快捷观察入口。走的是通道 A。
- **② Browser Use 默认层**：读 DOM/无障碍树快照，按元素引用点，不截图猜点。走通道 B。
- **③ 开发者模式**（`Enable full CDP access`）：完整 CDP，**逐站授权**，管理员可禁用（`browser_use_full_cdp_access` 这类策略位）。CLI 侧走 Google Chrome DevTools MCP server。走通道 C。

值得抄的设计：**权限分级 + 逐站授权 + 管理员可禁**。这不是技术限制，是产品对「Agent 能干什么」的约束表达。

## 2. 四类应用，只有三类能拿到结构化信息

| 应用类型 | 例子 | 能拿到什么 | 通道 |
|---|---|---|---|
| 开放脚本字典 | Finder、Mail、部分 Adobe | AppleScript 命令与对象 | 脚本（最省事） |
| 标准控件 | 系统设置、原生 App | 完整 AX 树（role/title/value/action） | A（AX 部分） |
| Canvas 自绘 | Figma、Photoshop、Blender、游戏 | 基本只有像素 | A（纯视觉） |
| 浏览器 | Chrome/Safari/Electron | DOM + a11y 树 + CDP | B / C |

**Agent 的能力上限由「目标应用属于哪一类」决定**，而不是由模型多聪明决定。这也是为什么「通用 GUI Agent」在 Canvas 类应用上表现方差极大。

## 3. 四个浏览器 Agent 的定位差异

### `third_party/browser-use`（Python，MIT）—— 完整闭环

定位：给定任务，LLM 自己决定点哪、填什么。读它的价值在于**一个完整 Agent 循环怎么被工程化**：

| 想看什么 | 文件 |
|---|---|
| Agent 主循环 | `third_party/browser-use/browser_use/agent/loop.py` |
| 提示词组装（含快照怎么塞进上下文） | `third_party/browser-use/browser_use/agent/prompt.py` |
| 动作与结果的数据结构 | `third_party/browser-use/browser_use/agent/views.py` |
| 浏览器会话/CDP 连接 | `third_party/browser-use/browser_use/browser/browser.py`、`browser/local.py` |
| 「ultrafast」纯 CDP 快捷路径 | `third_party/browser-use/browser_use/ax.py`（`bu.state()` / `bu.click(id)` / `bu.type(id, text)`） |
| 工具注册与执行 | `third_party/browser-use/browser_use/tools.py` |

一个已核实的工程细节（写在 `ax.py` 顶部注释里）：它的快捷键路径**点击时不发 `mouseMoved`**，因此
`mouseover` / `mouseenter` / `:hover` 会在 press 时触发，但 `mousemove` 监听器**不会**触发。
这正是 `02-browser-cdp.md` §5 提到的「不要以为按下了就等于 hover 过了」——成熟库是显式取舍，而不是疏漏。

它最值得抄的是**快照压缩策略**：怎么把一棵巨大的 DOM 剪成模型能吃的 token 预算。

### `third_party/playwright-mcp`（TS，Apache-2.0）—— 无障碍树 + `@eN` 引用

定位：把浏览器能力通过 MCP 暴露给任意 LLM 客户端。核心设计：

- 观察 = **a11y 树快照**，给每个可交互元素编一个稳定引用（`@e1`、`@e2`…）。
- 执行 = 用这个引用点，而不是让模型算坐标或写选择器。

这是当前「Agent 与页面交互」最省心的表示法：**引用代替坐标**。模型不需要会写 CSS 选择器，也不需要知道像素。

> ⚠️ 读源码前必须知道（已核实）：这个子仓是**薄封装**，`index.js` 只有
> `const { tools } = require('playwright-core/lib/coreBundle')`。真正的 MCP 工具实现（含 a11y 快照与 `@eN` 解析）
> 在 Playwright 主仓：`microsoft/playwright` → `packages/playwright-core/src/tools/mcp`（子仓 `src/README.md` 也这么写）。
> 所以读这个子仓只能拿到「分发/入口」层，要看实现得去主仓。若后续需要，另行以 submodule 关联 playwright 主仓。

### `third_party/stagehand`（TS，MIT）—— 三原语

定位：把「AI 操作网页」收敛成三个动词：

| 原语 | 语义 | 签名所在 |
|---|---|---|
| `act` | 执行一个动作（自然语言 → 具体操作） | `packages/sdk-ts/src/stagehand.ts`（`act(instruction: string \| Action)`） |
| `observe` | 观察当前页面可做什么（返回候选动作集合） | 同上（`observe(...)`） |
| `extract` | 按结构抽取数据（带 schema） | 同上（`extract<Schema extends z.ZodType>`，用 zod 描述结构） |

底层仍是 CDP 驱动的浏览器（`packages/sdk-ts/src/cdpClient.ts`、`browser/localBrowser.ts`），且仓库是 pnpm monorepo：
`packages/sdk-ts`（TS SDK）、`packages/sdk-python`（Python SDK）、`packages/protocol`、`packages/extension`。
读它的价值：**API 设计**。把无边界的「操作网页」收成三个可组合的动词，是让 Agent 可控的关键一步。

### `third_party/skyvern`（Python，AGPL-3.0 ⚠️）—— Playwright + LLM + CV 混用

定位：工作流级自动化。与前面几个的差别是**不只靠 DOM**：当 DOM 表达不了（Canvas、图片按钮、奇怪的自绘控件）时会引入视觉模型定位，即 DOM 与 CV 双路。

源码落点（已核实）：

| 想看什么 | 文件 |
|---|---|
| 页面抓取 / DOM 序列化 | `third_party/skyvern/skyvern/webeye/scraper/scraper.py`、`scraped_page.py`、`domUtils.js` |
| 动作解析与执行 | `third_party/skyvern/skyvern/webeye/actions/`（`handler.py`、`parse_actions.py`、`action_types.py`） |
| 浏览器引擎/会话管理 | `third_party/skyvern/skyvern/webeye/browser_engine.py`、`browser_manager.py`、`cdp_transport.py` |
| Agent 主循环 / Computer Use 变体 | `third_party/skyvern/skyvern/forge/agent.py`、`computer_use_agent.py`、`agent_functions.py` |
| 录制时的可见光标（点 + 拖尾 + 点击环） | `third_party/skyvern/skyvern/webeye/scraper/cursorOverlay.js`，见 `03-visible-cursor.md` §2 |

读它的价值：看清「DOM 优先、视觉兜底」这条工程实践在真实产品里怎么落地（以及它因此带来的复杂度）。**AGPL，仅阅读实现，不要把代码嵌进闭源产品。**

## 4. 横向对照

| | 观察主通道 | 动作表示 | 闭环程度 | license | 读它学什么 |
|---|---|---|---|---|---|
| `browser-use` | DOM/a11y 快照 | 元素索引 | 完整（含提示词与规划） | MIT | 快照压缩、循环工程化 |
| `playwright-mcp` | a11y 树 | `@eN` 引用 | 半（MCP 工具层） | Apache-2.0 | 引用代替坐标、MCP 接口设计 |
| `stagehand` | DOM | 三原语（act/observe/extract） | 半（SDK 原语） | MIT | API 抽象粒度 |
| `skyvern` | DOM + 视觉 | 混合 | 完整（工作流） | AGPL-3.0 | DOM/Vision 双路兜底 |
| `nodriver` | 原始 CDP | 原始事件 | 无（是绑定层） | AGPL-3.0 | 协议→工程 |
| `cdpilot` | 原始 CDP | 原始事件 + 视觉反馈 | 最小闭环 | MIT | 极简全流程模板 |

## 5. 选型建议（如果自己写一个）

1. **先做通道 B**：a11y 树快照 + 元素引用。80% 的 Web 任务在这一层就够，且成本最低。
2. **把「引用 → 坐标 → 事件」抽成一层**，让坐标只出现在这一层里（也方便同时挂可见光标）。
3. **通道 C 做成开关**而非默认：默认层省 token、好审计；完整 CDP 按站授权。
4. **通道 A 作为兜底**，别当主路径：它贵、慢、坐标不稳，但能覆盖剩下那 20%。
5. **观察结果要能被验证**：动作后截一次图或读一次状态，「点到了吗」必须闭环，不能发完事件就当成功。

## 6. 与前三篇的对应关系

| 本文概念 | 深入文档 |
|---|---|
| Computer Use 的截屏 + AX 文本 | `01-desktop-ax.md`（TCC / AXUIElement / CGEvent） |
| Browser Use / 完整 CDP | `02-browser-cdp.md`（9222 / JSON-RPC / dispatchMouseEvent） |
| 动作可视化 | `03-visible-cursor.md`（SVG 叠加层 / 轨迹 / 涟漪） |

## 7. 源码索引汇总（四个 Agent 各自的「入口」）

| 子仓 | 一句话定位 | 从哪个文件开始读 |
|---|---|---|
| `third_party/browser-use` | 完整 Agent 闭环（MIT） | `browser_use/agent/loop.py` → `agent/prompt.py` → `browser_use/ax.py` |
| `third_party/playwright-mcp` | MCP 导出层（Apache-2.0），**薄封装** | `index.js`（仅 re-export）；实现去 playwright 主仓 `packages/playwright-core/src/tools/mcp` |
| `third_party/stagehand` | 三原语 SDK（MIT） | `packages/sdk-ts/src/stagehand.ts`（`act` / `observe` / `extract`） |
| `third_party/skyvern` | 工作流级 + DOM/CV 双路（AGPL-3.0 ⚠️） | `skyvern/forge/agent.py` → `skyvern/webeye/scraper/scraper.py` → `webeye/actions/` |
