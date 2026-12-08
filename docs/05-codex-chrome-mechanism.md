# 05 · Codex 操作 Chrome 的机制与我们的等价实现

> 参照对象：Codex 本机安装的 `browser` / `chrome` 插件（`~/.codex/.tmp/bundled-marketplaces/openai-bundled/plugins/{browser,chrome}`，v26.1201.41126）+ 原生宿主 `ChatGPT for Chrome`。
> 我们自己的实现：`engine/`。
> 每条结论都标注来源，三类可区分：
> `[还原所见]` = 对扩展 17 MB bundle 做 `js-sources-restore`、对宿主二进制做 `native-function-pseudocode` 后**读到**的；
> `[文档所载]` = 它自己随包发布的说明文档里的；
> `[我们推断]` = 我们没见过实现、靠行为与协议推出来的（条目少，且都在差分/验收里被验证或标注为未验证）。

---

## 1. 机制总览

```
agent(模型) ──JS 调用──▶ node_repl(MCP) ──▶ browser-client.mjs (SDK)
                                                │  Unix domain socket（owner-only + peer 身份校验）
                                                ▼
                                        ChatGPT for Chrome（原生宿主, Rust）
                                                │  native messaging（4B 长度 + JSON, stdio）
                                                ▼
                                   ChatGPT MV3 扩展（持 debugger 权限）
                                                │  chrome.debugger.sendCommand
                                                ▼
                                        CDP ──▶ 用户现有 Chrome 标签页
```

关键结论一句话：**它不需要 `--remote-debugging-port=9222`，靠扩展的 `debugger` 权限拿到完整 CDP，因此能直接接管用户已登录、已打开的 Chrome；桌面端/CLI 通过一条本地 Unix socket 连到同一个宿主。**

---

## 2. 逐条证据

### 2.1 传输与鉴权（原生宿主）

