# 页面协议（page.html）

成品是自包含的 HTML 页面 `<项目目录>/page.html`：可直接手写（简单作品），或由 `build_composition` 从 `composition.json` + `scenes/*.html` + 旁白/配乐/音效/字幕组装（多幕作品）。自检（`preview_sheet` / `inspect`）与导出（`render_video` / `render`）走同一条 Chrome 渲染路径，拼图里什么样，成片就是什么样。

## 目录

```text
<项目目录>/
├── page.html / brief.json / drafts/          成品页 / 已确认方案 / 方向草稿
├── assets/                                   素材；manifest.json 素材清单，narration.json 旁白清单
├── composition.json + scenes/<id>.html       多场景工程（可选）
├── shared/                                   作品级公共资源（可选）：theme.css / motion.js / symbols.svg
├── captions/captions.json                    字幕唯一来源（可选）
├── preview.jpg / cover.jpg                   自检拼图 / 作品封面
├── .ff/                                      质量、导出、备份、版本状态（不要手改）
└── <标题>-<规格>.mp4                          如 -16x9-1080p.mp4（作品页或 render 产出）
```

- 样式、脚本、SVG、字体全部内联；图片 / 音频放项目内用相对路径（建议 `manage_assets.import` 登记）。
- 不要改 `.project.json` 与 `.ff/`；整项目版本在 `.ff/versions/` 与 `.ff/objects/`。

## 多场景工程（composition）

多幕 / 长片 / 需要逐幕精修时用，最终由 `build_composition` 组装为符合本协议的 `page.html`。

| 字段 | 含义 |
| --- | --- |
| `version` | `1` |
| `title` | 作品标题（可省略） |
| `durationMode` | `extend`（默认）：旁白变长自动延长本幕并顺延后续；`fixed`：固定片长，溢出 / 越界显式返回冲突，不缩放不截断 |
| `fixedDurationMs` | `fixed` 模式必填总时长（毫秒） |
| `scenes[]` | `{ id, name, source, durationMs, narration[], assets[], tailMs }`；`id` 稳定（字母或数字开头，`A-Za-z0-9_-`，≤64）；`source` 在 `scenes/` 下；`narration` 为旁白 id 或 `{ id, atMs?, gapAfterMs? }`；`tailMs` 默认 300 |
| `music` | `{ path, gainDb?, duckDb?, fadeInMs?, fadeOutMs? }`；默认 -18dB，旁白出现时按 `duckDb` 闪避 |
| `sounds[]` | `{ id, path, sceneId?, atMs, gainDb?, fadeInMs?, fadeOutMs?, durationMs? }`，`sceneId` 相对该幕起点 |

- 用 `manage_scenes` 维护：`list / read / upsert / update / write_source / reorder / remove / configure`；`write_source` 只改一幕。
- 场景源码可写 HTML 片段或完整 HTML：`<style>` 自动加 `#ff-scene-<id>` 作用域并重命名 keyframes，`<script>` 用 `window.__ffSceneRoot` 取本幕根节点；素材路径写项目根 `assets/...`（或 `../assets/...`，组装时规范化）。
- 旁白由 `synth_voice` 写入 `assets/narration.json`（可用 `sceneId` 自动关联场景）；配乐 / 音效路径必须真实存在；字幕在 `captions/captions.json`（`manage_captions` 维护）。`build_composition` 把它们合并进统一时间轴，生成 `#ff-scene-<id>`、`window.__ff.scenes`、`captions`、`meta.audio` 与统一 `seek(ms)`。
- 改 `scenes/`、`captions/`、`composition.json` 或素材后再 `build_composition`；**不要直接改生成的 `page.html`**（会被覆盖）。
- 作品级公共资源放 `shared/`，组装时自动内联：`theme.css` 保持全局（不加 `#ff-scene-` 前缀，定义 `:root` 变量与公共类）；`motion.js` 在场景脚本之前执行；`symbols.svg` 的 `<symbol>` / `<defs>` 放进隐藏 SVG 容器，可被各幕 `<use href="#id" />` 引用（外层 `<svg>` 壳会被去掉）。组装页在场景脚本之前自动注入 `window.ff` 轻量动画原语（时间 / 插值 / 缓动 / transform / opacity / reveal / drawPath / followPath / counter / formatNumber / seededRandom）；可选使用，自定义 `window.__ff.seek` 时间轴仍是最终时间源。
- 冲突（缺旁白、`fixed` 溢出、字幕越界、超过 5 分钟等）时不覆盖现有 `page.html`，返回 `conflicts`。结构化修改前自动留存整项目版本；`manage_versions` 可手动快照 / 查看 / 整版恢复 / `restore_page` 恢复上次有效页面 / pin / prune（不含 MP4 与 `.ff` 缓存）。

