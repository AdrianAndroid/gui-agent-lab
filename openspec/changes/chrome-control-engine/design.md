# Design: chrome-control-engine（详细工程设计）

> 目标：一个**能直接运行、直接操作 Chrome** 的源代码工程；行为对齐 Codex 的浏览器控制层。
> 方法：先**还原**拿到参照实现（M0），再 **clean-room 写我们自己的等价实现**（M1–M4），最后用**差分测试逼平行为**（M5）。

---

## 1. 「一模一样」怎么定义，怎么验收

不靠主观感觉，靠三个可量化指标：

| 指标 | 定义 | 目标值 |
|---|---|---|
| **能力覆盖率** | Codex 文档登记的可观察能力中，我们实现并通过验收的比例 | ≥ 95%（明确排除项见 §1.1） |
| **差分一致率** | 同一页面 + 同一任务脚本，双引擎（Codex / 我们）在「快照节点集合、元素可交互性、动作序列、成功/失败、耗时量级」上的一致比例 | ≥ 90%（不一致项必须逐条登记原因） |
| **稳定性** | 连续 N=50 次自动化跑，无 flake 的比例 | ≥ 98% |

### 1.1 明确排除项（不追求一样）

- LLM 规划层、对话/问题卡片、云端插件体系、多语言文案、更新与遥测。
- 私有二进制逐字节行为（其 wasm、其 Rust 结构）。
- 其内部命名与日志格式。

---

## 2. 总架构

```
                     ┌──────────────────────────────────────────┐
  client SDK         │  engine/host (Node, 零依赖)               │
  (Python / Node)    │                                          │
  tab.ax.write() ────┼─▶ socket server (0600 + token)          │
  tab.ax.click(42)   │      │                                   │
  tab.cdp.send(...)  │      ├── TransportExt  ──stdio/NM──▶ 扩展(MV3, debugger) ──▶ CDP
                     │      └── TransportPort ──WebSocket────▶ Chrome(:9222)     ──▶ CDP
                     │      │                                   │
                     │   SnapshotEngine (a11y 树 + 索引 + diff)  │
                     │   ActionEngine   (语义优先, 坐标兜底)     │
                     │   WaitEngine     (动作后一致性)           │
                     │   AuditLog       (谁在什么时候点了什么)    │
                     └──────────────────────────────────────────┘
```

两种部署形态共用同一 `Engine` 内核，仅 `Transport` 不同。

---

## 3. 数据模型（跨语言契约，字段名固定）

```ts
// 快照
type Snapshot = {
  target: { id: string, title: string, url: string };
  takenAtMs: number;
  channel: "extension" | "port";
  mode: "ax" | "dom" | "screenshot";     // 观察方式，降级时变化
  nodes: AxNode[];                        // 全量时给出
  diff?: { added: AxNode[], removed: number[], changed: {index:number, fields:string[]}[] };
  truncated: boolean;                     // 是否因节点上限被截断
};

type AxNode = {
  index: number;                          // 本轮有效，动作后作废
  role: string;                           // button / textbox / link ...
  name: string;                           // 可见名（aria-label / 文本 / title）
  value?: string;
  states: string[];                       // ["disabled","focused","checked","expanded"]
  actionable: boolean;                    // 是否值得点/输入
  box?: { x:number, y:number, w:number, h:number };  // 视口 CSS px
  center?: { x:number, y:number };
  extra?: Record<string, unknown>;        // href / placeholder / inputType
};

// 动作结果：每个动作都返回「动作是否生效」的证据，而不是 void
type ActionResult = {
  ok: boolean;
  effect: "navigation" | "dom-change" | "focus" | "value-change" | "none" | "unknown";
  observed: { urlChanged?: boolean, nodesAdded?: number, nodesChanged?: number };
  elapsedMs: number;
  waitedMs: number;
  fallback?: "screenshot" | "runtime-click" | "key-events";
};

// 错误：一律结构化，不抛裸异常
type EngineError = {
  code: "NOT_CONNECTED" | "NO_TARGET" | "STALE_INDEX" | "TIMEOUT" | "UNAUTHORIZED"
      | "CDP_ERROR" | "AX_EMPTY" | "NOT_ACTIONABLE" | "OVERLOADED" | "INTERNAL";
  message: string;
  hint?: string;                          // 给人看的下一步
  cdp?: { method: string, error?: unknown };
};
```

