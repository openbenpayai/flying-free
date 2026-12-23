# 页面协议（page.html）

flying-free 的成品就是一个自包含的 HTML 页面 `<项目目录>/page.html`。它可以由你直接手写（简单作品），也可以由 `build_composition` 从 `composition.json` + `scenes/*.html` + 旁白 / 配乐 / 音效 / 字幕组装而来（多幕长片或需要逐幕精修的作品）。无论哪种来源，最终都遵守同一份页面协议。截图自检（MCP `preview_sheet` / CLI `inspect`）和视频导出（MCP `render_video` / CLI `render`）走同一条 Chrome 渲染路径，所以页面在自检拼图里什么样，成片就是什么样。

## 文件与目录

```text
<项目目录>/
├── .project.json     项目元信息（create_project / init 写入：id、title、canvas）
├── page.html         页面入口（MCP write_page / edit_page 或宿主文件工具写入）
├── brief.json        已确认的创作方案（save_brief 写入）
├── drafts/           方向草稿（可选，save_drafts 写入）
├── assets/           图片、视频、音频、字体等本地素材；manifest.json 是素材清单，narration.json 是旁白清单
├── composition.json  多场景工程：场景顺序、时长、旁白引用、配乐与音效（可选）
├── scenes/<id>.html  多场景工程：每幕源码（可选，按稳定 scene id 命名）
├── captions/captions.json  字幕唯一来源（可选）
├── preview.jpg       preview_sheet / inspect 产出的整体自检拼图
├── cover.jpg         正式页面自检产出的作品封面
├── .ff/              自检质量、导出记录、上次有效作品备份、整项目版本（不要手改）
└── <标题>-16x9-1080p.mp4  按规格导出的成片（作品页或 render_video / render 产出，如 -9x16-4k.mp4）
```

- 样式、脚本、SVG、字体全部内联在 `page.html`；图片 / 音频放项目内（如 `assets/`），用相对路径引用，并建议通过 `manage_assets.import` 登记到 `assets/manifest.json`。
- 不要改 `.project.json` 和 `.ff/` 下的文件（那是 CLI / MCP 的状态）。整项目版本索引在 `.ff/versions/index.json`，内容按 SHA-256 去重存于 `.ff/objects/`。

## 结构化多场景工程（composition）

简单作品直接写 `page.html` 即可；多幕长片、场景较多、或需要「只改第 5 幕、不重写其他幕」时使用结构化工程，最终仍由 `build_composition` 组装成符合本协议的 `page.html`。

`composition.json` 主要字段：

| 字段 | 含义 |
| --- | --- |
| `version` | 固定为 `1` |
| `title` | 作品标题（可省略） |
| `durationMode` | `"extend"`（默认）：旁白变长时自动延长本幕、顺延后续场景，不压缩较短旁白；`"fixed"`：固定片长，旁白溢出、字幕越界或总时长不匹配时显式返回冲突，不缩放不截断 |
| `fixedDurationMs` | `fixed` 模式必填的固定总时长（毫秒） |
| `scenes[]` | `{ id, name, source, durationMs, narration[], assets[], tailMs }`。`id` 稳定（字母或数字开头，只含字母数字 `_` `-`，最长 64）；`source` 是 `scenes/` 下项目内路径；`narration` 可写旁白 id 或 `{ id, atMs?, gapAfterMs? }`；`tailMs` 是旁白结束后的尾留，默认 300ms |
| `music` | `{ path, gainDb?, duckDb?, fadeInMs?, fadeOutMs? }`，配乐默认增益 -18dB，旁白出现时按 `duckDb` 闪避 |
| `sounds[]` | `{ id, path, sceneId?, atMs, gainDb?, fadeInMs?, fadeOutMs?, durationMs? }`，`sceneId` 表示相对该幕起点的音效，`id` 稳定且唯一 |

工作方式：