## 画幅与交付规格

作品页可随时切换「比例 × 分辨率」，同一份 `page.html` 按所选规格实时预览并独立导出 MP4（文件名带规格后缀，互不覆盖）：

| 比例 | 720P | 1080P（默认） | 2K | 4K |
| --- | --- | --- | --- | --- |
| `16:9` | 1280×720 | 1920×1080 | 2560×1440 | 3840×2160 |
| `9:16` | 720×1280 | 1080×1920 | 1440×2560 | 2160×3840 |
| `1:1` | 720×720 | 1080×1080 | 1440×1440 | 2160×2160 |
| `4:5` | 720×900 | 1080×1350 | 1440×1800 | 2160×2700 |

- 页面不滚动：`html, body { margin:0; width:100%; height:100%; overflow:hidden }`，内容放进一屏。
- 尺寸用 `vw` / `vh` / `vmin` / `clamp()`，不写死 `px` 布局；页面会在预览与导出尺寸下等比缩放。
- 画幅优先级：调用方显式规格（作品页、`--canvas` / `--resolution`、`render_video`）> `meta.width/height` > 项目画幅 > `16:9`。

## 多画幅响应式

改分辨率是提高清晰度；改比例（横 ↔ 竖 ↔ 方 / 4:5）必须由页面重排。作品页用目标规格的真实视口渲染，页面要在任意规格下成立：

- 外层用 `grid` / `flex`，尺寸用 `100vw` / `100vh` / `vmin` / `clamp()`，不写死 `left: 480px` 这类坐标。
- 用 `@media (max-aspect-ratio: 1/1)` 或容器比例条件把横排改成竖排、缩小装饰、调整安全区；不要拉伸或裁切横屏内容。
- SVG 用 `viewBox` + `preserveAspectRatio` 或按 `innerWidth / innerHeight` 计算并随 `resize` 重算，不缓存一次视口尺寸。
- 一屏一个结论；长文案换行 / 缩写 / 拆幕，不靠缩小字号硬塞。
- `meta.width/height` 只是设计基准与回退，不要据此固定 `body { width: 1920px }`。
- 画幅验收规则：创作时保持多画幅响应式能力，验收时只检查用户实际要求交付的画幅。单画幅交付只检查该画幅；多画幅交付每个目标画幅分别检查一次、主画幅最后检查；不主动追加竖屏、方形等无关检查。`canvas` 是 `preview_sheet` / `inspect` 的顶层参数，`groups` 只组合同一画幅的整体与局部，不能按组指定不同画幅。

## 时长

优先级：`window.__ff.meta.durationMs` > `<html data-duration-ms="12000">`（或 `<body>`）> 最晚结束的有限 CSS 动画 / transition + 0.5 秒 > 默认 5 秒。

范围 1–300 秒：低于 1 秒按 1 秒，超过 5 分钟明确报错、不截断。默认 30fps 导出。长视频或有时序的页面要显式写时长，并与分幕表最后一幕对齐。

## `window.__ff.meta`（画布 / 时长 / 音频 / 播放）

