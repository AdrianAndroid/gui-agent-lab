# Tasks: chrome-control-engine

> 状态：M0–M4 交付并可复现；M5/M6 已做「可自动化部分」，依赖人工/外部条件的项保留未勾。
> 验收：`engine/tests/run-all.sh --channel=port` 与 `--channel=extension` 各 48 条断言全绿。

## M0 · 还原与参照档案

- [x] M0.1 `js-sources-restore` 还原扩展 bundle → 33 个可读文件（`/tmp/ct/restore/src`），定位到快照链路 `chunks/js-kernel-host-*.js:26436`
- [x] M0.2 `browser-accessibility.wasm` 职责：**只确认「存在且被 JS 加载」**，未逐函数还原（见 design 的「未尽」）
- [x] M0.3 `PeerAuthorizer::authorize_unix_stream` 伪 C（208 行，Ghidra 深引擎）→ 鉴权流程：audit token → 代码签名身份 → memcmp 白名单
- [x] M0.4 `UnixSocketServer::bind/accept`、`UnixSocketReader::receive` 函数级确认（owner-only + 清残留）
- [x] M0.5 `ClientWriterRegistry::*` 存在性与职责确认（具体队列上限数值未取）
- [x] M0.6 `docs/05-codex-chrome-mechanism.md` 落盘，18 条结论逐条标 `[还原所见]/[文档所载]/[我们推断]`

## M1 · 契约 + 夹具 + 9222 通道

- [x] M1.1 `engine/PROTOCOL.md` v1.0（14 方法 + 9 错误码 + 3 数据模型）
- [x] M1.2 夹具页：按钮/输入框/下拉/懒加载/同源 iframe/Canvas/被遮挡元素
- [x] M1.3 `errors.js` + `audit.js`
- [x] M1.4 `cdp.js` + `transport-port.js`：`/json/list` 发现、CDP JSON-RPC、连接复用
- [x] M1.5 `snapshot.js`：a11y 树过滤 → `getBoxModel` 几何 → 元素索引 → 遮挡检测（`getNodeForLocation`）→ 截断
- [x] M1.6 `actions.js`：click（move/pressed/released + 掩码）、type（`Input.insertText`）、setValue、pressKey（`super+c` 语法）、scroll、navigate、screenshot、eval
- [x] M1.7 `wait.js`：`awaitStable({timeoutMs,quietMs})` + `effect` 判定
- [x] M1.8 `sdk-python/chrome_control`：`Engine`/`Tab` 全方法
- [x] M1.9 `run-all.sh --channel=port` 全绿

## M2 · 扩展桥

- [x] M2.1 `extension/manifest.json`（MV3，`debugger`/`nativeMessaging`/`tabs`/`scripting`/`activeTab`）
- [x] M2.2 `extension/background.js`：attach 生命周期、命令转发、事件上行、DevTools 冲突错误透传
- [x] M2.3 native messaging 编解码（4B 小端长度 + JSON）
- [x] M2.4 `transport-ext.js`：请求/响应配对、超时、事件分发
- [x] M2.5 `socket-server.js` + `auth.js`：`0700`/`0600`、HMAC 握手、并发上限、清理残留
- [x] M2.6 `install.sh`/`uninstall.sh`：token、NM 清单（Chrome/Chromium/Beta/Brave/Edge）、启动器、自检
- [x] M2.7 扩展通道验收：用 `tests/stub-extension.mjs` 走**真实 NM 帧格式**，48 断言全绿
- [ ] M2.8 **真** `chrome.debugger` 实机验证：Google Chrome 品牌版禁止 `--load-extension`（日志实证），需人工在 `chrome://extensions` 加载后复验 —— 未做，不粉饰

## M3 · 体验层

- [x] M3.1 可见光标 + 点击涟漪（`data-cc-overlay`、`pointer-events:none`、`Page.addScriptToEvaluateOnNewDocument` 重注入）
- [x] M3.2 快照 diff（默认只回变化）+ `disableDiffing`
- [x] M3.3 观察方式自曝：`mode: ax|dom|screenshot`，降级写 `note`
- [x] M3.4 iframe 坐标随 a11y 树天然聚合（未做 OOPIF 单独 attach）
- [x] M3.5 `screenshot({format,clip,scale})`
- [x] M3.6 两通道跑同一套断言，结果一致

## M4 · 双语言 SDK + 协议冻结

- [x] M4.1 `sdk-node/index.js` 与 Python 同构
- [x] M4.2 `tests/sdk-smoke.mjs`：两语言同批断言通过
- [x] M4.3 `PROTOCOL.md` v1.0

## M5 · 差分

- [x] M5.1 同一脚本两通道对跑（`run-all.sh --channel=port|extension`）
- [ ] M5.2 与 Codex 双引擎差分：需要 Codex 侧可编程驱动（目前只有人工会话），未自动化
- [ ] M5.3 一致率 ≥90% 量化：同上，缺 Codex 侧基线

## M6 · 硬化

- [x] M6.1 并发上限与 `OVERLOADED`
- [x] M6.2 超时与结构化错误（`TIMEOUT`/`NOT_CONNECTED`/`CDP_ERROR`）
- [x] M6.3 故障注入 6 项（断连/错误 token/过期索引/CDP 越权/合法 CDP/不可交互节点）
- [x] M6.4 审计日志 `~/.chrome-control/logs/audit.jsonl` + 轮转
- [ ] M6.5 audit token 白名单小工具（Swift/ObjC）—— 未做，差距已在 docs/05 §4 写明
- [x] M6.6 `docs/05` 收尾：逆向结论 ↔ 我们的实现 ↔ 已知差距

## 贯穿

- [x] C.1 零第三方运行时依赖（无 `package.json` 依赖）
- [x] C.2 降级写进 `ActionResult.fallback` / `Snapshot.mode`
- [x] C.3 每条对齐行为在 `docs/05` 有来源标注
- [x] C.4 不复制其代码/资源；不读不存凭据
