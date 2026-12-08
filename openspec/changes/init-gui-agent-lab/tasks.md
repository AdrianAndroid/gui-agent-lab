# Tasks: init-gui-agent-lab

## 1. OpenSpec 工件

- [x] 1.1 写 `proposal.md`（Why / What Changes / Impact）
- [x] 1.2 写 `specs/gui-agent-lab/spec.md`（ADDED Requirements + GIVEN/WHEN/THEN 场景）
- [x] 1.3 写 `design.md`（决策、风险、待核实、运行时事实偏差）
- [x] 1.4 写 `tasks.md`（本文件）
- [x] 1.5 `openspec validate init-gui-agent-lab --strict` 通过

## 2. Submodule 关联（11 个）

- [x] 2.1 `third_party/atomacos`
- [x] 2.2 `third_party/axuielement-rs`
- [x] 2.3 `third_party/SwiftAutoGUI`
- [x] 2.4 `third_party/browser-use`
- [x] 2.5 `third_party/humanjs`
- [x] 2.6 `third_party/cdpilot`
- [x] 2.7 `third_party/chrome-remote-interface`
- [x] 2.8 `third_party/nodriver`（AGPL 标注）
- [x] 2.9 `third_party/playwright-mcp`
- [x] 2.10 `third_party/stagehand`
- [x] 2.11 `third_party/skyvern`（AGPL 标注）
- [x] 2.12 核对 `.gitmodules` 条目数（11）与 `third_party/` gitlink 数（11）一致
- [x] 2.13 核对主仓未混入第三方源码副本（`git ls-files -s third_party` 全部为 `160000` gitlink）

## 3. 文档

- [x] 3.1 `docs/01-desktop-ax.md`：TCC / AXUIElement / AXObserver / 事件注入 / 坐标与 Retina
- [x] 3.2 `docs/02-browser-cdp.md`：9222 / `/json/list` / JSON-RPC / DOM 快照 / dispatchMouseEvent / iframe / 开发者模式
- [x] 3.3 `docs/03-visible-cursor.md`：SVG 叠加层 / 重注入 / 桌面轨迹与涟漪
- [x] 3.4 `docs/04-agent-comparison.md`：Codex 三通道 / browser-use / playwright-mcp / stagehand / skyvern
- [x] 3.5 每篇文档都有「源码索引（路径已核实）」节，指向具体子仓文件

## 4. 示例

- [x] 4.1 `examples/python/read_ax_tree.py`：读 AX 树
- [x] 4.2 `examples/python/click_by_axtitle.py`：按 AXTitle 点按钮（默认 dry-run）
- [x] 4.3 `examples/python/README.md`：依赖、运行方式、验证状态、真实踩坑记录
- [x] 4.4 实际执行验证：两个脚本在本机 macOS 上跑通（证据与被修复的两个 bug 记录在 `examples/python/README.md`）

## 5. 收尾

- [x] 5.1 `README.md`：定位、目录结构、第三方源码表、子仓同步命令、docs↔源码映射、包管理器依赖、license 警示、核实后的三条修正
- [x] 5.2 `git status` 确认只新增预期文件；未 commit、未 push、未建远端

## 执行中新增的事实（与原任务书不一致处，已回写 design.md）

- 运行环境实际是 macOS（`Darwin 27.2.0 arm64`），不是 Linux 云主机；目录根为 `/Users/zhaojian/Desktop/gui-agent-lab`。
  因此 `examples/` 得以实机验证，且验证结果如实记录。
- `cdpilot` 实际为「Node 零依赖 CLI（`bin/cdpilot.js`）+ 单文件 Python 版（`src/cdpilot.py`）」，非纯单 JS 文件。
- `playwright-mcp` 子仓为薄封装，实现位于 playwright 主仓 `packages/playwright-core/src/tools/mcp`。