- 用 `manage_scenes` 维护：`list` / `read` / `upsert` / `update` / `write_source` / `reorder` / `remove` / `configure`。`write_source` 只改指定幕的源码，不触碰其他场景；`update` 只改元信息；`reorder` 传完整 `ids` 顺序；`configure` 设置标题、`durationMode`、`fixedDurationMs`、`music` 与 `sounds`。
- 场景源码里引用素材写项目根路径 `assets/...`（或 `../assets/...`，组装时会规范化为根路径）。每幕源码可以是 HTML 片段或完整 HTML：`<style>` 会被自动加上 `#ff-scene-<id>` 作用域前缀并重命名 keyframes，`<script>` 中可用 `window.__ffSceneRoot` 取得本幕根节点，避免幕间样式 / 脚本互相污染。
- 旁白由 `synth_voice` 生成到 `assets/narration.json`，在场景的 `narration` 中按 id 引用；配乐与音效路径必须真实存在。`build_composition` 会把它们合并进统一时间轴与 `window.__ff.meta.audio`。
- 字幕由 `manage_captions` 维护在 `captions/captions.json`（手工 `upsert` 改字不重跑 TTS、`generate` 从旁白按句切分、`import / export` SRT/VTT），组装时成为 `window.__ff.captions` 并渲染到画面底部 overlay，同时进入导出时间轴。
- 改 `scenes/`、`captions/`、`composition.json` 或素材后，用 `build_composition` 重新组装 `page.html`。生成的页面会写入 `#ff-scene-<id>` 场景区块、`window.__ff.scenes`、`window.__ff.captions`、`window.__ff.meta.audio` 与统一 `seek(ms)`。**不要直接编辑生成的 `page.html`**——下次组装会覆盖；持续修改要落到源码、字幕或 composition 上再组装。
- 时间轴有冲突（缺旁白、`fixed` 溢出、字幕越界、总时长超过 5 分钟等）时，`build_composition` 不覆盖现有 `page.html` 并返回 `conflicts`；先解决冲突再重新组装。
- 结构化修改前会自动留存整项目版本。需要手动留存、查看、整版恢复、pin 或清理对象时用 `manage_versions`；版本不含 MP4 与 `.ff` 缓存，恢复以整项目为单位。

## 画幅与交付规格

作品页里可随时切换「比例 × 分辨率」，同一份 `page.html` 按所选规格实时预览，并按规格独立导出 MP4（默认文件名带规格后缀，如 `<标题>-16x9-1080p.mp4`，互不覆盖）：

| 比例 | 720P | 1080P（默认） | 2K | 4K | 典型用途 |
| --- | --- | --- | --- | --- | --- |
| `16:9` 横屏 | 1280×720 | 1920×1080 | 2560×1440 | 3840×2160 | B站、YouTube、教学演示 |
| `9:16` 竖屏 | 720×1280 | 1080×1920 | 1440×2560 | 2160×3840 | 抖音、视频号、Reels |
| `1:1` 方形 | 720×720 | 1080×1080 | 1440×1440 | 2160×2160 | 社交媒体 |
| `4:5` 竖版 | 720×900 | 1080×1350 | 1440×1800 | 2160×2700 | 小红书、图文信息流 |

- 页面本身**不滚动**：`html, body { margin:0; width:100%; height:100%; overflow:hidden }`，所有内容放得进一屏。
- 尺寸用 `vw` / `vh` / `vmin` 相对视口，不要写死 `px` 做布局——页面会在预览尺寸和导出尺寸下等比缩放。
- 画幅优先级：调用方显式传画幅 / 规格（作品页所选规格、`--canvas`/`--resolution`、`render_video` 的 `canvas` / `resolution`）> 页面 `window.__ff.meta.width/height` > 项目声明画幅 > `16:9`。

## 多画幅响应式（重要）

改变分辨率是保持构图提高清晰度；改变比例（横屏 ↔ 竖屏 ↔ 方形 / 4:5）需要页面自己重排布局。作品页会在切换比例时用目标规格的**真实视口尺寸**渲染 `page.html`，所以页面必须在任意规格下都成立，而不是只在某一个设计稿尺寸下好看：

- **流式布局代替绝对像素**：外层用 `display: grid / flex`，尺寸用 `100vw` / `100vh` / `vmin` / `clamp()`；字号、间距、圆角随视口缩放（例如 `font-size: clamp(20px, 6vmin, 96px)`），避免写死 `left: 480px` 这类坐标。
- **为竖屏 / 方形准备重排**：用 `@media (max-aspect-ratio: 1/1)` 或容器比例条件把横向并排改成纵向堆叠、缩小装饰、调整安全区；不要把横屏内容直接拉伸或裁切。
- **SVG / 画布相对定位**：`viewBox` + `preserveAspectRatio`，或按当前 `innerWidth / innerHeight` 计算并随 `resize` 重算；不要在脚本初始化时缓存一次视口尺寸。
- **字号与文字量**：一屏只讲一个结论；长文案别靠缩小字号硬塞，换行 / 缩写 / 拆幕更稳。
- **`window.__ff.meta.width/height` 只是设计基准声明**：不要用它强行固定布局（如写死 `body { width: 1920px }`）；页面应按当前视口自适应。`meta` 的宽高仍建议填主画幅尺寸，方便兼容旧流程与默认回退。
- **自检多画幅**：除主画幅外，至少用 `preview_sheet({ project, canvas: "9:16" })`（CLI：`inspect --canvas 9:16`）检查另一种比例；确认关键帧在横屏和竖屏下都没有溢出 / 遮挡 / 文字截断。同一画幅需要整体与局部时，用 MCP 的 `preview_sheet.groups`（最多 8 组）集中检查，不逐元素重复打开页面。