---

## 4. 协议（JSON-RPC 2.0 over Unix socket，换行分隔）

| 方法 | 参数 | 返回 |
|---|---|---|
| `engine.status` | — | `{version, channel, chromeVersion, targets}` |
| `tabs.list` | — | `Tab[]`（含 `id/title/url/active`） |
| `tabs.get` | `{tabId?}` | `Tab`（缺省取活动标签） |
| `tab.navigate` | `{url, waitUntil}` | `ActionResult` |
| `tab.ax.write` | `{mode?: "state"\|"screenshot"\|"both", disableDiffing?, maxNodes?}` | `Snapshot` |
| `tab.ax.click` | `{index, opts?:{modifiers,holdMs,clicks}}` | `ActionResult` |
| `tab.ax.type` | `{index?, text, opts?:{perCharMs}}` | `ActionResult` |
| `tab.ax.setValue` | `{index, value}` | `ActionResult` |
| `tab.ax.pressKey` | `{index?, keys, opts?:{holdMs}}` | `ActionResult` |
| `tab.ax.scroll` | `{index?\|point?, direction, amount}` | `ActionResult` |
| `tab.ax.select` | `{index, optionName}` | `ActionResult` |
| `tab.screenshot` | `{format?, clip?, scale?}` | `{pngBase64, w, h}` |
| `tab.eval` | `{expression, awaitPromise?, worlds?}` | `unknown` |
| `tab.cdp.send` | `{method, params}` | CDP 原始返回（受 allowlist 约束） |
| `tab.cdp.events` | `{sinceCursor?, methods?, limit?}` | `{cursor, events[], hasMore}` |

**编码约定**：`element_index` 只在当轮快照有效；传入过期索引必返回 `STALE_INDEX`（带 `hint: "call tab.ax.write again"`），不静默点击错误目标。

---

## 5. M0 · 还原与参照档案（写代码之前必须先做）

目的：把「猜」换成「看」。产出物是**档案**，不是产品代码。

| 步骤 | 命令（craft-anything） | 产出 | 判定标准 |
|---|---|---|---|
| M0.1 扩展源码还原 | `js-sources-restore <扩展目录>` | 可读 JS 源码树 | 能定位到：快照生成、索引编号、diff、动作后等待、overlay 注入 |
| M0.2 wasm 职责判定 | `js-sources-restore` + `web-modules-trace` + 导出表 | 结论：自建 AX / 后处理 CDP 树 | 能用一段话说清它输入什么、输出什么 |
| M0.3 宿主鉴权与帧格式 | `native-function-pseudocode` on `PeerAuthorizer::authorize_unix_stream`、`UnixSocketServer::bind`、`UnixSocketReader::receive` | 伪 C 摘录 + 流程图 | 说清 socket 路径规则、长度前缀/分隔符、鉴权失败返回什么 |
| M0.4 队列与背压 | `native-function-pseudocode` on `ClientWriterRegistry::{with_queue_limits,evict_if_same,broadcast}` | 参数与驱逐策略 | 给出具体上限数值 |
| M0.5 档案落盘 | 写 `docs/05-codex-chrome-mechanism.md` | 每条结论标 `[还原所见]` / `[文档所载]` / `[我们推断]` | 三类来源可区分，别人能复核 |

**M0 完成判据**：档案里「我们推断」的行数 ≤ 20%。

---

## 6. 快照引擎（SnapshotEngine）

### 6.1 主路径（mode = "ax"）

