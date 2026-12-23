# 动画与时间轴规范

成片是逐帧截出来的：同一时刻重复渲染必须得到同一画面。页面里的动画、自动演示、状态切换都要遵守「画面是时间的纯函数」。

## 渲染器怎么驱动时间

- 导出 / 自检用 headless Chrome，按 30fps 逐帧推进：第 `frame` 帧对应 `t = frame / 30` 秒。
- 打开页面时先暂停所有 CSS 动画 / transition，之后每一帧用 Web Animations API 把播放头定位到 `t`（CSS 动画不跟虚拟时间走，必须显式定位）。
- `setTimeout`、`requestAnimationFrame`、`performance.now`、`Date.now` 跟着 Chrome 的虚拟时间走。
- 页面实现了 `window.__ff.seek(ms)` 或 `window.__ff.renderAt(ms)` 时，渲染器**优先**调用它，由页面自己把画面渲染到 `ms` 时刻。
- 页面没有任何有限时长动画、也没声明时长时，成片按默认 5 秒导出（`durationSource: "default"`，`inspect` 会给警告）。

## 推荐做法

### A. CSS 动画时间线（适合纯演示页）

每个元素用 CSS `@keyframes` / `animation-delay` 排出时间表，`animation-fill-mode: both` 让动画结束后保持终态；在 `<html data-duration-ms>`（或 `window.__ff.meta.durationMs`）上写总时长。

```css
.scene { opacity: 0; animation: fadeIn 400ms ease-out 0ms both; }
.scene-2 { animation-delay: 3000ms; }
@keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
```

不要写无限循环的装饰动画（除非页面自己 `seek` 控制）；避免用 `transition` 依赖点击或鼠标悬停来出画面——导出时没人操作。

### B. JS 时间线 + `window.__ff.seek(t)`（推荐给分幕长视频与可交互页面）

页面维护一个纯数据状态，`render(state)` 是状态的纯函数：

```js
window.__ff = { meta: { width: 1920, height: 1080, durationMs: 45000 }, mode: "timeline" };

const SCENES = [
  { id: "hook", name: "开场", from: 0, to: 6000 },
  { id: "chapter-1", name: "第一章", from: 6000, to: 19000 },
  // …
];

function sceneAt(t) {
  return SCENES.find((scene) => t >= scene.from && t < scene.to) ?? SCENES[SCENES.length - 1];
}

function render(t) {
  const scene = sceneAt(t);
  // 根据 t 设置文字、高亮、进度条、透明度……同一 t 两次调用结果必须一致
}

// 实时交互（拖动 / 点击）直接改状态并调用 render(当前时刻)
// 导出时由渲染器调用：把画面定位到 t 毫秒
window.__ff.seek = (t) => render(t);
// 把分幕表暴露给作品页播放器：底部出现分镜导航、上一幕 / 下一幕，点击分镜跳到该幕画面稳定时刻
window.__ff.scenes = SCENES.map((scene) => ({
  id: scene.id,
  name: scene.name,
  startMs: scene.from,
  endMs: scene.to,
  previewAtMs: scene.from + Math.min(500, (scene.to - scene.from) * 0.3),
}));
window.__ff.goToScene = (id) => {
  const scene = SCENES.find((item) => item.id === id);
  if (scene) render(scene.from);
};
render(0);
```

- 用 `seek(t)` 时不要依赖 `setTimeout` / `rAF` 自己跑时间线，否则和 `seek` 会互相覆盖。
- 状态里的数值、位置、颜色由 `t` 直接算出（或从分段表插值），不要累加增量。
- 交互页面：用户操作只改变状态；导出时 `seek(t)` 会按时间表自动演示（如滑块从 A 拖到 B、逐题作答），停在一个有意义的最终状态。这类页面声明 `mode: "interactive"` 与 `capabilities: { interactive: true }`（配套 `reset()`），作品页会提供 `[ 自由交互 ] [ 自动演示 ]` 切换，导出 MP4 走自动演示。
- 分页演示（PPT / 课件）：声明 `mode: "pages"`、`scenes: [{ id, name }, …]` 与 `goToScene(id, index)`（必要时提供 `reset()`），作品页会显示上一页 / 下一页、页码与分页条。协议细节见 `references/html-protocol.md` 的「作品播放协议」。

### C. 纯 CSS 动画时间线

按做法 A 用 `@keyframes` + `animation-delay` 排时间表，同时声明 `mode: "timeline"`、`meta.durationMs` 与 `scenes` 即可：作品页播放器会用 Web Animations API 按同一套规则定位 CSS 动画，不需要额外写 JS。注意不要写无限循环的装饰动画（导出会一直动，无法定位）。

