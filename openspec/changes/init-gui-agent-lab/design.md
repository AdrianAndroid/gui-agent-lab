# Design: init-gui-agent-lab

## Context

- 目标读者是「要自己写 GUI Agent 的工程师」，不是终端用户。文档要能直接对应到源码里的某个函数或某段协议。
- 本仓是长期调研仓，会持续加库。因此目录布局与 README 表格必须可加行而不改结构。
- 关键约束：第三方源码用 submodule 引用、主仓不复制源码；本阶段不建远端不 push。

### 运行时事实（重要，与任务书假定不一致）

任务书假定「当前是 Linux 云主机，跑不了 macOS AX / ScreenCaptureKit」。实际探测结果：

| 项 | 任务书假定 | 实际探测 |
|---|---|---|
| OS | Linux 云主机 | macOS（`Darwin 27.2.0 arm64`，Apple Silicon） |
| 访问控制 | 无 AX | 系统为 macOS，但**辅助功能/屏幕录制授权（TCC）未知** |
| 目录根 | `/home/user/Doubao/chats/...gui-agent-lab` | `/Users/zhaojian/Desktop/gui-agent-lab`（该 `/home/...` 路径不存在） |

处置：以**实际环境**为落地基准（在真实存在的 git 仓工作），但**遵守「不谎称跑通」这条硬规则**——示例是否有 TCC 授权、是否真能读到 AX 树，以实际执行结果为准，见 `examples/python/README.md` 的「验证状态」。

## Goals / Non-Goals

**Goals**

1. 一次 `git submodule update --init --recursive` 能把所有源码拉到锁定 commit。
2. 读完 `docs/` 四篇能回答：桌面侧靠什么观察、靠什么注入、浏览器侧 CDP 怎么走、可见光标怎么画、主流 Agent 方案怎么分工。
3. 每个文档章节都能落到具体子仓路径，避免「无源可依」的二手知识。

**Non-Goals**

- 不做产品化封装，不发布 npm/pip 包。
- 不把 11 个子仓源码全部检出（体积与时间成本无收益）。
- 不评估各方案性能 benchmark。
- 不接触企业内部实现细节（Codex 等只做公开行为层面的方案归纳）。

## Decisions

### D1 目录布局：`docs/` 按「问题」分，`third_party/` 按「上游仓库名」分

文档按读者问题切（桌面 / 浏览器 / 光标 / 对照），不按语言切；子仓路径保留上游仓库原名（`SwiftAutoGUI` 含大写），减少与上游 diff 的心智负担。

### D2 引用方式：submodule，不 vendored、不只放链接

- 只放链接 → 上游改版后无法复现。
- vendored 复制 → 主仓体积膨胀、license 混杂、`git blame` 语义丢失、更新靠手工。
- submodule → 主仓只存一个 commit 指针，可精确回到「写文档时的那个版本」。

代价：子仓 commit 需要主动 bump，接受（调研仓本就应该钉版本）。

### D3 子仓清单划分（11 个）

| 层 | 子仓 | 读它的目的 |
|---|---|---|
| 桌面 AX | `atomacos`、`axuielement-rs` | 高层封装 vs 安全绑定，两条读 AX 树的路径 |
| 桌面自动化 | `SwiftAutoGUI` | 键鼠/截屏/图像匹配的 Swift 侧完整实现 |
| 浏览器 CDP 绑定 | `chrome-remote-interface`、`nodriver`、`cdpilot` | 1:1 协议映射 → 无 Selenium 实现 → 单文件极简实现 |
| 浏览器 Agent | `browser-use`、`playwright-mcp`、`stagehand`、`skyvern` | 四种 Agent 闭环范式对照 |
| 可见光标 | `humanjs`、`cdpilot` | 贝塞尔轨迹 + SVG 叠加层 |

### D4 `examples/` 用 Python 起步，不追求多语言

首个示例选 `atomacos`（纯 Python、API 扁平），能在一屏内表达「拿 AX 树 → 找到控件 → 触发动作」。Rust/Swift/TS 示例等有真实需求再补，避免为对称而写空壳。

### D5 license 边界

`nodriver`、`skyvern` 为 AGPL-3.0：**只读源码、只在子仓里存在**，任何从它们抄来的代码不得进入主仓产物（主仓 `examples/` 只用 MIT/GPLv2 的 `atomacos` 与公开协议文档）。README 表格中标 ⚠️。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 |
|---|---|---|
| 11 个子仓全量 clone 体积大（`skyvern`、`browser-use` 均较大） | 首次同步慢 | README 默认只给单路径 `--init`，全量 `--recursive` 作为可选 |
| 上游默认分支改名或归档 | `submodule update --remote` 失败 | `.gitmodules` 记录具体 url + 首次关联 commit；失败时改 url 而非删记录 |
| TCC 授权无法在 CI/无人环境复现 | 桌面侧示例不可自动化验证 | 示例显式检测 `AXIsProcessTrusted()` 并打印授权引导 |
| AGPL 传染 | 若误拷代码进主仓产物 | D5 边界 + README ⚠️ 标注 |

## 待核实

1. `axterminator`（Rust MCP）—— 任务书标注「协议非纯 MIT，待核实后再决定是否收」。**本阶段不收**，仅在本文档登记；核实点：仓库 URL 是否长期存在、license 具体条款、是否 MCP-only。
2. `cdpilot` 的 license 与「单文件」定位以任务书清单为准，已在子仓关联时保留原 URL；若上游实际为双文件/多文件，以实际 clone 结果为准更新文档，不改 URL。
3. 各库默认分支名未逐个记录（关联时以 git 实际 HEAD 为准，commit 已钉在 `.gitmodules` 之外由 gitlink 承载）。

## Migration Plan

无历史包袱，本 change 即初始化。archive 后，后续每次「加一个库 / 加一篇文档」走独立 change。

## Open Questions

- 是否需要为「Windows UIA / Linux AT-SPI2」也各收一个子仓？当前只写文档对照，暂不引入源码，等实际用到再决策。
