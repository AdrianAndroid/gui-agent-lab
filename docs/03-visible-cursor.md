# 03 · 可见光标：让用户看见 Agent 在点哪

> 对应源码：`third_party/humanjs`（贝塞尔光标轨迹 + 拟人化输入 + 可见光标叠加）、
> `third_party/cdpilot`（纯 CDP 的 glow 边框/光标/点击涟漪视觉反馈）

## 1. 为什么需要它

CDP 的 `Input.dispatchMouseEvent` 是**纯协议事件**：它把坐标塞进渲染进程，浏览器不会为它画任何东西。系统光标也不会动（`Input` 域不操作 OS 光标）。所以：

- 用户视角：页面自己动了，但没有任何「是谁在点」的线索。
- 调试视角：无法判断 Agent 点的是不是它以为的那个位置。

「可见光标」就是**Agent 自己画一个假光标 + 一套交互反馈**，把隐式的协议事件变成可见的动作。这既是 UX（信任感），也是功能（录屏演示、人工复核、回放）。

## 2. 浏览器侧：SVG/DOM 叠加层

核心三步：

1. **注入**一个绝对定位、不参与命中测试的叠加层。
2. **驱动它**：每次动作前把光标 transform 到目标坐标（走 CSS transform 比改 `left/top` 更省，能吃到 GPU 合成）。
3. **导航后重新注入**：页面刷新/跳转会清掉所有 DOM。

最小骨架（这就是各家库的共性做法）：

```js
const layer = document.createElement('div');
layer.id = '__agent_cursor_layer__';
layer.style.cssText = `
  position: fixed; left: 0; top: 0;
  width: 100vw; height: 100vh;
  z-index: 2147483647;
  pointer-events: none;   /* 关键：不拦截真实点击 */
  contain: layout style;   /* 限制层内样式/布局外溢 */
`;
```

`pointer-events: none` 是**硬要求**：否则叠加层会吃掉真实点击，Agent 自己把页面点坏了。`z-index` 用 `2147483647` 是各家的默契上限。

### 三个必须处理的问题

| 问题 | 现象 | 处理 |
|---|---|---|
| 页面导航 / SPA 路由 | 光标消失 | `Page.addScriptToEvaluateOnNewDocument` 预注册注入脚本，或监听 `Page.frameNavigated` 后重注入 |
| 动作坐标 vs 渲染坐标 | 光标画在 A 点，实际点到 B 点 | 光标位置用**同一份 rect**（即实际用于 dispatch 的坐标），不要各自计算 |
| 点击涟漪的时序 | 涟漪一闪而过或永不消失 | 用 `animationend` 或 `requestAnimationFrame` 驱动，别用 setTimeout 堆叠 |

### `third_party/humanjs`：轨迹、拟人化与可见光标

`humanjs` 是一个 pnpm monorepo（`packages/core`、`packages/playwright`、`packages/mcp`…），关注的是**「像人」而不是「像机器」**：

- 鼠标从 A 到 B 不走直线，而是**贝塞尔曲线 + 带抖动的中间点**（`packages/core/src/bezier`、`humanize-path`、`scroll`），速度曲线近似 Fitts 定律（先加速后减速，接近目标时步长变短）。
- 输入不是一次性塞入，而是带随机间隔的逐字符事件（`packages/core/src/typing`），这是当前反自动化检测的主要关注点之一。
- 可见光标就是 `packages/playwright/src/mouse-helper/index.ts` 的 `installMouseHelper()`。值得抄的实现细节（已在源码中核实）：
  - `position: fixed; pointer-events: none; z-index: 2147483647`，用 `will-change: transform` + `transform: translate(x,y)` 驱动。
  - **它自己不产生光标位置**，而是监听 `mousemove` 事件跟随：Playwright 合成的移动本来就在发生，只是页面不画系统光标。这个职责划分很干净——光标只是「渲染已发生的事件」。
  - 用 `transition: transform 110ms ease-out` 做补间，比步进更长的平滑，视觉上是连续移动而非一跳一跳。
  - 重注入用 `addInitScript`（等价于 `Page.addScriptToEvaluateOnNewDocument`），**幂等守卫查 DOM 而不是查 window 标记**：`document.querySelector('[data-humanjs-cursor]')`。原因写在注释里——SPA 换 document 但保留同一个 `window`，window 标记会假阳性。
  - 涟漪：`mousedown` 时在坐标插入 28px 圆环，`@keyframes humanjs-ripple` 0.45s，`z-index: 2147483646`，500ms 后 `remove()`。

读它的价值：看清「人类化参数」到底怎么落到代码里（速度函数、抖动幅度、停顿分布、补间时长），而不是玄学描述。

### `third_party/cdpilot`：极简全流程

`cdpilot` 是「零依赖、纯 CDP」的实现（Node 入口 `bin/cdpilot.js`，另附单文件 Python 版 `src/cdpilot.py`），视觉反馈整套都在 `src/cdpilot.py` 里，做得很直白（已核实）：

