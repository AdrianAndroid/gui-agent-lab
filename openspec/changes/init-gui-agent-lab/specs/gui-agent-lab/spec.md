# Spec Delta: gui-agent-lab

## ADDED Requirements

### Requirement: Third-Party Source As Submodules

仓库 SHALL 以 `git submodule` 形式引用所有需要研读的第三方开源库，MUST NOT 在主仓中存放第三方源码副本。每个被引用的库 SHALL 在 `.gitmodules` 与 `README.md` 的「第三方源码」节中同时出现，且记录仓库 URL、语言、license 与用途。

#### Scenario: 关联一个第三方库

- **GIVEN** 清单中存在一条标记为必须关联的库
- **WHEN** 执行 `git submodule add <url> third_party/<path>`
- **THEN** `.gitmodules` 出现该 path 与 url 条目，`third_party/<path>` 作为 gitlink 被索引
- **AND** 主仓中不出现该库的 `.py` / `.ts` / `.swift` / `.rs` 源码副本

#### Scenario: 按需同步子仓源码

- **GIVEN** 主仓已完成 clone 但未初始化子仓
- **WHEN** 执行 `git submodule update --init third_party/atomacos`
- **THEN** 仅该路径的源码被检出到锁定 commit，其他子仓保持未初始化
- **AND** 执行 `git submodule update --remote third_party/atomacos` 可将该路径推进到上游最新

#### Scenario: 纯包管理器依赖不入子仓

- **GIVEN** 某依赖通过 pip / npm / cargo 分发（如 `pyobjc-framework-ApplicationServices`、`pyautogui`、`playwright` 包本身）
- **WHEN** 整理第三方源码清单
- **THEN** 该依赖只出现在 README 的「包管理器依赖」节，不创建 submodule

### Requirement: License Awareness

仓库 SHALL 明确标注每个第三方库的 license，其中 AGPL-3.0 库 MUST 在 README 与 `docs/` 中标注传染性风险与「仅学习不商用嵌入」的边界。

#### Scenario: 引用 AGPL 库

- **GIVEN** `nodriver` 与 `skyvern` 均为 AGPL-3.0
- **WHEN** 读取 README 的第三方源码表
- **THEN** 该两行 license 列带警示标记，且文中说明仅用于阅读实现、不嵌入主仓产物

### Requirement: Principle Docs Map To Source

每篇 `docs/` 原理文档 SHALL 至少指向一个具体子仓路径（`third_party/<path>`）作为可验证的实现依据，README SHALL 给出「docs 章节 ↔ 子仓路径」的互指映射。

#### Scenario: 从文档跳到源码

- **GIVEN** 读者正在读 `docs/02-browser-cdp.md`
- **WHEN** 文中提到 `Input.dispatchMouseEvent` 与 iframe 坐标偏移
- **THEN** 文档给出对应子仓路径与文件级入口（如 `third_party/chrome-remote-interface` 的协议映射、`third_party/cdpilot` 的单文件实现）

### Requirement: Honest Execution Status

`examples/` 中的示例 SHALL 在注释中标明目标平台与运行前提（TCC 授权、`--remote-debugging-port=9222` 等）。文档与 README MUST NOT 声称某示例已在未实际验证的环境跑通。

#### Scenario: 示例未能实机验证

- **GIVEN** 示例依赖 macOS 辅助功能授权或特定 Chrome 启动参数
- **WHEN** 该前提在编写环境中不成立
- **THEN** 该示例以「未实机验证 + 缺失前提」明确标注，脚本内给出可读的失败提示

### Requirement: OpenSpec First

任何目录或代码落地前 SHALL 先完成 `openspec/changes/<change-name>/` 下的四件套（proposal、specs、design、tasks），顺序为 proposal → specs → design → tasks → implement。

#### Scenario: 校验本 change

- **GIVEN** `init-gui-agent-lab` 四件套已写完
- **WHEN** 执行 `openspec validate init-gui-agent-lab --strict`
- **THEN** 校验通过，无缺失工件或格式错误
