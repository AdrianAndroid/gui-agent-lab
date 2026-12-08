# Proposal: init-gui-agent-lab

## Why

「AI Agent 如何操作电脑与浏览器」这条链路涉及两大类栈、十余个分散的开源项目：桌面侧是 macOS Accessibility（AXUIElement / AXObserver）、CGEvent 注入与视觉兜底；浏览器侧是 CDP 协议、DOM/无障碍树快照与 Agent 闭环框架。当前没有一处能同时容纳「一手源码 + 自己写的原理文档 + 可运行的最小示例」的载体：

- 只看博客/二手文章，读不到真实实现细节（例如 AXObserver 回调线程模型、`Input.dispatchMouseEvent` 的 iframe 坐标偏移）。
- 只收藏链接，等真要对照时上游已改版，无法复现当时的代码。
- 直接 fork / vendored 复制源码进主仓，会让主仓体积与 license 混杂度失控。

因此需要建一个长期演进的学习仓：主仓只写「原理文档 + 调用示例 + 源码引用清单」，第三方源码一律以 `git submodule` 形式按 commit 锁定引用，按需同步。

## What Changes

- **新增能力** `gui-agent-lab`：一个以 OpenSpec 驱动、以 submodule 承载第三方源码的调研学习仓骨架。
- **新增 11 个 git submodule**（`third_party/` 下，`.gitmodules` 落盘），覆盖桌面 AX / 桌面自动化 / 纯 CDP 绑定 / Agent 闭环框架四类。
- **新增 `docs/` 四篇原理文档**：桌面无障碍树、浏览器 CDP、可见光标实现、Agent 方案横向对照。
- **新增 `examples/python/`**：以 `atomacos` 为入口的最小可读示例（读 AX 树 + 按 AXTitle 点击按钮），面向 macOS 编写。
- **非目标**：本阶段不建 GitHub 远端、不 push、不一次性拉满所有子仓源码、不引入任何第三方源码副本。

## Impact

- Affected specs: `gui-agent-lab`（新建）
- Affected code: 仓库根目录结构、`.gitmodules`、`README.md`、`docs/`、`examples/python/`
- 后续影响：所有后续调研（新增库、新增文档章节）都应在本 change archive 后新建独立 change，不再往本 change 追加。