| 组件 | DOM/JS 手段 | 作用 |
|---|---|---|
| glow 边框 | `#cdpilot-glow-overlay`：`position: fixed` 铺满视口、`pointer-events: none`、`z-index: 2147483646`、`animation: cdpilot-pulse 2s infinite` | 告诉用户「这个页面正被 Agent 控制」 |
| AI toast | `#cdpilot-ai-toast`（`z-index: 2147483647`，底部滑入） | 明示「Browser is controlled by AI — please wait」 |
| 输入拦截 | `#cdpilot-input-blocker` + 移除接口 | Agent 操作期间**挡住真人输入**，避免抢焦点 |
| 虚拟光标 | 24×24 SVG 箭头（`#22c55e`），`left/top` 定位并 -3/-2 微调 | 与 humanjs 不同，这里是**主动摆位置**而不是跟随事件 |
| 点击涟漪 | `.cdpilot-ripple` + `.cdpilot-ripple-inner`，700ms 后 `remove()` | 点击可见 |
| 键盘回显 | `#cdpilot-keystroke`，2s 后淡出 | 输入可见 |

调用面只有一个 `window.__cdpilot_vfx` 对象（`moveCursor` / `ripple` / `hideCursor` / `keystroke`），注入走最朴素的 `Runtime.evaluate`。

读它的价值：**最小的能跑起来的一套**，且它比别家多做了一件事——把「用户别插手」也当成产品设计的一部分（toast + 输入拦截）。先抄它的注入流程，再叠加 humanjs 的轨迹参数。

## 3. 桌面侧：光标轨迹 + 点击涟漪

桌面没有「注入一个 DOM」这回事，两条路：

| 路线 | 做法 | 代价 |
|---|---|---|
| 移动真实系统光标 | `CGWarpMouseCursorPosition` + 中间帧插值 | 会抢占用户光标；用户一动鼠标就打架 |
| 自绘覆盖层 | 建一个透明无边框窗口（`NSWindow`，`.borderless` + `ignoresMouseEvents`），在里面画光标/涟漪 | 需要额外窗口管理；录屏时更干净 |

桌面的「拟人轨迹」与浏览器是一套数学：控制点贝塞尔 + 速度曲线 + 微抖动，只是渲染目标从 DOM 变成 Core Graphics / SwiftUI Canvas。`third_party/SwiftAutoGUI` 提供了移动/点击/截屏/图像匹配的原语，可以直接拿来做覆盖层驱动。

## 4. 设计取舍

- **光标位置必须与实际命中点来自同一数据源**。两边各自算一次坐标，是这类功能最常见的 bug。
- **叠加层要能在「调试可关」**：正式跑任务时关掉，减少一次 evaluate 与一次重排。
- **不要用叠加层做命中测试**：它是展示层，`pointer-events: none` 后就只剩画图。
- **录屏友好**：涟漪/轨迹要给足停留时间（200–400ms），否则人眼看不到。
- **叠加层要从「抓取」里排除**：skyvern 的做法是给所有覆盖层元素打 `data-pw-overlay`，
  截图前隐藏、DOM 抓取时跳过。否则 Agent 的下一轮观察会看到自己画的光标，把上下文污染成假节点。

## 5. 源码索引（路径已核实）

`git submodule update --init third_party/humanjs third_party/cdpilot` 后可直接对照：

| 想读什么 | 文件 |
|---|---|
| 可见光标叠加层（SVG + 跟随 mousemove） | `third_party/humanjs/packages/playwright/src/mouse-helper/index.ts` → `installMouseHelper()` |
| 重注入 / 幂等守卫 | 同上：`addInitScript` + `document.querySelector('[data-humanjs-cursor]')` |
| 贝塞尔轨迹 | `third_party/humanjs/packages/core/src/bezier/index.ts`、`humanize-path/index.ts` |
| 拟人化逐字符输入 | `third_party/humanjs/packages/core/src/typing/index.ts` |
| 滚动/读取的拟人化 | `third_party/humanjs/packages/core/src/scroll/index.ts`、`reading/index.ts` |
| glow 边框 + AI toast + 输入拦截 | `third_party/cdpilot/src/cdpilot.py`（搜 `cdpilot-glow-overlay` / `cdpilot-ai-toast` / `cdpilot-input-blocker`） |
| 光标 + 涟漪 + 键盘回显 | `third_party/cdpilot/src/cdpilot.py`（搜 `VISUAL_FEEDBACK_JS` → `window.__cdpilot_vfx`） |
| Node 入口（零依赖 CLI） | `third_party/cdpilot/bin/cdpilot.js` |
| 点 + 拖尾 + 点击环（第三个实现，对照看） | `third_party/skyvern/skyvern/webeye/scraper/cursorOverlay.js`（`data-pw-overlay` 便于截图/抓取时排除） |

## 6. 落地检查清单

- [ ] `pointer-events: none` + 极高 `z-index` + `contain`
- [ ] 导航后自动重注入（`addScriptToEvaluateOnNewDocument` 优先）
- [ ] 光标与 dispatch 共用同一坐标
- [ ] 涟漪用动画事件收尾，避免 setTimeout 堆积
- [ ] 提供开关，默认不在生产任务里画
- [ ] 桌面侧优先「自绘覆盖层」而非搬真实光标
- [ ] 被控制期间挡住真人输入（cdpilot 的 input-blocker 思路），否则人和 Agent 会互相打断