1. `Accessibility.enable`（幂等），`Accessibility.getFullAXTree` 取全树。
2. 过滤：`ignored`、`role in {none, generic, InlineTextBox}` 且无名者折叠；保留有 `name`、`role` 可交互、或含 `value` 的节点。
3. 几何：对每个候选 nodeId 调 `DOM.getBoxModel`（**不走页面 JS**，避免被 monkey-patch），得视口四角 → `box` 与 `center`；在视口外/零面积者仍保留，但 `actionable=false`。
4. 可见性：`role in {button,link,textbox,checkbox,select,menuitem}` 视为 `actionable`；`disabled` 进 `states`。
5. 编号：过滤后按文档顺序 `index = 1..N`。
6. 截断：超过 `maxNodes`（默认 500）时截断并置 `truncated=true`，附「被截断的角色分布」，避免模型误判。
7. diff：以 `role + name + box 中心取整` 为节点指纹，与上一轮比较；默认只回 `added/removed/changed`。

### 6.2 降级路径

| 触发 | mode | 行为 |
|---|---|---|
| AX 树过滤后为空，或 `role=generic` 占比 > 95%（Canvas 应用） | `screenshot` | 截图 + 网格坐标标注 + `ActionResult.fallback="screenshot"` |
| `Accessibility` 域不可用（旧版/被禁） | `dom` | `DOM.getDocument` + 遍历，自建精简树（字段同上） |

**绝不**在降级时把「没观察到」写成「空页面」。

---

## 7. 动作引擎（ActionEngine）

| 动作 | CDP 序列 | 兜底 |
|---|---|---|
| click | `DOM.scrollIntoViewIfNeeded` → `DOM.getBoxModel` → `Input.dispatchMouseEvent`(moved,pressed,released；`button:left`,`buttons:1→0`,`clickCount:1`) | `Runtime.callFunctionOn` 调 `node.click()`，置 `fallback="runtime-click"` |
| 双击/右键/长按 | 同上并设 `clickCount:2` / `button:right` / pressed 后 `holdMs` 再 released | — |
| type | `DOM.focus` → `Input.insertText`（中文/emoji 必走此路） | 逐字 `dispatchKeyEvent`，置 `fallback="key-events"` |
| setValue | focus → `Runtime.callFunctionOn` 设 `value` 并派发 `input`/`change` | `AX value` setter |
| pressKey | `Input.dispatchKeyEvent`(keyDown,char?,keyUp)，支持 `super+c` 风格 | — |
| scroll | `Input.dispatchMouseEvent`(mouseWheel，`deltaY`) 或 `DOM.scrollIntoViewIfNeeded` | `Runtime` 里 `window.scrollBy` |
| select | focus → `pressKey` 导航 + `Return`，或 `Runtime` 设置 `selectedIndex` 后派发 `change` | — |

### 7.1 动作后一致性（WaitEngine）

`awaitStable({timeoutMs=4000, quietMs=250})` 组合判定，任一满足即返回：
- 没有进行中的导航（`Page.frameStartedLoading` 未配对 `frameStoppedLoading`）
- DOM 静默 ≥ `quietMs`（`DOM.documentUpdated` 之外的变更计数不变）
- 目标节点发生 `effect` 可解释的变化（例如 `value-change`、`focus`）

返回时把 `elapsedMs/waitedMs` 写进 `ActionResult`，便于差分测试对比等待策略。

---

## 8. 传输层

### 8.1 TransportPort（9222，M1 交付）

- `GET /json/list` 发现 target；`WebSocket` 手写帧（client→server 必须掩码、支持 16/64 位长度、分片重组）。
- JSON-RPC：`id` 单调递增、响应配对、事件分发（`sessionId` 兼容 flat mode）。
- 无扩展依赖，任何 Chromium 带 `--remote-debugging-port` 即可。

### 8.2 TransportExt（扩展桥，M2 交付）

- 扩展 MV3：`permissions: ["debugger","nativeMessaging","scripting","tabs","activeTab"]`，`host_permissions: ["<all_urls>"]`。
- 生命周期：`chrome.debugger.attach` → 命令转发 → `detach`；页面刷新/崩溃后重建；attach 冲突（DevTools 已占用）返回 `CDP_ERROR` + hint。
- native messaging：`com.<我们自己的 id>.host`，stdio 协议 = 4 字节小端长度 + UTF-8 JSON。
- 宿主 ↔ 客户端：Unix socket，路径 `~/.chrome-control/run/engine.sock`，目录 `0700`、socket `0600`，握手 `HMAC-SHA256(nonce, token)`。

