---
name: flying-free
description: >-
  Create interactive HTML visualizations, educational animations, data stories,
  presentations, posters and videos with HTML/CSS/JavaScript, then self-check
  with multi-frame screenshots and export to MP4. 当用户要求制作交互式可视化、
  教学动画、动态演示、数据故事、演示汇报、落地页、海报、互动练习或可导出视频的
  页面，或要修改已有 flying-free 项目并重新导出 MP4 时使用。
---

# Flying Free

把一句话需求变成可交互的 HTML 页面，需要时导出 MP4。**你（宿主 Agent）负责理解需求、设计内容、编写 `page.html`、看图修正；flying-free CLI 负责模板规范、项目脚手架、多帧截图自检和视频导出。** 不需要给 flying-free 配置模型或密钥——创作推理由你完成。

一次创作，多种交付：同一份 `page.html` 既是可操作的交互课件 / 可分享的独立网页 / 可演示的动态报告，也是可编辑源文件和可导出的 MP4 视频。

## 什么时候用

- 用户要做可交互、可演示、可导出视频的页面：教学演示、科普动画、数据故事、论文/成果汇报、产品发布、落地页、海报、互动练习、小工具等。
- 用户已有 flying-free 项目，要改页面、重新截图自检或重新导出成片。

## 先查环境

```bash
npx -y flying-free doctor --json
```

- `inspect.ok` 为 true 才能截图自检（需要 Chrome / Chromium / Edge）。
- `render.ok` 为 true 才能导出 MP4（还需要 `ffmpeg` 和 `ffprobe`）；缺失时把 `hints` 转告用户，不要声称已导出。
- 所有命令都支持 `--json`：stdout 输出一份 JSON，成功是 `{ "success": true, ... }`，失败是 `{ "success": false, "error": "...", "code": "...", "hint": "..." }` 并以非 0 退出。

## 工作流

1. **理解需求**：明确主题、受众、画幅（横屏 / 竖屏 / 方形）、是否需要交互、是否要成片、时长上限；资料（数据、论文、图片）不够时先问 1–2 个关键问题，不要一次抛一长串。
2. **选模板、读规范**：`npx -y flying-free templates --json` 选最接近的模板，再 `npx -y flying-free template <id>` 读完整创作规范；教学 / 科研 / 商业题材再按需读领域规范（`education` / `research` / `business`）。
3. **建项目**：`npx -y flying-free init <项目目录> --template <id> --canvas <画幅> --title "<标题>" --json`。目录名用 ASCII（如 `pythagorean`），它同时是工作台里的项目 id。
4. **写页面**：用你自己的文件工具写 `<项目目录>/page.html`（单文件、自包含），遵守 [references/html-protocol.md](references/html-protocol.md) 与 [references/animation.md](references/animation.md)。
5. **自检（必做）**：`npx -y flying-free inspect <项目目录> --frames 6 --json`，**然后用你的图片查看能力打开返回的拼图文件**（`outputPath`），按 [references/quality-check.md](references/quality-check.md) 逐项检查；有问题改 `page.html` 再 inspect，直到通过。
6. **导出（用户要求成片时）**：`npx -y flying-free render <项目目录> --output <名字>.mp4 --json`，成功后按 JSON 里的实测规格（宽高、fps、时长、字节数）向用户报告。
7. **交付**：可编辑的项目目录（含 `page.html`、`preview.jpg`）+ 成片（如有）。需要让用户亲手交互时运行 `preview <项目目录>`，要进工作台继续改运行 `studio <项目目录>`（都在前台长驻，用后台终端或交给用户执行）。

## 命令速查

| 命令 | 作用 |
| --- | --- |
| `npx -y flying-free doctor [--json]` | 检查 Node / Chrome / ffmpeg 等依赖 |
| `npx -y flying-free templates [--json]` | 列出模板（id、画幅、时长、场景）与领域规范 |
| `npx -y flying-free template <id> [--json]` | 输出某个模板 / 领域规范的完整创作规范 |
| `npx -y flying-free init <目录> [--template <id>] [--canvas 16:9] [--title <标题>] [--json]` | 初始化项目（写入 `.project.json`） |
| `npx -y flying-free inspect [目录] [--frames 1-12] [--canvas <画幅>] [--output preview.jpg] [--json]` | 多帧截图拼图 + 页面报错 / 外网请求检测 |
| `npx -y flying-free render [目录] [--output <名字>.mp4] [--canvas <画幅>] [--fps 30] [--json]` | 导出 MP4 |
| `npx -y flying-free preview [目录] [--port 4173] [--no-open]` | 启动本地交互预览（静态服务） |
| `npx -y flying-free studio <目录> [--port 30140] [--no-open]` | 在 flying-free 工作台打开项目 |

`[目录]` 省略时是当前目录；`init` 的目录必填。`--output`（inspect / render）必须是项目内相对路径：inspect 默认写 `preview.jpg`，render 默认按项目标题命名。

## 参考文档（按需读）

- [references/creation.md](references/creation.md) — 完整创作流程、需求确认要点、改稿 / 续改规则、模板内部工具名对照
- [references/html-protocol.md](references/html-protocol.md) — 页面契约：画幅、`window.__ff.meta`、时长、音频、自包含、示例骨架
- [references/animation.md](references/animation.md) — 动画与时间轴规范：确定性、`window.__ff.seek(t)`、节奏与转场
- [references/templates.md](references/templates.md) — 模板索引：何时选哪个模板、画幅 / 时长 / 场景一览
- [references/quality-check.md](references/quality-check.md) — 自检清单：怎么看截图拼图、修什么、交付前检查

## 原则

- **用宿主自己的模型与联网 / 文件工具**，不要要求用户再给 flying-free 配密钥；没有联网能力时基于用户给的资料创作并说明局限，不编造数据或文献。
- **保留已有项目**：改稿前先读现有 `page.html`，只改受影响的部分，不覆盖用户素材。
- **页面自包含**：不引外网 CDN / 字体 / 图片；固定画幅、不滚动、时长可控。
- **先看后交**：没有实际查看过截图拼图、没有核对 `pageErrors` / `blockedRequests`，不要说「已完成」或「已导出」。
- **如实报告**：durationMs / 分辨率 / 视频字节数取命令返回的实测值；失败时说明原因与 `hint`。
