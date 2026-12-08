# Protocol v1.0 — chrome-control-engine

本地通道：Unix 域 socket，**换行分隔的 JSON**。首帧是握手，之后是 JSON-RPC 2.0 请求/响应。

## 0. 连接与握手

```
socket: $CHROME_CONTROL_HOME/run/engine.sock   （默认 ~/.chrome-control/run/engine.sock）
目录权限 0700，socket 权限 0600
token : $CHROME_CONTROL_HOME/token             （0600，install.sh 生成）
```

首帧（客户端 → 引擎）：

```json
{"handshake": {"clientId": "sdk-1a2b3c4d", "nonce": "<32 hex>", "mac": "<hex hmac-sha256>"}}
```

`mac = HMAC_SHA256(token, clientId + ":" + nonce)`。
握手成功回 `{"jsonrpc":"2.0","id":null,"result":{"ok":true,"channel":"port|extension"}}` 并关闭连接前，其它方法一律拒绝（`UNAUTHORIZED`）。

## 1. 方法

| 方法 | 参数 | 结果 |
|---|---|---|
| `engine.status` | — | `{version, channel, targets[], tabs}` |
| `engine.audit.recent` | `{limit?}` | `[{ts, clientId, method, target, ok, code, elapsedMs, waitedMs}]` |
| `tabs.list` | — | `[{id, title, url, active}]` |
| `tabs.get` | `{tabId?}` | `{id, title, url}` |
| `tab.navigate` | `{tabId?, url, opts?}` | `ActionResult` |
| `tab.ax.write` | `{tabId?, disableDiffing?, maxNodes?, text?}` | `Snapshot` |
| `tab.ax.click` | `{tabId?, index, opts?:{button, clicks, holdMs}}` | `ActionResult` |
| `tab.ax.type` | `{tabId?, index?, text, opts?:{perCharMs}}` | `ActionResult` |
| `tab.ax.setValue` | `{tabId?, index, value}` | `ActionResult` |
| `tab.ax.pressKey` | `{tabId?, index?, keys, opts?:{holdMs}}` | `ActionResult` |
| `tab.ax.scroll` | `{tabId?, direction, amount, opts?}` | `ActionResult` |
| `tab.screenshot` | `{tabId?, format?, clip?, scale?}` | `{format, base64, bytes}` |
| `tab.eval` | `{tabId?, expression, awaitPromise?, returnByValue?}` | 表达式返回值 |
| `tab.cdp.send` | `{tabId?, cdpMethod, cdpParams?}` | CDP 原始返回（受域名白名单约束） |

`keys` 语法：`"Return"`、`"Tab"`、`"Escape"`、`"ArrowDown"`、`"super+c"`、`"ctrl+shift+k"`、`"F5"`、单个字符 `"a"`。修饰键位掩码 alt=1 ctrl=2 meta/super=4 shift=8。

## 2. 数据模型

```ts
type Snapshot = {
  target: {id, title, url};
  takenAtMs: number;
  channel: "port" | "extension";
  mode: "ax" | "dom" | "screenshot";   // 观察方式，降级时改变
  nodes?: AxNode[];                      // 全量时给出
  diff?: {added: AxNode[], removed: number[], changed: {index, fields}[]};
  truncated: boolean;
  examined: number; kept: number;
  text: string;                          // 人/模型可读的紧凑文本
};

type AxNode = {
  index: number;          // 只在当轮有效
  role: string;           // button / textbox / link / iframe ...
  name: string;
  value?: string;
  states: string[];       // disabled | focused | checked | expanded | occluded
  actionable: boolean;
  box?: {x, y, w, h};     // 视口 CSS px
  center?: {x, y};
  backendNodeId?: number;
};

type ActionResult = {
  ok: boolean;
  effect: "navigation" | "dom-change" | "load-state-change" | "value-change" | "none" | "unknown";
  observed: {urlChanged: boolean, nodesChanged: boolean};
  elapsedMs: number;      // 含等待
  waitedMs: number;       // 动作后一致性等待耗时
  stable: boolean;        // 是否在静默窗口内稳定
  fallback?: "runtime-click" | "screenshot" | "key-events";
  detail?: object;
};
```

## 3. 错误码

| code | 含义 | hint |
|---|---|---|
| `NOT_CONNECTED` | 连不上浏览器 / 宿主 | 检查通道与 `--port` |
| `NO_TARGET` | 没有匹配的标签页 | 先 `tabs.list` |
| `STALE_INDEX` | 索引来自旧快照 | 重新 `tab.ax.write` |
| `NOT_ACTIONABLE` | 元素不可执行该动作（禁用/遮挡/无 DOM 节点） | 重新取快照 |
| `TIMEOUT` | 超时 | 提高 timeoutMs |
| `UNAUTHORIZED` | 握手失败 / CDP 方法不在白名单 | 跑 `engine/install/install.sh` |
| `CDP_ERROR` | 浏览器拒绝命令 | DevTools 已附加时先分离 |
| `OVERLOADED` | 并发超过上限（默认 8） | 降低并发 |
| `INTERNAL` | 未预期错误 | 看 `~/.chrome-control/logs` |

## 4. 语义约定

1. `element_index` 只在当轮快照有效；动作后必须重新取。
2. 默认快照返回 diff；`disableDiffing: true` 取全量。
3. 每个动作返回 `ActionResult`，不返回 `void`；降级一律写明 `fallback`。
4. 引擎内部做有界等待（`timeoutMs=4000`, `quietMs=250`），调用方无需 sleep。
5. `tab.cdp.send` 默认只放行 `Page/DOM/DOMSnapshot/Runtime/Input/Accessibility/Network/Log/Target/Emulation/Performance` 域。