### 8.3 鉴权与差距明示

我们的强度 = 「同用户进程可信 + token 握手」。Codex 用 audit token 校验代码签名身份，更强。
→ `docs/05` 必须写明这条差距；M6 可选做一个 ~80 行 Swift 小工具补上。

---

## 9. SDK（两语言同构）

```python
from chrome_control import Engine
e = Engine()                      # 自动发现 socket 或 9222
tab = e.tab()                     # 活动标签
snap = tab.ax_write()             # Snapshot
tab.ax_click(42)                  # ActionResult
tab.ax_type(7, "你好")
tab.ax_press_key(None, "super+c")
tab.screenshot()
tab.cdp_send("Network.enable", {})
```

Node 版 API 同名 camelCase（`axWrite`, `axClick`）。两版共用 `tests/contract/` 里的同一批 JSON 用例。

---

## 10. 测试金字塔

| 层 | 内容 | 位置 |
|---|---|---|
| 契约测试 | JSON-RPC 方法签名/错误码/数据模型，双 SDK 跑同一批用例 | `tests/contract/*.json` |
| 单元测试 | 快照过滤与 diff、坐标换算、事件配对、帧解析 | 各模块旁 |
| 集成测试 | 对 `fixtures/local-page.html` 的真实点击/输入/滚动/iframe | `tests/integration/` |
| **差分测试** | 双引擎跑同一任务脚本，输出差异报告 | `tests/differential/` |
| 故障注入 | 断连、超时、未授权、DevTools 冲突、过期索引 | `tests/fault/` |
| 回归夹具 | 3 个真实站点 + 3 种 Canvas 页（只读观察，不做破坏性动作） | `tests/fixtures/` |

验收入口统一：`engine/tests/run-all.sh`（应输出真实观察值，禁止 mock 通关）。

---

## 11. 安装与运维

```
engine/install/install.sh
  1. 建 ~/.chrome-control/{bin,run,logs}
  2. 生成 token (32B, 0600)
  3. 写 Chrome NativeMessagingHosts/com.chromecontrol.host.json（指向我们的宿主脚本, allowed_origins 只含我们的扩展 id）
  4. 打印「加载已解压扩展」的精确步骤（chrome://extensions → 开发者模式 → 加载 engine/extension）
  5. 自检：宿主可启动、socket 可建、扩展可连
uninstall.sh 反向清理（保留日志，可选 --purge）
```

---

## 12. 目录与文件级清单（预估规模）

```
engine/
├── README.md                                 (~150 行) 装法/两条通道/边界/排障
├── PROTOCOL.md                               (~200 行) 方法与错误码权威定义
├── extension/
│   ├── manifest.json                         (~25)
│   ├── background.js                         (~450) attach 生命周期、CDP 转发、命令路由
│   ├── cursor-overlay.js                     (~120) SVG 光标+涟漪+导航后重注入
│   └── messaging.js                          (~60)  native messaging 编解码
├── host/
│   ├── main.js                               (~120) 入口：NM ↔ socket ↔ transports
│   ├── socket-server.js                      (~180) 0600 socket、握手、并发、背压
│   ├── auth.js                               (~80)  token 文件、HMAC 校验
│   ├── transport-ext.js                      (~200) NM 帧编解码、请求响应配对、事件上行
│   ├── transport-port.js                     (~260) 手写 WS + CDP + target 发现
│   ├── engine.js                             (~300) 方法路由：snapshot/action/wait
│   ├── snapshot.js                           (~350) 过滤、几何、编号、diff、降级
│   ├── actions.js                            (~320) 各动作 CDP 序列、兜底
│   ├── wait.js                               (~120) awaitStable
│   ├── audit.js                              (~60)  审计日志
│   └── errors.js                             (~70)  结构化错误
├── sdk-python/chrome_control/{__init__,client,snapshot,actions,errors}.py (~350 合计)
├── sdk-node/src/{index,client,snapshot}.ts   (~300)  M4
├── install/{install.sh,uninstall.sh,manifest.template.json} (~200)
└── tests/{contract/,integration/,differential/,fault/,fixtures/,run-all.sh} (~600)
```