## 时长

三选一（优先级从高到低）：

1. `window.__ff.meta.durationMs`：`<script>window.__ff = { meta: { durationMs: 12000 } };</script>`
2. `<html data-duration-ms="12000">`（或 `<body>` 上）
3. 不写：按页面里最晚结束的有限时长 CSS 动画 / transition + 0.5 秒；再没有就默认 5 秒。

时长范围为 **1–300 秒（5 分钟）**，低于 1 秒按 1 秒处理；超过 5 分钟会明确报错、不会截断。默认按 **30fps** 逐帧导出。长视频 / 有明确节奏的页面一定要显式写时长（与分幕时间表的最后一幕对齐）；多场景工程的总时长由 `build_composition` 按统一时间轴写入。

## 画布与音频声明（`window.__ff.meta`）

```html
<script>
window.__ff = {
  meta: {
    width: 1920,          // 画布宽（与画幅一致）
    height: 1080,         // 画布高
    durationMs: 45000,    // 可选：成片时长（毫秒）
    audio: {              // 可选：需要混音时声明；文件必须真实存在于项目内
      voice: [{ id: "intro", sceneId: "hook", path: "assets/voice-1.mp3", startMs: 0 }],
      music: { path: "assets/bgm.mp3", gainDb: -18, duckDb: -9, fadeInMs: 300, fadeOutMs: 800 },
      sounds: [{ id: "whoosh", path: "assets/whoosh.mp3", startMs: 3200, gainDb: -6 }],
    },
  },
};
</script>
```

- 写了 `audio` 但文件不存在，导出会报 `missing_audio` 失败，`preview_sheet` 也会在 `missingAudio` 与四层审计里报告。旁白可用 `synth_voice`（CLI：`flying-free voice`）生成：默认 Edge TTS，输出 `assets/voice-<id>.mp3` 并把真实 `durationMs` / `startMs` / `endMs` 写进 `assets/narration.json`。先合成并把返回的相对路径、开始时间填入 `audio.voice`；不要按字数猜时长。配乐与音效仍由你准备文件（可先 `manage_assets.import` 入库）；缺失时不要声明。多场景工程不需要手写这些——由 `build_composition` 根据 `composition.json` 自动生成 `audio`。
- `voice[]` 字段：`{ id?, sceneId?, path, startMs, durationMs?, gainDb?, fadeInMs?, fadeOutMs? }`；`music` 字段：`{ path, gainDb?, duckDb?, fadeInMs?, fadeOutMs? }`；`sounds[]` 字段：`{ id?, path, startMs, durationMs?, gainDb?, fadeInMs?, fadeOutMs? }`。
- `window.__ff.meta.width/height` 是设计基准声明（或兼容旧流程的自检 / 导出尺寸），作品页按所选规格切换预览时以目标视口为准，页面布局应按视口自适应（见「多画幅响应式」）。
- `window.__ff.meta` 在页面脚本任何位置执行都可以，但建议放在 `<head>` 末尾或 `<body>` 开头，保证首帧前就存在。

## 作品播放协议（作品页播放器与独立 HTML）

作品页不是文件预览器，而是**作品播放器**：HTML 预览按时间线 / 分页 / 自由交互三类展示，MP4 成片走统一的播放控制。页面只需在 `window.__ff` 上声明播放协议，不需要自己写控制栏。

| 协议能力 | 作用 |
| --- | --- |
| `mode` | 作品类型：`"timeline"` 时间线动画（默认） / `"pages"` 分页演示 / `"interactive"` 自由交互 |
| `meta.durationMs` 或 `durationMs` | 总时长（毫秒）；有 scenes 时也可由最后一幕的 `endMs` 推出 |
| `scenes` | 分镜 / 分页列表：`{ id?, name, startMs, endMs, previewAtMs? }`；分页演示可只写 `{ id?, name }` |
| `seek(ms)` / `renderAt(ms)` | 定位到指定时刻（毫秒），与导出渲染器共用同一入口 |
| `goToScene(id, index)` | 跳到指定分镜 / 分页；时间线页面不实现时播放器自动退回 `seek(previewAtMs ?? startMs)` |
| `reset()` | 重置自由交互页面的状态；播放器「重置」按钮调用它 |
| `capabilities` | `{ interactive?: boolean }`；省略时由 mode 与函数推导。同时支持自由交互与自动演示的页面写 `mode: "interactive"` + `capabilities: { interactive: true }`（并实现 `seek` 与 `durationMs`） |