```html
<script>
window.__ff = {
  meta: {
    width: 1920, height: 1080,           // 设计基准；页面仍按当前视口自适应
    durationMs: 20000,                   // 可选；也可用 <html data-duration-ms>
    audio: {                             // 可选；文件必须真实存在
      voice: [{ id: "intro", sceneId: "hook", path: "assets/voice-intro.mp3", startMs: 0 }],
      music: { path: "assets/bgm.mp3", gainDb: -18, duckDb: -9, fadeInMs: 300, fadeOutMs: 800 },
      sounds: [{ id: "whoosh", path: "assets/whoosh.mp3", startMs: 3200, gainDb: -6 }],
    },
  },
  mode: "timeline",                      // timeline（默认）| pages | interactive
  scenes: [                              // 分镜 / 分页；最后一幕 endMs 与 durationMs 对齐
    { id: "hook", name: "开场", startMs: 0, endMs: 12000, previewAtMs: 1500 },
    { id: "end", name: "收束", startMs: 12000, endMs: 20000, previewAtMs: 13800 },
  ],
  seek(ms) { /* 可选：按毫秒定位画面；与导出一致 */ },
  goToScene(id, index) { /* 可选：跳幕 / 翻页 */ },
  reset() { /* 自由交互页重置 */ },
  capabilities: { interactive: true },   // 可选；同时支持交互与自动演示时用
};
</script>
```

- 字段：`voice[]` = `{ id?, sceneId?, path, startMs, durationMs?, gainDb?, fadeInMs?, fadeOutMs? }`；`music` = `{ path, gainDb?, duckDb?, fadeInMs?, fadeOutMs? }`；`sounds[]` = `{ id?, path, startMs, durationMs?, gainDb?, fadeInMs?, fadeOutMs? }`。`meta` 建议放 `<head>` 末尾或 `<body>` 开头，保证首帧前就存在。
- 声明了 `audio` 但文件不存在会报 `missing_audio`（导出失败，自检进 `missingAudio` 与四层审计）。旁白用 `synth_voice` 生成（Edge TTS 默认输出 `assets/voice-<id>.mp3`，实测时长写入 `assets/narration.json`），不要按字数猜；配乐 / 音效可先 `manage_assets.import`。多场景工程由 `build_composition` 自动生成 `meta.audio`。
- `mode`：`timeline` 时间线动画（默认）、`pages` 分页演示（scenes 可只写 `{ id?, name }`）、`interactive` 自由交互（不驱动时钟，导出始终演示自动时间线）。`previewAtMs` 省略时为 `startMs + min(500, 30% 幕长)`。
- 播放器由作品页/独立 HTML 注入（受控 `postMessage` + sandbox iframe；导出 / 自检用 `window.__FF_RENDER__` 跳过）。页面**不要**自己写悬浮播放控件；分镜 `name` 建议 2–6 字并写全 `startMs/endMs`。

## 自包含与诊断

- 截图 / 导出时所有 `http(s)` / `ws(s)` 请求都被拦截：字体用系统字体栈或内联 base64，图标用内联 SVG；自检 `blockedRequests` 必须为空。
- 页面未捕获异常与 `console.error` 进 `pageErrors`，交付前必须为空；不要留调试日志。
- 动画必须是时间的纯函数（见 `animation.md`）：可提供 `window.__ff.seek(t)`（毫秒）定位；不提供时渲染器按帧推进虚拟时间并用 Web Animations API 定位 CSS 动画。

## 最小骨架

```html
<!doctype html>
<html lang="zh-CN" data-duration-ms="12000">
<head>
  <meta charset="utf-8"><title>标题</title>
  <style>
    html, body { margin:0; width:100%; height:100%; overflow:hidden; }
    body { background:#0f1115; color:#f5f5f7; font-family:system-ui,"PingFang SC",sans-serif; }
    .stage { position:relative; width:100vw; height:100vh; display:grid; place-items:center; }
    h1 { font-size:6vmin; margin:0; }
  </style>
</head>
<body>
  <div class="stage"><h1>一句话标题</h1></div>
  <script>window.__ff = { meta: { width: 1920, height: 1080, durationMs: 12000 } };</script>
</body>
</html>
```

写完后用 `preview_sheet`（MCP）或 `npx -y flying-free inspect <项目目录> --json`（CLI）自检并查看拼图。