合计约 **4,000–4,500 行**（不含第三方）。这是「能直接用」而不是「玩具」的量级。

---

## 13. 里程碑（依赖顺序，含验收）

| # | 里程碑 | 依赖 | 交付 | 验收 |
|---|---|---|---|---|
| **M0** | 还原与参照档案 | — | `docs/05` 档案（三段来源标注） | 「我们推断」≤20% |
| **M1** | 契约 + 夹具 + 9222 通道最小闭环 | M0（部分） | host 骨架 + `transport-port` + 快照 + click/type + Python SDK | `run-all.sh --channel=port` 全绿，真点真输入 |
| **M2** | 扩展桥 | M1 | 扩展 + NM 宿主 + socket + 鉴权 + install.sh | `--channel=extension` 全绿；**全程未重启 Chrome** |
| **M3** | 体验层 | M2 | overlay、diff、awaitStable、screenshot、iframe/OOPIF、降级策略 | 同脚本两通道语义一致 |
| **M4** | 双语言 SDK + 协议冻结 | M3 | Node SDK、`PROTOCOL.md` v1.0 | 契约测试两语言通过 |
| **M5** | 差分测试 + 收敛 | M4 + Codex 可用 | 差异报告、逐条差异登记 | 一致率 ≥90%，flaky ≤2% |
| **M6** | 硬化与运维 | M5 | 背压、重连、审计、卸载、（可选）audit token | 故障注入 5 类全过 |

**建议节奏**：M0 半天；M1 一到两天；M2 两到三天；M3 一天；M4 一天；M5 一天；M6 一天。

---

## 14. 工程规范

- **零运行时依赖**：仅 Node 内置模块与 Chrome 内置 API；`package.json` 不出现 `dependencies`。
- **不猜**：任何对齐 Codex 的行为，要么有档案条目（`[还原所见]`/`[文档所载]`），要么标注 `[我们推断]` 并在差分测试里验证。
- **不静默失败**：所有降级（截图兜底、runtime-click、key-events）都写进 `ActionResult.fallback`。
- **不在动作失败时重试同一动作超过 1 次**；先取新快照再决定，避免「越点越乱」。
- **日志字段固定**：`ts, clientId, method, target, ok, code, elapsedMs, waitedMs`。
- **提交粒度**：每个 M 至少 1 个 commit；契约变更单独 commit。

---

## 15. 风险登记册

| # | 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|---|
| R1 | 扩展 `debugger` 权限导致页面顶部调试横幅，用户感知差 | 高 | 中 | 文档明示；M6 评估能否用 `chrome.debugger` 之外的等价路径（`scripting` + 注入）降低存在感 |
| R2 | Chrome 版本升级改动 `Accessibility` 域行为 | 中 | 高 | 契约测试固定夹具；失败自动降级 `dom` 并高亮告警 |
| R3 | 手动加载扩展这一步劝退用户 | 高 | 中 | `install.sh` 打印精确步骤 + 自检；M1 的 9222 通道保证「不装扩展也能用」 |
| R4 | 我们的鉴权弱于 Codex | 确定 | 中 | token + 0600 + 文档明示；M6 可选 audit token |
| R5 | 快照 diff 在动态页面抖动（时钟、轮播）造成假变化 | 中 | 中 | 指纹忽略纯文本时间类变化；提供 `quietMs` 与忽略规则 |
| R6 | 差分测试本身不稳定（Codex 侧需人工点击） | 中 | 中 | 差分脚本只用可编程任务；人工步骤单独记录，不计入一致率 |

---

## 16. 未决问题（开工前定）

1. 扩展 id：`install.sh` 用固定 `key` 生成稳定扩展 id（否则每次加载 id 变，NM manifest 要改）。→ 采用固定 `key` 方案。
2. Node SDK 是否直接 TS 编译，还是纯 JS？→ M4 决定，倾向纯 JS + JSDoc 类型。
3. 差分测试里 Codex 侧如何自动化？→ 先用人工记录 + 结构化表格，M5 再评估脚本化。
