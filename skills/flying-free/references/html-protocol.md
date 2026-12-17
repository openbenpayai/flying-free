# 页面协议（page.html）

flying-free 的成品就是一个自包含的 HTML 页面 `<项目目录>/page.html`。截图自检（MCP `preview_sheet` / CLI `inspect`）和视频导出（MCP `render_video` / CLI `render`）走同一条 Chrome 渲染路径，所以页面在自检拼图里什么样，成片就是什么样。

## 文件与目录

```text
<项目目录>/
├── .project.json     项目元信息（create_project / init 写入：id、title、template、canvas）
├── page.html         页面入口（MCP write_page / edit_page 或宿主文件工具写入）
├── assets/           图片、音频等本地素材（相对路径引用）
├── preview.jpg       preview_sheet / inspect 产出的自检拼图
└── <标题>.mp4        render_video / render 产出的成片
```

- 样式、脚本、SVG、字体全部内联在 `page.html`；图片 / 音频放项目内（如 `assets/`），用相对路径引用。
- 不要改 `.project.json` 和 `.ff/` 下的文件（那是 CLI / 工作台的状态）。

## 画幅

| `--canvas` / 项目画幅 | 导出尺寸 | 典型用途 |
| --- | --- | --- |
| `16:9`（默认） | 1920×1080 | 横屏讲解、演示、汇报、落地页 |
| `9:16` | 1080×1920 | 竖屏短视频、故事片 |
| `1:1` | 1080×1080 | 方形邀请卡、海报 |
| `4:5` | 1080×1350 | 小红书 / 朋友圈封面 |

- 页面本身**不滚动**：`html, body { margin:0; width:100%; height:100%; overflow:hidden }`，所有内容放得进一屏。
- 尺寸用 `vw` / `vh` 相对视口，不要写死 `px` 做布局——页面会在预览尺寸和导出尺寸下等比缩放。
- 在设计稿里自己定一套基准（如 16:9 按 1280×720 或 1920×1080），但要保证换到表中导出分辨率时画面一致。
- 画幅优先级：调用方显式传 `--canvas` > 页面 `window.__ff.meta.width/height` > `16:9`。写了 `window.__ff.meta` 的宽高就必须是表里的尺寸（或 320–3840 之间的合法宽高），否则会按它出片。

## 时长

三选一（优先级从高到低）：

1. `window.__ff.meta.durationMs`：`<script>window.__ff = { meta: { durationMs: 12000 } };</script>`
2. `<html data-duration-ms="12000">`（或 `<body>` 上）
3. 不写：按页面里最晚结束的有限时长 CSS 动画 / transition + 0.5 秒；再没有就默认 5 秒。

时长会被限制在 **1–120 秒**，默认按 **30fps** 逐帧导出。长视频 / 有明确节奏的页面一定要显式写时长（与分幕时间表的最后一幕对齐）。

## 画布与音频声明（`window.__ff.meta`）

```html
<script>
window.__ff = {
  meta: {
    width: 1920,          // 画布宽（与画幅一致）
    height: 1080,         // 画布高
    durationMs: 45000,    // 可选：成片时长（毫秒）
    audio: {              // 可选：需要混音时声明；文件必须真实存在于项目内
      voice: [{ path: "assets/voice-1.mp3", startMs: 0 }],
      music: { path: "assets/bgm.mp3", gainDb: -18 },
    },
  },
};
</script>
```

- 写了 `audio` 但文件不存在，导出会报 `missing_audio` 失败。CLI 不负责生成配音 / 配乐：没有现成音频文件就不要声明 `audio`。
- `window.__ff.meta` 在页面脚本任何位置执行都可以，但建议放在 `<head>` 末尾或 `<body>` 开头，保证首帧前就存在。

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