## 确定性红线

- 不用 `Math.random()`（需要随机纹理就用固定种子 / 写死数据）。
- 不用 `Date.now()` / `new Date()` 驱动画面；需要时间就用传入的 `t`。
- 不在 `requestAnimationFrame` 循环里靠每帧 delta 累加状态（虚拟时间快进会导致不准）；用绝对时间计算。
- 不依赖鼠标悬停、点击、滚动、输入框焦点来出现内容；实时交互是加分项，不是导出画面的前提。
- 不在加载时异步 `fetch` 外网资源（导出拦截全部外网请求）；本地图片用相对路径并提前 `decode`。

## 节奏建议

| 场景 | 建议 |
| --- | --- |
| 短视频（5–10 秒，单屏） | 只做状态切换：淡入 / 上移 120–240ms；主画面至少静止 1.5–3 秒可读 |
| 长视频（30–90 秒，分幕） | 按已确认方案的分幕时间表；幕间转场 300–600ms；每幕不短于 3 秒 |
| 章内要点 | 逐条出现：前一条稳定后再出下一条；淡入 + 上移 8–12px，200–300ms |
| 数字滚动 | 不超过 0.8 秒，滚动结束后保持定值 ≥ 1 秒 |
| 结尾 | 结论 / 行动号召至少停留到结束前 1.5 秒；末帧就是最终状态 |
| 同时运动 | 同一时刻只有一条要点 / 一个元素在动，避免满屏一起飞 |

- 总时长、分幕时刻与 `data-duration-ms` 对齐；不写或写短了会被截断，写长了会多出静止尾巴。
- 每章 / 每幕的时长尽量均匀（±2 秒内），不要出现 3 秒以内的章节。

## 自检时怎么看动画

- 默认一次 `standard` 整体自检（`preview_sheet` 不传采样参数）已覆盖首帧、中段、末帧与转场；已有有效结果直接复用，未发生修改不重复检查。`inspect` / `preview_sheet` 的 `uniform` 按成片时长等间隔截 N 帧（1–24，默认 6，含首帧和末帧），拼成一张带时刻标签的图；`scenes` 每幕取一个代表画面，`transitions` 每个转场边界前后各一帧（上限同为 24 帧，依赖页面 `window.__ff.scenes`）。MCP 同轮需要整体与局部时用 `preview_sheet.groups`（最多 8 组）一次打开作品页，只组合同一画幅；不为单个元素反复截帧。
- 整体检查未覆盖时再按需补查：短动画确认首帧、中段、末帧；分幕长视频可用 `sampling: "scenes"`，转场密集时用 `sampling: "transitions"` 或按分镜时间一次选好 `timesMs`，确认每一幕都出现过、进度条 / 高亮同步、没有白屏或元素堆叠。`coverage` 里 `omittedScenes` 非空时，先结合本次全部返回拼图与已有报告判断是否真的漏看，确有未覆盖的关键画面再合并为一次定点补查。
- 整体检查默认返回 summary：`issues` 已汇总四层全部阻塞问题（`status` / `coverage` / `audio` 也在其中）；需要完整 `quality` / `audit`（engineering / layout / timeline / render 四层）与 `layoutIssues` 时先读已有 `.ff/quality-report.json`，或传 `detail: "compact"`。它们能发现时间轴冲突、缺失音频、文本越界等，但**不判断动画观感与节奏**，仍要实际看图。
- 首帧（`t=0.0s`）必须是有意义的初始画面，不要空白、不要停在未触发的隐藏状态。
- 末帧（最后一帧）应停在完整的结论 / 结果页，而不是动画中间的半透明状态。
- **确有异常才做针对性验证**：截图只看单帧，不能把静态拼图当作连续播放的证明。普通视频完成 standard 整体自检并实际查看拼图后即可验收；只有交互作品需要验证核心操作、用户明确要求实测，或发现明显动态 / 音画异常时，才做针对性验证（必要时才检查 Viewer 播放；不主动测试 MP4 章节跳转）。浏览器工具不可用时按 `quality-check.md` 的失败停止规则处理，不自行编写验证脚本。
- **独立 HTML 能力**：下载后的 HTML 也应能独立播放 / 翻页 / 重置（作品页注入的播放运行时提供控制栏），且导出 MP4 时控制栏不出现（渲染环境会跳过运行时）。这是页面协议要求，不需要每次创作都单独验证。
- **多场景生成页面**：`build_composition` 会把每幕 CSS 动画按本幕局部时间定位，并驱动 `window.__ff.scenes` / `captions` / `meta.audio`；修改场景源码、字幕或 composition 后要重新组装 `page.html`，再自检（组装默认已含自检，直接复用结果）。
