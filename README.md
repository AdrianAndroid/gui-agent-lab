# gui-agent-lab

「AI Agent 如何操作电脑与浏览器」的长期调研学习仓。

**定位**：不是库、不是产品，是**读源码的地方**。主仓只写三样东西——原理文档（`docs/`）、可读示例（`examples/`）、第三方源码的引用清单（`.gitmodules` + 本 README）。所有要研读的开源库都以 `git submodule` 形式钉住 commit 引用，主仓不存源码副本，按需同步。

## 目录结构

```text
gui-agent-lab/
├── README.md                  # 本文件：清单 / 同步命令 / 文档↔源码映射
├── .gitmodules                # 11 个第三方源码的 commit 引用
├── openspec/
│   ├── config.yaml
│   └── changes/init-gui-agent-lab/   # proposal / specs / design / tasks（OpenSpec 先行）
├── docs/
│   ├── 01-desktop-ax.md       # TCC / AXUIElement / AXObserver / CGEvent 注入 / 坐标与 Retina
│   ├── 02-browser-cdp.md      # 9222 / /json/list / JSON-RPC / 快照 / dispatchMouseEvent / iframe
│   ├── 03-visible-cursor.md   # SVG 叠加层 / 重注入 / 桌面轨迹与涟漪
│   ├── 04-agent-comparison.md # 三条通道 / browser-use / playwright-mcp / stagehand / skyvern
│   └── 05-codex-chrome-mechanism.md  # Codex 操作 Chrome 的逆向档案 + 我们的等价实现对照
├── engine/                    # 自有实现：能直接操作 Chrome（扩展 + 宿主 + 双语言 SDK）
├── examples/python/           # 首个示例：atomacos 读 AX 树 + 按 AXTitle 点按钮
└── third_party/               # 11 个 submodule（默认不检出，按需 init）
```

## 快速开始

```bash
# 1. 只要读文档，不需要下载任何第三方源码
cat docs/01-desktop-ax.md

# 2. 想读某个库的源码，只拉那一个（推荐，省时省空间）
git submodule update --init third_party/atomacos

# 3. 想全都要（browser-use / skyvern / stagehand 体积较大，耐心等）
git submodule update --init --recursive
```

## 子仓同步命令

| 目的 | 命令 |
|---|---|
| 首次拉取单个子仓 | `git submodule update --init third_party/<path>` |
| 同步该子仓到上游最新 | `git submodule update --remote third_party/<path>` |
| 全部初始化 | `git submodule update --init --recursive` |
| 查看当前锁定/落后状态 | `git submodule status` |
| 一次性把所有子仓推到上游最新 | `git submodule update --remote --merge` |

设计取舍：**默认钉 commit，不自动跟随上游**。调研仓的价值在于「写文档时看到的代码」能复现；需要新版本时显式 `--remote` 并在提交信息里说明。

## 自有工程：`engine/`（能直接操作 Chrome）

在学会了机制之后，本仓自己也有一份**可运行**的实现（不是文档，是代码）：

```bash
engine/install/install.sh                    # 装一次：native messaging 宿主 + token
node engine/host/main.js --channel port --port 9222   # 通道 A：调试端口
node engine/host/main.js --channel extension          # 通道 B：接管现有 Chrome（扩展）
engine/tests/run-all.sh --channel=port       # 一条命令验收（真点击、真输入、真截图）
```

- 观察：**无障碍树 + 元素索引**，默认返回 diff，动作后自动等待；
- 动作：点击/输入/设值/按键/滚动/截图/求值，索引过期直接报 `STALE_INDEX`；
- 两通道（调试端口 / 扩展 + native messaging）共用同一 SDK 与同一批断言；
- 依据与差距：`docs/05-codex-chrome-mechanism.md`（每条结论标 `[还原所见]/[文档所载]/[我们推断]`）。

细节见 [`engine/README.md`](engine/README.md) 与 [`engine/PROTOCOL.md`](engine/PROTOCOL.md)。

## 第三方源码（submodule）

> 路径下的目录非 clone 时不存在，需按上节命令 `--init`。

