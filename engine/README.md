# chrome-control-engine

一个**能直接用来操作 Chrome** 的源码工程：无障碍树优先、元素索引动作、动作后自动一致、可见光标。
零第三方运行时依赖（只要 Node 18+ 与一个 Chromium 系浏览器）。逆向依据见 [`docs/05-codex-chrome-mechanism.md`](../docs/05-codex-chrome-mechanism.md)。

## 两条通道

| 通道 | 需要什么 | 能做什么 | 什么时候用 |
|---|---|---|---|
| **port** | 用 `--remote-debugging-port=9222` 启动浏览器 | 全功能（除扩展专属的 overlay 注入时机差异） | 想立刻用、或做自动化脚本 |
| **extension** | 加载 `engine/extension`（一次）+ `install.sh` | **接管你已登录、已打开的 Chrome**，不用重启、不换 profile | 想要 Codex 那种手感 |

两条通道共用同一套 SDK、同一批断言。

## 三分钟上手

```bash
# 0) 依赖自检
node -v                 # 需要 18+（内置 fetch/WebSocket）

# 1) 装一次（注册 native messaging 宿主 + 生成 token）
engine/install/install.sh                       # 会打印加载扩展的步骤

# 2) 起引擎（任选一条）
node engine/host/main.js --channel port --port 9222       # 调试端口通道
node engine/host/main.js --channel extension              # 扩展通道（Chrome 会自动拉起它，通常不用手动起）

# 3) 用它
python3 - <<'PY'
import sys; sys.path.insert(0, "engine/sdk-python")
from chrome_control import Engine
eng = Engine(); tab = eng.tab()
print(tab.ax_write()["text"])        # 看页面：无障碍树 + 元素索引
tab.ax_click(4)                      # 点索引 4
tab.ax_type("你好", 7)               # 往索引 7 输入
tab.ax_press_key(None, "super+c")
PY
```

## 验收（一条命令，真实点击）

```bash
engine/tests/run-all.sh --channel=port
engine/tests/run-all.sh --channel=extension
```

会起一个隔离 profile 的 headless Chrome、打开 `engine/tests/fixtures/local-page.html`、跑契约测试 + 端到端断言 + Node SDK 冒烟。

## 目录

```
engine/
├── PROTOCOL.md          # 通道、方法、数据模型、错误码（权威定义）
├── extension/           # MV3 扩展：chrome.debugger → CDP；可见光标注入
├── host/                # 引擎内核（Node，零依赖）
│   ├── main.js          # 入口：port / extension 两种形态 + socket 服务
│   ├── cdp.js           # CDP 客户端（JSON-RPC over WebSocket + /json 发现）
│   ├── snapshot.js      # a11y 树 → 元素索引 + 几何 + 遮挡 + diff
│   ├── actions.js       # 点击/输入/设值/按键/滚动/截图/求值
│   ├── wait.js          # 动作后一致性等待
│   ├── socket-server.js # 0600 socket + HMAC 握手 + 并发上限
│   ├── auth.js  audit.js  errors.js  native-messaging.js
│   └── transport-{port,ext}.js
├── sdk-python/          # Python SDK（纯标准库）
├── sdk-node/            # Node SDK（同构 API）
├── install/             # install.sh / uninstall.sh
└── tests/               # 夹具页 + 契约 + e2e + Node 冒烟 + NM 桩件
```

## 语义约定（重要）

1. **元素索引只在当轮有效**：动作后重新 `ax_write`，否则报 `STALE_INDEX`。
2. **默认快照只回 diff**；要全量传 `disable_diffing=True`。
3. **动作返回证据**：`ActionResult.effect` 告诉你这次到底有没有生效；降级会写 `fallback`。
4. **不用 sleep**：引擎内部有界等待（4s 内静默 250ms 即返回）。
5. **能力自曝**：a11y 为空 → `mode:"dom"`；Canvas 页 → `mode:"screenshot"`。

## 已知限制（不粉饰）

- **真扩展需人工加载一次**：Google Chrome 品牌版禁止 `--load-extension`，必须打开 `chrome://extensions` → 开发者模式 → 加载 `engine/extension`；之后把显示的 ID 传给 `install.sh --extension-id <ID>`。
- 加载扩展后，被调试的标签页顶部会有「正在调试此浏览器」提示，这是 `debugger` 权限的固有代价。
- 鉴权强度低于参照实现（我们用 token，它用 audit token 校验代码签名身份）——见 `docs/05` §4。
- 未做 DOMSnapshot 与 a11y 树的合并，也没有多客户端广播。

## 排障

| 现象 | 先看 |
|---|---|
| `NOT_CONNECTED` | 通道对不对？`curl 127.0.0.1:9222/json/version` |
| `UNAUTHORIZED` | 跑 `engine/install/install.sh`；检查 `$CHROME_CONTROL_HOME/token` 与 socket 路径是否同一环境变量 |
| 扩展通道没反应 | `~/.chrome-control/logs/nm-host.log`；确认 `allowed_origins` 里的扩展 ID 与实际一致 |
| 点不到 | 先 `ax_write` 看 `states` 是否含 `occluded`/`disabled` |