```html
<script>
  window.__ff = {
    meta: { width: 1920, height: 1080, durationMs: 20000 },
    mode: "timeline",
    scenes: [
      { id: "soak", name: "催芽切块", startMs: 0, endMs: 4200, previewAtMs: 1200 },
      { id: "ridge", name: "整地起垄", startMs: 4200, endMs: 8400, previewAtMs: 5400 },
      { id: "sow", name: "播种覆土", startMs: 8400, endMs: 12600, previewAtMs: 9600 },
      { id: "care", name: "出苗养护", startMs: 12600, endMs: 16800, previewAtMs: 13800 },
      { id: "sum", name: "要点总结", startMs: 16800, endMs: 20000, previewAtMs: 18000 },
    ],
    seek(ms) { render(ms); },
    goToScene(id) { /* 可选：跳幕时额外做页面内部状态切换 */ },
  };
</script>
```

- **时间线动画（`timeline`）**：播放器显示播放 / 暂停、上一幕 / 下一幕、时间、进度拖动、倍速、循环与分镜条（可收起）；打开页面即自动演示。`previewAtMs` 是点击分镜时落到的画面时刻（一般取该幕画面稳定后的时刻，省略时为 `startMs + min(500, 30% 幕长)`）。
- **分页演示（`pages`）**：播放器显示上一页 / 下一页、页码与分页条，点击分页调用 `goToScene` 切换；导出 MP4 时成片章节按分页等分总时长。
- **自由交互（`interactive`）**：页面可直接点击 / 拖动操作；播放器显示「自由交互」标签与「重置」按钮，不驱动时钟。若同时提供时间线自动演示，播放器出现 `[ 自由交互 ] [ 自动演示 ]` 切换，导出 MP4 始终导出自动演示。
- **Viewer 驱动方式**：播放时钟由作品页统一管理，通过受控的 `postMessage` 与 sandbox iframe 里的播放运行时通信（调用 `seek`，CSS 动画页面用 Web Animations API 定位），不影响沙箱隔离。页面**不要**自己写悬浮播放控件——导出 / 自检时这些控件不会自动隐藏。
- **独立 HTML 也能播放**：作品页会给预览与「下载 HTML」的页面注入播放运行时，下载后单独打开同样带轻量播放 / 翻页 / 重置控制栏；导出与自检的渲染环境会跳过运行时（`window.__FF_RENDER__`），成片画面干净且时间轴只由渲染器驱动。
- **多场景生成页面已内置协议**：`build_composition` 生成的 `page.html` 会自动写 `mode: "timeline"`、`meta.durationMs`、`meta.audio`、`scenes`（含每幕 `previewAtMs`）、`captions` 与 `seek(ms)`；每幕 CSS 动画按本幕局部时间定位，字幕 overlay 随时间切换。需要自定义交互时仍可按本协议补充。
- **分镜信息务必写全**：每幕都写 `name` 与 `startMs` / `endMs`（即使只有一幕），并让最后一幕的 `endMs` 与 `durationMs` 对齐；分镜名建议 2–6 个字，会直接成为播放器底部的章节导航。

## 自包含与联网拦截

- 截图和导出时**一切 `http(s)` / `ws(s)` 请求都会被拦截**——CDN 样式表、在线字体、外链图片、远程脚本全都拿不到。
- 字体用系统字体栈（`system-ui, "PingFang SC", sans-serif` 等）或内联 `@font-face`（base64）；图标用内联 SVG。
- 自检结果里的 `blockedRequests` 列出被拦截的地址；必须为空。

## 错误与状态检测

- 页面未捕获异常和 `console.error` 会收集进自检结果的 `pageErrors`；交付前必须为空。
- 动画必须是时间的纯函数（见 `references/animation.md`）：页面可提供 `window.__ff.seek(t)`（毫秒）自己定位每一帧；不提供时渲染器按帧推进虚拟时间并用 Web Animations API 定位 CSS 动画。
- 控制台不要打无意义日志；调试信息交付前删掉。

## 最小骨架

```html
<!doctype html>
<html lang="zh-CN" data-duration-ms="12000">
<head>
  <meta charset="utf-8">
  <title>标题</title>
  <style>
    html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
    body { background: #0f1115; color: #f5f5f7;
           font-family: system-ui, "PingFang SC", sans-serif; }
    .stage { position: relative; width: 100vw; height: 100vh; display: grid; place-items: center; }
    h1 { font-size: 6vw; margin: 0; }
  </style>
</head>
<body>
  <div class="stage">
    <h1>一句话标题</h1>
  </div>
  <script>
    window.__ff = { meta: { width: 1920, height: 1080, durationMs: 12000 } };
    // 可选：实现自己的时间轴
    // window.__ff.seek = (ms) => { /* 根据 ms 更新画面 */ };
  </script>
</body>
</html>
```

写完后用 `preview_sheet`（MCP）或 `npx -y flying-free inspect <项目目录> --json`（CLI）自检并查看生成的拼图。