| # | submodule 路径 | 仓库 URL | 语言 | license | 用途 | 处理 |
|---|---|---|---|---|---|---|
| 1 | `third_party/atomacos` | https://github.com/daveenguyen/atomacos | Python | GPLv2 | AXUIElement 高层封装，桌面 AX 上手首个示例 | ✅ submodule |
| 2 | `third_party/axuielement-rs` | https://github.com/doom-fish/axuielement-rs | Rust | MIT OR Apache-2.0 | AXUIElement 安全绑定、AXObserver，贴底层读 | ✅ submodule |
| 3 | `third_party/SwiftAutoGUI` | https://github.com/NakaokaRei/SwiftAutoGUI | Swift | MIT | 鼠标/键盘/截屏/图像识别 + 可选浏览器 CDP | ✅ submodule |
| 4 | `third_party/browser-use` | https://github.com/browser-use/browser-use | Python | MIT | Agent 完整闭环（CDP），读架构 | ✅ submodule |
| 5 | `third_party/humanjs` | https://github.com/totigm/humanjs | Node/TS | MIT | 贝塞尔光标轨迹、拟人输入、可见光标叠加 | ✅ submodule |
| 6 | `third_party/cdpilot` | https://github.com/mehmetnadir/cdpilot | Node/单文件 | MIT | 零依赖纯 CDP，glow 边框/光标/点击涟漪视觉反馈 | ✅ submodule |
| 7 | `third_party/chrome-remote-interface` | https://github.com/cyrus-and/chrome-remote-interface | Node | MIT | 经典 1:1 CDP Node 绑定，学协议用 | ✅ submodule |
| 8 | `third_party/nodriver` | https://github.com/UltrafunkAmsterdam/nodriver | Python | AGPL-3.0 ⚠️ | 纯 CDP 无 Selenium，读实现（注意 AGPL 传染） | ✅ submodule（标注 AGPL） |
| 9 | `third_party/playwright-mcp` | https://github.com/microsoft/playwright-mcp | TS | Apache-2.0 | 无障碍树快照 + `@eN` 引用，Agent 对照 | ✅ submodule |
| 10 | `third_party/stagehand` | https://github.com/browserbase/stagehand | TS | MIT | act/observe/extract 三原语，CDP 引擎 | ✅ submodule |
| 11 | `third_party/skyvern` | https://github.com/skyvern-ai/skyvern | Python | AGPL-3.0 ⚠️ | Playwright+LLM+CV 对照（AGPL 仅学习，不商用嵌入） | ✅ submodule（标注 AGPL） |

### ⚠️ License 边界

`nodriver` 与 `skyvern` 是 **AGPL-3.0**：只在子仓里阅读实现，**不得**把它们的代码复制/改写入主仓产物或闭源产品。主仓 `examples/` 只依赖 MIT / GPLv2 的库（`atomacos`）与公开协议文档。其余库为 MIT / Apache-2.0 / 双许可，正常引用即可，但仍需保留版权声明。

### 读之前先知道的三件事（已核实）

1. **`cdpilot` 不是「一个 JS 文件」**：它是零依赖 Node CLI（`bin/cdpilot.js`）+ 一个单文件 Python 版（`src/cdpilot.py`，视觉反馈整套都在这里）。清单里的「Node/单文件」按实际仓库理解为「单一入口、零 npm 依赖」。
2. **`playwright-mcp` 是薄封装**：`index.js` 只 re-export `playwright-core` 的 `tools.createConnection`。a11y 快照与 `@eN` 引用的实现位于 Playwright 主仓 `packages/playwright-core/src/tools/mcp`（子仓 `src/README.md` 亦如此说明）。
3. **`browser-use` 自带纯 CDP 快路径**：`browser_use/ax.py` 的 `bu.state()/click()/type()` 不走 WebDriver；其注释明确说明「点击不发 `mouseMoved`」的取舍。

## 包管理器依赖（不进 submodule）

以下依赖通过包管理器分发，只记用途，不收源码：

| 依赖 | 渠道 | 用途 | 备注 |
|---|---|---|---|
| `pyobjc-framework-ApplicationServices` | pip | AXUIElement / AXObserver 的 Python 底层绑定 | `atomacos` 的传递依赖；直接读底层时单独装 |
| `pyautogui` | pip | 像素级键鼠兜底 | 只做「知道坐标但不知道语义」的兜底，别当主路径 |
| `playwright` | npm / pip | 浏览器自动化引擎 | `playwright-mcp`、`stagehand`、`skyvern` 的运行依赖；读源码不必装 |

