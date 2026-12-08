# Proposal: chrome-control-engine

## Why

我们已经通过一手材料确认了 Codex 操作 Chrome 的机制（详见 `docs/04-agent-comparison.md` 与本次逆向记录）：

- Chrome MV3 扩展持 `debugger` 权限 → `chrome.debugger.sendCommand` 直接走 CDP，**不需要 `--remote-debugging-port=9222`**，因此能接管用户**已登录的现有 Chrome**；
- 扩展 ↔ 本机原生宿主走 **native messaging (stdio)**；
- 原生宿主对外暴露 **Unix domain socket**，用 peer 的 **audit token → 代码签名身份**做鉴权，白名单含 Codex 各 bundle id、`node_repl`、以及 Chrome/Edge/Brave/Opera/Vivaldi；
- `ClientWriterRegistry` 支持多客户端共享同一管道，按 client 定向投递/广播；
- 观察层是**无障碍树 + 元素引用**（`tab.ax.write()` 返回相对上一次的 **diff**），坐标只作兜底。

这些机制目前只存在于闭源二进制与我的笔记里，**没有任何可复用的实现**。要真正掌握原理、并在自己项目里用上，需要一个**自有实现的、可直接运行的 Chrome 控制工程**：同样的分层、同样的观察优先（a11y > Playwright locator > 坐标）、同样的权限边界，但代码是我们自己的。

## What Changes

- 新增能力 `chrome-control-engine`：一个零依赖、可直接运行的 Chrome 控制工程（扩展 + 原生桥 + 客户端 SDK + 可见光标）。
- **先还原、后实现**：新增 M0 阶段用 craft-anything 还原扩展 JS 与宿主伪 C，产出「参照实现档案」（`docs/05`），再写我们自己的等价实现。
- **验收靠差分测试**：新增 M5 阶段，同一页面 + 同一任务双引擎对比，收敛到一致率 ≥90%，差异逐条登记。
- 新增 `engine/` 目录（与 `third_party/` 并列，主仓自己的代码）：
  - `engine/extension/`：MV3 扩展，`debugger` 权限驱动 CDP，注入可见光标叠加层；
  - `engine/host/`：native messaging 宿主 + Unix socket 服务 + 快照/动作/等待内核（Node，零依赖）；
  - `engine/sdk-python/`、`engine/sdk-node/`：`tab.ax.*` 风格 SDK；
  - `engine/install/`：一条命令装好（注册 NM 宿主、生成 token、自检）；
  - `engine/tests/`：契约 / 集成 / 差分 / 故障注入 / 回归夹具。
- 新增 `docs/05-codex-chrome-mechanism.md`：逆向得到的机制、我们的实现、已知差距三段对照。
- **不改动** `third_party/` 下任何子仓；**不复制** Codex 的任何代码、资源或文案。

## Impact

- Affected specs: `chrome-control-engine`（新建）
- Affected code: `engine/**`、`docs/05-chrome-control-engine.md`、`README.md`（新增「自有工程」节）、`openspec/changes/chrome-control-engine/**`
- 风险：需要用户手动加载 unpacked 扩展 + 注册 native host manifest（一次装好，长期可用）；macOS 上首次使用要授予「辅助功能」仅当走桌面通道，浏览器通道不需要。
- 兼容：Node 18+（本机 v26 已具备），Python 3.9+（本机 3.9.6 / 3.13 均可），不需要 cargo、不需要 Ghidra。

## 合规边界（硬约束）

1. **Clean-room**：实现只依据「可观察行为 + 公开协议（CDP、native messaging、扩展 API 文档）」，不抄 Codex 的 JS/二进制代码，不内嵌其资源。
2. 不读取、不存储、不上传任何登录凭据、Cookie、token；测试只用本地自建页面与无敏感数据的站点。
3. 不冒用 OpenAI/ChatGPT 商标；我们的扩展名、bundle id、manifest 一律用自己的标识。
4. 逆向产物只保存在本仓（私有），不对外分发第三方二进制。
