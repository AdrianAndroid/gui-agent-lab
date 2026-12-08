# Spec Delta: chrome-control-engine

## ADDED Requirements

### Requirement: Attach To The User's Existing Chrome

引擎 SHALL 能在**用户已登录、已打开标签页的现有 Chrome** 上工作，MUST NOT 要求用户另开调试端口或新 profile 才能完成一次点击。

#### Scenario: 接管现有标签页

- **GIVEN** 用户 Chrome 正常启动（无 `--remote-debugging-port`），已加载本工程扩展
- **WHEN** 客户端调用 `tabs.list()` 与 `tabs.get(target)`
- **THEN** 返回用户当前真实标签页的 `id/title/url`
- **AND** 整个过程中未重启 Chrome、未改动用户 profile

#### Scenario: 调试端口通道（无扩展时的降级）

- **GIVEN** 用户用 `--remote-debugging-port=9222` 启动了 Chrome
- **WHEN** 客户端连接 `127.0.0.1:9222`
- **THEN** 引擎可用同一套 API 操作该实例，功能与扩展通道一致（除依赖扩展的能力外）

### Requirement: Accessibility-First Observation

观察层 SHALL 以**无障碍树 + 元素引用**为主路径，坐标点击 MUST 仅作为 AX 不可用时的兜底。

#### Scenario: 快照返回元素引用

- **GIVEN** 页面已加载
- **WHEN** 调用 `tab.ax.write()`
- **THEN** 返回带稳定 `element_index` 的树状文本，含 role/name/可交互性/可见矩形中心
- **AND** 同一 DOM 状态下重复调用，索引与元素对应关系一致

#### Scenario: 默认返回 diff

- **GIVEN** 上一次快照已产生
- **WHEN** 页面仅有一个节点名称变化后再次调用 `tab.ax.write()`
- **THEN** 返回内容仅包含该变化（新增/删除/修改），不返回整棵树
- **AND** 传 `disableDiffing` 时返回全量

### Requirement: Element-Indexed Actions

动作 SHALL 以 `element_index` 表达，MUST NOT 要求调用方计算像素坐标。

#### Scenario: 点击元素索引

- **GIVEN** 快照中有可点击元素 `element_index=42`
- **WHEN** 调用 `tab.ax.click(42)`
- **THEN** 页面收到一次真实可信的点击（`mousePressed` + `mouseReleased`），事件 `isTrusted` 为 true
- **AND** 点击前自动滚动元素进入视口

#### Scenario: 输入与按键

- **WHEN** 调用 `tab.ax.setValue(42, "text")` / `tab.ax.typeText(42, "text")` / `tab.ax.pressKey(null, "Return")`
- **THEN** 分别表现为：替换控件值（含 change 事件）、在光标处逐字输入、发送按键
- **AND** 中文/emoji 走 `Input.insertText` 而非 keycode

### Requirement: Post-Action State Consistency

引擎 SHALL 在每个动作后保证「返回的状态与动作结果一致」，调用方 MUST NOT 需要手工 sleep。

#### Scenario: 动作后自动等待

- **GIVEN** 点击触发了一次导航或内容更新
- **WHEN** 动作调用返回
- **THEN** 紧随其后的 `tab.ax.write()` 反映的是动作后的页面状态
- **AND** 引擎内部有有界等待（超时可配置），不会无限阻塞

### Requirement: Visible Cursor Feedback

扩展通道 SHALL 注入可见光标叠加层，且叠加层 MUST NOT 影响页面命中测试或被观察层当成页面元素。

#### Scenario: 光标可见且不干扰

- **GIVEN** 引擎执行一次 `click(42)`
- **WHEN** 观察页面
- **THEN** 光标移动到目标并在点击处出现涟漪
- **AND** 叠加层为 `pointer-events: none`，且下一次 `tab.ax.write()` 结果中不含叠加层节点
- **AND** 页面导航后叠加层自动重新注入

### Requirement: Local Peer Authentication

扩展 ↔ 宿主 ↔ 客户端之间的本地通道 SHALL 做对端鉴权，MUST NOT 允许任意本机进程无门槛接管浏览器。

#### Scenario: 未授权进程被拒

- **GIVEN** 一个不在允许列表里的本机进程尝试连接引擎 socket
- **WHEN** 它发送第一个请求
- **THEN** 连接被拒绝并返回结构化错误（含原因），不执行任何 CDP 命令
- **AND** 拒绝事件被记录到引擎日志

### Requirement: Dual Transport Parity

同一份 SDK API SHALL 在「扩展通道」与「9222 调试端口通道」上行为一致。

#### Scenario: 两条通道跑同一脚本

- **GIVEN** 一份覆盖 list/get/write/click/type/screenshot 的脚本
- **WHEN** 分别在扩展通道与 9222 通道执行
- **THEN** 两条通道都成功，且产出结构相同的快照与截图（尺寸可因视口不同而不同）

### Requirement: Reproducible Acceptance

工程 SHALL 提供一条命令完成「起浏览器 → 打开本地测试页 → 快照 → 点击 → 断言」的端到端验收。

#### Scenario: 一条命令验收

- **WHEN** 执行 `engine/tests/e2e.sh`（或等价入口）
- **THEN** 全部断言通过，退出码 0，并打印每一步的真实观察值（非 mock）