> `axterminator`（Rust MCP）——协议非纯 MIT，**待核实**，本阶段不引入。详见 `openspec/changes/init-gui-agent-lab/design.md` 的「待核实」节。

## 文档 ↔ 源码映射

每篇文档都能落到具体子仓，避免「无源可依」的二手知识：

| 文档 | 章节 | 对应子仓路径 | 读哪里 |
|---|---|---|---|
| `docs/01-desktop-ax.md` | §4 两套封装 | `third_party/atomacos` | `atomacos/_a11y.py`（`__getattr__` 把属性名/动作名分发为 IPC 调用）、`atomacos/_converter.py`（AXValue → CGPoint/CGSize） |
| `docs/01-desktop-ax.md` | §4 常驻监听 | `third_party/axuielement-rs` | AXObserver 注册与 run loop 挂载部分 |
| `docs/01-desktop-ax.md` | §5 事件注入 | `third_party/SwiftAutoGUI` | 鼠标移动/点击/按键/截屏/图像匹配的原语实现 |
| `docs/02-browser-cdp.md` | §4 命令空间 | `third_party/chrome-remote-interface` | 协议 method → 函数的 1:1 映射层 |
| `docs/02-browser-cdp.md` | §7 三层抽象 | `third_party/nodriver`、`third_party/cdpilot` | 工程化连接管理 vs 单文件极简全流程 |
| `docs/03-visible-cursor.md` | §2 贝塞尔轨迹 | `third_party/humanjs` | 光标轨迹速度/抖动参数、拟人输入 |
| `docs/03-visible-cursor.md` | §2 注入与涟漪 | `third_party/cdpilot` | `src/cdpilot.py`（`cdpilot-glow-overlay` / `VISUAL_FEEDBACK_JS`）；另见 `skyvern/webeye/scraper/cursorOverlay.js` |
| `docs/04-agent-comparison.md` | §3 完整闭环 | `third_party/browser-use` | `browser_use/agent/loop.py`（主循环）、`agent/prompt.py`（快照进提示词）、`browser_use/ax.py`（纯 CDP 快路径） |
| `docs/04-agent-comparison.md` | §3 引用代替坐标 | `third_party/playwright-mcp` | 本子仓是薄封装（`index.js` 仅 re-export）；实现见 playwright 主仓 `packages/playwright-core/src/tools/mcp` |
| `docs/04-agent-comparison.md` | §3 三原语 | `third_party/stagehand` | `packages/sdk-ts/src/stagehand.ts`（`act` / `observe` / `extract`） |
| `docs/04-agent-comparison.md` | §3 DOM+CV 双路 | `third_party/skyvern` | `skyvern/forge/agent.py`、`webeye/scraper/scraper.py`、`webeye/actions/` |

## 示例

`examples/python/`（面向 macOS 编写；是否已实机验证见 `examples/python/README.md`）：

```bash
# 只读：打印前台/指定应用的 AX 树（需辅助功能授权）
python3 examples/python/read_ax_tree.py --app Finder --max-depth 3

# 定位按钮（默认 dry-run，不会真的点；加 --yes 才触发）
python3 examples/python/click_by_axtitle.py --app Finder --title Go
```

## 环境与平台事实

- 桌面侧能力（AX / ScreenCaptureKit / CGEvent）**仅 macOS 可用**；Windows 走 UIA，Linux 走 AT-SPI2，本仓暂不提供这两平台源码，只在 `docs/01-desktop-ax.md` §7 做对照。
- 浏览器侧能力（CDP）跨平台一致，`--remote-debugging-port=9222` 即可。
- 桌面侧的硬前提是 TCC 授权（辅助功能 / 屏幕录制），程序无法自动获得，且授权变更后通常要重启宿主程序。

## 变更流程（OpenSpec 先行）

本仓所有结构性改动都走 OpenSpec：`openspec/changes/<change-name>/` 下先写 `proposal.md` → `specs/<capability>/spec.md`（ADDED/MODIFIED/REMOVED + GIVEN/WHEN/THEN）→ `design.md` → `tasks.md`，再落地代码。

```bash
openspec list                      # 当前有哪些 change
openspec validate <change-name> --strict
openspec show init-gui-agent-lab
```

新增一个待研读的库 = 新建一个 change（关联 submodule + 在 README 表格加行 + 在对应文档加「读哪里」），不要往已归档的 change 里追加。