| # | 结论 | 来源 | 证据 |
|---|---|---|---|
| 1 | 传输是 **Unix domain socket**，不是 WebSocket/HTTP | `[还原所见]` | 函数 `extension_host::transport::unix::{UnixSocketServer::bind, accept}`、`UnixSocketReader::receive`、`UnixSocketWriter::send` |
| 2 | socket 只允许属主访问，并会清理残留 socket | `[还原所见]` | `bind_owner_only_socket`、`remove_stale_socket` |
| 3 | 鉴权基于 **peer audit token → 代码签名身份**，比对白名单 | `[还原所见]` | `peer_authorization::PeerAuthorizer::authorize_unix_stream`（伪 C 208 行，内部走 `code_identity_for_peer_at_depth` 并 `memcmp` 比对常量表；字符串常量含 `unexpected peer audit token length`、TeamID `2DC432GLL2`、`com.openai.codex{,.nightly,.alpha,.beta,.runtime,.cli}`、`codex`、`node_repl`、`extension-host`，以及 Chrome/Edge/Brave/Opera/Vivaldi 的 bundle id） |
| 4 | 多客户端共享一条管道，按 client 定向投递 + 广播 + 队列上限 | `[还原所见]` | `client_writer::ClientWriterRegistry::{insert, remove, send_to, broadcast, with_queue_limits, evict_if_same}`、`run_writer` |
| 5 | 扩展 ↔ 宿主走 native messaging（stdio） | `[还原所见]` | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json`：`"type": "stdio"`，`path` 指向 `ChatGPT for Chrome`，`allowed_origins` 含两个扩展 id |

### 2.2 浏览器侧（扩展）

| # | 结论 | 来源 | 证据 |
|---|---|---|---|
| 6 | MV3 扩展，权限含 `debugger`、`nativeMessaging`、`scripting`、`offscreen`、`tabGroups`… | `[还原所见]` | 扩展 `manifest.json` `permissions` |
| 7 | 通过 `chrome.debugger` 走 CDP（因此无需 9222、不换 profile） | `[还原所见]` | `background.js`、`chunks/js-kernel-host-*.js` 中出现 `chrome.debugger`；`Input.dispatchMouseEvent`、`Accessibility.getFullAXTree`、`Runtime.evaluate`、`DOM.getBoxModel`、`Page.captureScreenshot` 均出现 |
| 8 | 观察是 **DOM snapshot 与 a11y 树合并**，不是二选一 | `[还原所见]` | `js-kernel-host-*.js`：先 `DOMSnapshot.captureSnapshot { computedStyles: ["opacity","overlay"] }`，再 `Accessibility.getFullAXTree { frameId }`，然后用 `lF(domSnapshot, backendNodeIdSet)` 合并 |
| 9 | 用 `computedStyles: ["opacity","overlay"]` 判可见/被遮挡 | `[还原所见]` | 同上（这是它处理「被固定层遮住的按钮」的手法） |
| 10 | 跨帧与 Shadow DOM 单独处理 | `[还原所见]` | `shadowRootType`、`insideClosedRoot` 相关逻辑；`getFullAXTree` 带 `frameId` 逐帧取 |
| 11 | 元素定位用 **a11y 语义 + 元素索引**，不用坐标 | `[文档所载]` | 插件文档 `docs/accessibility.md`：「Prefer accessibility state and actions targeting accessibility indices over inspecting DOM, or actions using locators or coordinates」 |
| 12 | 快照默认返回**相对上次的 diff** | `[文档所载]` | `docs/accessibility.md`：默认 diff 输出，`disableDiffing: true` 才取全量 |
| 13 | 动作后**不需要调用方 sleep**，运行时自带等待 | `[文档所载]` | `docs/accessibility.md`：「It is usually not necessary to pause or delay… the runtime automatically waits」 |
| 14 | 索引只在当轮有效（每次动作后要重新取） | `[文档所载]` + `[我们推断]` | 文档要求动作后再 `ax.write()`；索引失效的具体错误码我们未读到 |
| 15 | 完整 CDP 是**可开关 + 逐站授权** | `[还原所见]` | `~/.codex/browser/config.toml`：`full_cdp_access_enabled = true`；会话文件 `sessions/*.toml`：`[full_cdp] allowed = ["https://docs.qingque.cn"]` |
| 16 | CDP 被限制在「该标签当前 origin」内，事件按游标分页 | `[文档所载]` | `docs/capabilities/tab/cdp.md`：`readEvents({afterSequence,methods,target})` → `{cursor, events, hasMore, truncated}`、`send(method, params)` |
| 17 | 有一套 X 光般的 UI 叠加层与调试横幅 | `[还原所见]` | 扩展含 `js-kernel-offscreen.html`、`browser-accessibility.wasm(.br)`、`cursorOverlay` 类逻辑 |
| 18 | `browser-accessibility.wasm` 存在且被 JS 加载 | `[还原所见]` | 扩展内有 `browser-accessibility.wasm` / `.br` / `browser-accessibility-Do-Vw3-t.js`；**具体职责未逐函数还原**（见 §5） |

---

## 3. 我们的实现对照

| 维度 | 参照实现 | `engine/` 实现 | 状态 |
|---|---|---|---|
| 接管现有 Chrome | 扩展 `debugger` 权限 → CDP | 同思路：`engine/extension/background.js` 用 `chrome.debugger.attach/sendCommand` | 代码完成；**真扩展需人工加载**（Chrome 品牌版禁 `--load-extension`），已用 NM 桩件验证宿主侧全链路 |
| 免 9222 | 是 | 是（扩展通道）；同时保留 9222 直连作降级 | 两通道均验收通过 |
| 宿主管道 | Unix socket + 属主权限 + audit token 白名单 | Unix socket（`0700` 目录 / `0600` socket）+ HMAC token 握手 | 一致（强度差距见 §4） |
| 传输编解码 | native messaging（4B 长度 + JSON） | 相同 | 一致 |
| 观察 | DOMSnapshot + a11y 树合并，`opacity/overlay` 判遮挡 | a11y 树为主 + `DOM.getBoxModel` 几何 + `DOM.getNodeForLocation` 判遮挡 | **简化**：未做 DOMSnapshot 合并（见 §4） |
| 元素索引 | `element_index` | `element_index`（每轮 1..N） | 一致 |
| 快照 diff | 默认 diff | 默认 diff（指纹 = role+name+中心点） | 一致 |
| 动作后等待 | 运行时自动等 | `awaitStable({timeoutMs, quietMs})` 有界静默判定 | 一致（参数我们自定） |
| 动作语义 | 索引点击/输入/按键/滚动 | 同，另加 `setValue`（设值 + input/change） | 一致 + 一点超出 |
| 过期索引 | 需重新取快照 | 显式 `STALE_INDEX` + hint，拒绝执行 | 一致（更严格） |
| 遮挡处理 | `computedStyles.overlay` | 顶层节点比对 → `states:["occluded"]` 且不可点 | 目的相同、手段不同 |
| 降级 | 截图 + 坐标 + CUA | `mode:"dom"` / `mode:"screenshot"` + `fallback` 字段 | 一致（字段更显式） |
| 可见光标 | 有（内核 offscreen 渲染 + overlay） | `extension/background.js` 内联注入 SVG 光标 + 涟漪，`data-cc-overlay`，导航后 `Page.addScriptToEvaluateOnNewDocument` 重注入 | 代码完成 |
| 完整 CDP 门禁 | 开关 + 逐站 allowlist | 域名白名单（Page/DOM/Runtime/Input/Accessibility/…）+ 逐站扩展留作后续 | 部分 |
| 多客户端广播 | `ClientWriterRegistry` | 单客户端串行（`maxInFlight=8`）+ 审计日志 | 未做（见 §4） |

---

## 4. 已知差距（不做假的"一模一样"）

1. **鉴权强度**：我们用 `0600 socket + token 握手`，默认信任「同用户进程」；参照实现校验 **audit token → 代码签名身份**（能区分具体 App，也能挡同用户的其他进程）。补法：M6.5 的 Swift 小工具（未做）。
2. **观察未合并 DOMSnapshot**：参照实现把 DOM 快照与 a11y 树按 `backendDOMNodeId` 合并，并用 `computedStyles.opacity/overlay` 判可见/遮挡。我们只走 a11y 树 + `getBoxModel` + `getNodeForLocation`，在「a11y 很差但 DOM 很规整」的页面上，我们能拿到的可点元素会少一些。
3. **没有 `browser-accessibility.wasm`**：它的职责（自建树 vs 后处理）我们只确认了「存在且被加载」，没逐函数还原。
4. **无多客户端广播**：我们是一个 SDK 客户端串行访问；多个客户端同时连会排队，不会给某个客户端定向推事件。
5. **完整 CDP 逐站授权**：我们只有协议域白名单，没有「按站授权」的会话级 allowlist。
6. **扩展加载**：Google Chrome 品牌版禁止 `--load-extension`，所以真扩展必须人工在 `chrome://extensions` 加载一次；我们把宿主侧链路用 NM 桩件验穿了，但 `chrome.debugger` 那一步在没有人工加载前**没有实机验证**——这一条不粉饰。

---

## 5. 未尽的还原（明确列出，不算"已完成"）

- `browser-accessibility.wasm` 的导出表与职责（需 `web-modules-trace` + wasm 导出扫描）。
- 宿主 socket 的帧格式细节（我们只验证了「有 send/receive 抽象与长度校验」，没有逐字节比对，因为不需要兼容）。
- `ClientWriterRegistry` 的具体队列上限数值（未取值，P4 用我们自己定的一组）。
- 索引失效时它返回的错误形状（文档未载，我们按自己的 `STALE_INDEX` 设计）。

---

## 6. 验收数据（本机可复现）

| 通道 | 契约 | e2e | Node SDK | 关键观察值 |
|---|---|---|---|---|
| `port`（9222 直连） | 全绿 | 14/14 | 6/6 | 快照 `mode=ax nodes=10`；点击后计数器 `0 → 1`；动作后等待 337–504 ms；截图 23.9 KB |
| `extension`（NM 桩件，真帧格式） | 全绿 | 14/14 | 6/6 | 同上；证明 host/transport-ext/socket/SDK 全链路与 port 通道行为一致 |

复现：

```bash
engine/tests/run-all.sh --channel=port
engine/tests/run-all.sh --channel=extension
```

## 7. 想自己复现这套逆向

```bash
# 1) 还原扩展 JS（33 个可读文件）
craft-anything-cli --deep js-sources-restore "<扩展目录>" --output-directory /tmp/restored
# 2) 宿主伪 C
craft-anything-cli --deep native-function-pseudocode "<宿主二进制>" \
  --function "__RNvMNtCs66ZWXBajiyk_14extension_host18peer_authorizationNtB2_14PeerAuthorizer21authorize_unix_stream"
# 3) 函数清单（1423 个，含 crate 模块结构）
craft-anything-cli --deep native-functions-list "<宿主二进制>" --limit 5000
```
