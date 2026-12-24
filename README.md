# flying-free

**在 Agent 对话里创作和修改，在本地作品页里预览和交付。** flying-free 把教学动画、数据故事、交互练习和演示汇报做成可操作的 HTML 页面。同一份作品可以下载为离线网页，也可以按不同画幅导出 MP4。

宿主 Agent（如 Codex、Claude Code、Cursor）负责理解需求、设计分镜、编写页面和看图验收。flying-free 负责管理项目、组装场景、合成旁白、截图检查和渲染导出。**MCP Server 不运行另一个大模型，也不需要配置大模型密钥。** 项目文件与渲染留在本机；使用云端旁白时，文案会发送给所选语音服务。

![作品空间 Viewer：晨雾咖啡 · 新品上市](docs/screenshots/viewer.png)

## 快速开始

需要 **Node.js ≥ 22.19.0**。推荐给 Agent 配置 MCP 并安装 Skill。只配置 MCP 也能创作；如果宿主只能运行终端命令，见 [CLI 示例](#cli-示例)。

### 1. 检查本机环境

```bash
npx -y flying-free doctor --json
```

按需要查看结果中的 `inspect`、`render`、`voice` 和 `viewer`，缺少依赖时参考 `missing` 和 `hints`。

| 功能 | 本机依赖 |
| --- | --- |
| 截图自检 | Chrome、Chromium 或 Edge 之一 |
| 导出 MP4 | 上述浏览器之一，以及 `ffmpeg` 和 `ffprobe` |
| 合成旁白 | `ffprobe` 测量时长；默认响度处理和 macOS `say` 转码还需要 `ffmpeg` |

macOS 可用 `brew install ffmpeg`，Debian / Ubuntu 可用 `apt install ffmpeg`，均包含 `ffprobe`。找不到可执行文件时，可设置 `FF_CHROME_PATH`、`FF_FFMPEG_PATH`、`FF_FFPROBE_PATH`。

### 2. 接入 MCP Server

在支持 `mcpServers` 配置的客户端中加入以下内容。其他客户端选择 **stdio**，命令填 `npx`，参数依次为 `-y`、`flying-free`、`mcp`。

```json
{
  "mcpServers": {
    "flying-free": {
      "command": "npx",
      "args": ["-y", "flying-free", "mcp"]
    }
  }
}
```

### 3. 安装 Skill，发起创作

以下两种安装方式任选其一：

```bash
# 按提示选择宿主和安装范围
npx skills add openbenpayai/flying-free --skill flying-free

# 或全局安装到 Codex
npx skills add openbenpayai/flying-free --skill flying-free -a codex -g
```

[flying-free Skill](skills/flying-free/SKILL.md) 同时提供 MCP 与 CLI：**默认用 MCP**，CLI 兜底（没有 MCP，或需要静态检查、时间轴分析、开发期综合诊断等终端命令时用 CLI）。安装后可以直接对 Agent 说：

> $flying-free 给初中生做一个勾股定理交互课件。拖动直角三角形的顶点时，让三个正方形的面积跟着变化。先给我可操作的作品页。

拿到预览后，继续在同一对话里改稿或要求导出：

> 把面积标注放大，再加一段 30 秒的自动演示，直接导出 16:9、1080p 的 MP4。

## 从需求到交付

| 你提出的需求 | Agent 如何处理 |
| --- | --- |
| 只给主题，没定讲解重点 | 先给 2–3 个文字方向，说明各自讲什么、推荐哪一个，等你选择。即使已给时长和画幅，也不替你决定内容重点。 |
| 已指定重点或给出完整脚本 | 直接汇总规格、推荐默认值和预计内容安排或分镜，确认后开工。 |
| “你决定，直接做” | 跳过选方向和方案确认，由 Agent 自主制作并验收。 |
| 修改已有作品 | 只改受影响的部分并复检。核心方向改变时，再确认变化的需求。 |

**选内容方向不等于选视觉模板。** 默认制作一个版本；只有需要比较风格时，才用 `save_drafts` 保存可预览的 HTML 草稿。方案在对话里确认，Viewer 不设审批步骤。详见[创作交互理念](docs/interaction-design.md)。

### 保存方案与续作

新作品确认后，Agent 用 `manage_project` **一次调用完成建项目与保存已确认方案**：`manage_project({ project, canvas, title, ...方案字段, confirmed: true })` 把规格、内容安排、用户要求和推荐默认值写入 `brief.json`。确认时传 `confirmed: true`；授权直接制作时同时传 `confirmedBy: "delegated"`。修改方案内容而没有再次传 `confirmed: true`，原确认状态会清除。

续作时用 `get_project`：省略 `project` 列出历史项目，传入 `project` 读取方案、页面和成片状态、自检记录、场景、素材及版本。上下文压缩或隔一段时间回来可传 `detail: "resume"`，只取 `briefConfirmed` / `durationMs` / `scenes` / `voiceReady` / `audioReady` / `compositionBuilt` / `quality` / `visualReview` / `remaining` 与 `perf` 摘要；`detail: "perf"` 返回各工具耗时、返回文本字符数、图片数与墙钟跨度。服务端记录项目事实，不强制按固定阶段调用工具。

### 选择工程方式

| | 单页作品 | 多场景工程 |
| --- | --- | --- |
| 适合 | 交互课件、海报、短动画 | 多幕视频、带旁白字幕或需要逐幕修改的作品 |
| 编辑源文件 | `page.html` | `composition.json`、`scenes/<id>.html`、`captions/captions.json` |
| 首次制作 | `update_page` 写入 HTML、CSS 和 JavaScript | `manage_scenes` 维护场景和配置，`build_composition` 组装 `page.html`（默认同时自检） |
| 局部改稿 | `read_page` 读取原文，`update_page` 精确替换 | `manage_scenes` 读取和更新指定幕，或用 `manage_captions` 改字幕，再重新组装 |

**多场景工程的 `page.html` 是生成文件，重新组装会覆盖手改内容。** `build_composition` 传 `write: false` 可先校验时间轴；省略 `inspect` 时**默认在组装成功后按 standard 档自检**并返回 summary 与拼图，只组装传 `inspect: false`，也可传 `inspect` 对象自定义（如 `{ timesMs: [6500, 7600] }`）。`durationMode: "extend"` 会按旁白长度延长本幕并顺延后续场景；`"fixed"` 保持片长。缺少旁白、固定时长溢出或字幕越界等冲突会通过 `conflicts` 返回，不覆盖原页面。多幕作品可在 `shared/` 放作品级公共资源（`theme.css`、`motion.js`、`symbols.svg`），组装时自动内联；组装页还会注入 `window.ff` 轻量动画原语（时间 / 插值 / 缓动 / transform / SVG 描线 / 数字格式化等）。

单页作品使用项目内素材，不依赖外网。通过 `window.__ff` 声明播放模式（`timeline`、`pages` 或 `interactive`）、时长和分镜。交互页面要导出视频时，应提供可按毫秒定位的自动演示 `seek(ms)`，让渲染器无需用户操作就能重现画面。详见[页面协议](skills/flying-free/references/html-protocol.md)和[动画实现](skills/flying-free/references/animation.md)。

### 素材、声音与字幕

- **素材**：图片、视频、音频和字体由宿主准备。`manage_assets` 的 `import` / `import_batch` 接受 `sourcePath` 或 `contentBase64`，复制文件并登记到 `assets/manifest.json`。批量导入任一项失败时，清单与现有文件保持不变。`replace` 保留素材 ID，`inspect` 检查缺失文件、哈希不一致和未登记引用。
- **旁白**：用 `synth_voice` 的 `segments` 批量合成，按返回的 `durationMs`、`startMs`、`endMs` 编排画面。单页把文件路径和起点写入 `window.__ff.meta.audio.voice`；多场景工程在对应场景的 `narration` 中引用分句 ID。每句可带 `caption`（上屏字幕，可与朗读文本不同）与 `sceneId`（自动加入该幕旁白引用）。**默认同步按实测时间生成 `captions/captions.json`**；只在只重做旁白、要保留已有手工字幕时传 `generateCaptions: false`。
- **配乐与音效**：可用 `synth_audio` 程序化生成确定性 WAV（`kind: "ambience"` 配乐：low-drone / cinematic-pulse / soft-synth / minimal-beat / ambient-texture / ethereal；`kind: "sfx"` 音效：whoosh / impact / click / beep / rise / transition），生成后自动登记素材库；再通过 `manage_scenes` 的 `configure` 设置 `music` 和 `sounds`，支持增益、淡入淡出、旁白期间降低配乐音量，以及相对场景起点播放音效。
- **字幕**：`synth_voice` 默认随旁白同步生成字幕；`manage_captions` 的 `generate` 可按旁白分句重新生成，`upsert` 改字无需重做配音，还可导入或导出 SRT / VTT。重新组装后字幕进入预览和成片。

### 自检与交付

1. **一次调用完成验收**：`preview_sheet` **省略采样参数时默认按 standard 档自检**；也可以显式传 `preset`——`quick`（整体 6 帧 + 首尾）、`standard`（整体 9 帧 + 首尾 + 转场，默认档）、`refine`（整体 12 帧 + 首尾 + 转场 + 问题处原分辨率局部截图）。`include` 按项覆盖预设默认（只传一项不会清掉其它默认）。预设会按页面实际情况自动降级：没有声明 `window.__ff.scenes` 或只有一幕时跳过转场组，转场边界过多时自动拆成多组，原因写在 `presetNotes` 里。默认 `detail: "summary"` 只返回 `status` / `durationMs` / `frames` / `coverage` / `issues`（汇总四层阻塞问题）/ `audio` / `visualReviewRequired`；`compact` / `full` 可看完整诊断，完整报告同时写到 `.ff/quality-report.json`。正式页面整体检查同时生成 `cover.jpg`，并将四层审计摘要记录到 `.ff/quality.json`；实际看过图后用 `confirm_visual_review` 记录视觉验收（项目改动后自动过期）。
2. **看问题清单，不看天书**：返回的 `issues` 是结构化问题清单（`type` / `severity` / `timeMs` / `selector` / `text`），照着改即可。问题处的原分辨率局部截图作为**独立图片**接在拼图之后返回（`cropIndex` 对应第 `cropIndex+1` 张，同时写到 `preview-crop-<n>.jpg`），不用自己再写截图脚本。`layout` 层已自动检测字幕末行孤字（`caption_orphan`）与疑似空白帧（`possible_blank_frame`，仅提示，黑场可能是刻意设计；它按"是否真的画出内容"判断，纯 CSS 画面不会被误判）。`timesMs` 可定点复看，默认写 `preview-detail.jpg`，不更新整体自检状态。`groups` 可自定义最多 8 组检查。CLI 的 `--json` 只返回路径、字节数与结构化数据，图片二进制不进 JSON。自动审计不能替代看图，局部复看不能替代整体复检。
3. **交付作品页**：初版通过基础检查后，`open_viewer` 返回本地作品链接。可以搜索项目、播放或操作页面、切换规格和下载文件。Viewer 不接收创作指令，修改仍在 Agent 对话里完成。
4. **按需导出**：默认由用户在 Viewer 自助导出。已经明确要求 MP4 时，Agent 继续调用 `render_video`，不再重复询问。`technicalCheck` 核对分辨率、帧率、时长、音轨和采样率，失败时不交付新成片。

| 交付格式 | 适用场景 |
| --- | --- |
| MP4 | 分享自动演示。支持 `16:9`、`9:16`、`1:1`、`4:5`，可选 `720p`、`1080p`、`2k`、`4k`。Viewer 按规格独立保存，如 `标题-9x16-4k.mp4`。 |
| 离线 HTML | 单文件演示，尽量内嵌本地样式、图片、字体和音视频。 |
| 作品 ZIP | 保留交互和素材目录，包含 `page.html` 与 `assets/`。 |
| 源码 ZIP | 继续编辑所需的方案、场景、页面、字幕等。不含 `.ff/`、预览图和视频文件；如需原始视频素材，请另存。 |

### 过期与恢复

自检和成片记录使用项目内容指纹判断是否过期。即使 `page.html` 没变，同路径替换图片或旁白也可能让旧记录过期。改稿后应重新检查，需要成片时按目标规格重新导出。

- **只恢复页面**：通过 MCP 覆盖已通过自检或已导出的页面前，会保留一份 `.ff/backup/page.html`。`manage_versions({ project, action: "restore_page" })` 可恢复最近一次有效页面，不恢复素材和场景源码。
- **恢复整个项目**：重要节点用 `manage_versions` 的 `create` 保存快照。`restore` 恢复前先保存当前状态，失败时回滚。普通版本保留最近 10 个，`pin` 固定的版本不计入上限。快照不含成片和自检拼图，不支持只恢复一幕。

## CLI 示例

CLI 可以独立初始化项目、静态检查、查看时间轴、组装多场景工程、预览、合成旁白、截图检查和导出。方案、素材清单、字幕与版本管理仍优先由 MCP 管理（或直接编辑工程文件）；Viewer 交付由 MCP `open_viewer` 提供。**`lint` / `timeline` / `build --dry-run` 不启动 Chrome，也不写入工程数据；`inspect` / `render` 读取已有的 `page.html`，`build` 才会从 `composition.json` + `scenes/` 重新组装。**

**默认用 MCP，CLI 兜底**：有 MCP 时工程状态、正式记录与交付用 MCP；只有没有 MCP，或需要确定性、可脚本化的静态检查与诊断时才用 CLI；同一操作不重复调用两者。CLI 不写入 `.ff/quality.json`、视觉验收或导出记录。

### 从空目录到 MP4

```bash
npx -y flying-free init ./demo --canvas 16:9 --title "移动的圆" --json
```

`init` 只初始化项目并写入 `.project.json`。将下面的最小示例放到 `demo/page.html`：

```html
<!doctype html>
<html lang="zh-CN" data-duration-ms="3000">
  <meta charset="utf-8">
  <title>移动的圆</title>
  <style>
    body { margin: 0; background: #102238; }
    .dot {
      position: absolute; top: 45vh; left: 10vw;
      width: 10vmin; aspect-ratio: 1; border-radius: 50%;
      background: #ffcc66; animation: slide 3s ease-in-out both;
    }
    @keyframes slide { to { transform: translateX(70vw); } }
  </style>
  <div class="dot"></div>
</html>
```

```bash
# 静态检查（不启动 Chrome、不写工程）
npx -y flying-free lint ./demo --json

# 生成 demo/preview.jpg，查看拼图和 JSON 中的 quality、audit
npx -y flying-free inspect ./demo --frames 6 --json
# 精简摘要：状态、问题定位、覆盖情况与截图路径
npx -y flying-free inspect ./demo --frames 6 --detail summary --json
# 一次完成静态 + 浏览器运行时的综合检查（默认 standard）
npx -y flying-free check ./demo --json

# 导出 demo/result.mp4，检查 JSON 中的 technicalCheck
npx -y flying-free render ./demo --canvas 16:9 --resolution 1080p --fps 30 --output result.mp4 --json

# 可选：启动静态预览，默认 127.0.0.1:4173，按 Ctrl+C 停止
npx -y flying-free preview ./demo
```

导出优先使用 `window.__ff.meta.durationMs`，其次是 `data-duration-ms`，再尝试从有限动画推算；无法推算时默认 5 秒。短于 1 秒按 1 秒处理，超过 300 秒报错，不截断。指定 `--canvas` 或 `--resolution` 且省略 `--output` 时，默认文件名带规格后缀。

### 其他常用命令

| 命令 | 用途 |
| --- | --- |
| `npx -y flying-free skills --json` | 列出创作能力文档 |
| `npx -y flying-free skill html-protocol` | 阅读页面协议全文 |
| `npx -y flying-free lint ./demo --json` | 静态检查工程配置、场景源码、素材完整性、音频引用与时间轴冲突；不启动 Chrome |
| `npx -y flying-free timeline ./demo --json` | 只读输出多场景时长、起止、音轨、字幕与冲突 |
| `npx -y flying-free build ./demo --dry-run --json` | 校验多场景工程时间轴，不写入任何工程数据 |
| `npx -y flying-free build ./demo --json` | 组装 `page.html`；复用写入锁与版本保护，冲突时保留原页面 |
| `npx -y flying-free check ./demo --preset standard --json` | 一次完成静态 + 运行时综合检查，默认摘要，`--detail full` 展开 |
| `npx -y flying-free inspect ./demo --preset standard --json` | 一次检查整体、首尾与转场（推荐）；`quick` / `refine` 可换档；`--detail summary` 精简 |
| `npx -y flying-free inspect ./demo --entry drafts/A.html --json` | 检查已有草稿，不覆盖正式封面 |
| `npx -y flying-free inspect ./demo --times-ms 1400,1500,1600 --json` | 定点复看 1–24 个毫秒时刻，与 `--frames` 互斥 |
| `npx -y flying-free inspect ./demo --sampling scenes --json` | 每幕取代表画面；改成 `transitions` 取转场前后。两者都要求 `window.__ff.scenes`，不能与 `--frames` 或 `--times-ms` 混用。 |
| `npx -y flying-free voice ./demo --id intro --text "观察圆的位置变化。" --json` | 合成一句旁白，不会自动修改页面 |
| `npx -y flying-free viewer status --json` | 查看共享 Viewer 后台服务状态（PID / 端口 / 版本 / 项目数 / 导出数） |
| `npx -y flying-free viewer stop --json` | 停止共享 Viewer 后台服务；有导出进行中时拒绝，保留项目注册表、历史端口和访问 key |

用 `npx -y flying-free <子命令> --help` 查看参数。CLI 的 `inspect` 和 `render` 支持 `--json` 返回检查结果，但不会像 MCP 工具那样写入 `.ff/quality.json` 和 `.ff/export.json`。`mcp` 使用 stdio 传输 JSON-RPC 消息，不是普通的 `--json` 命令。新增的 `lint` / `timeline` / `build` / `check` 默认返回摘要（支持 `--detail summary|full`），有阻塞问题时退出码非零，普通警告不阻塞；`--json` 保证 stdout 只输出一份 JSON。

## 配置与数据

### 项目目录

- **MCP**：`project` 可传绝对路径或相对作品根目录的项目名。根目录依次取 `FLYING_FREE_HOME`、`~/.flying-free/settings.json` 中的 `workCwd`、默认 `~/flying-free/`。旧配置里的 `workCwd` 若等于用户主目录，视为未设置。
- **CLI**：相对路径从终端当前目录解析，不跟随 `FLYING_FREE_HOME`。`init` 必须指定目录，`lint`、`timeline`、`build`、`check`、`inspect`、`render`、`voice`、`preview` 省略目录时使用当前目录。入口文件和输出文件使用项目内相对路径。
- **Viewer**：独立的本地共享后台服务（Viewer Daemon），默认优先监听 `127.0.0.1:31415`，被占用时自动回退到历史备用端口或系统分配端口。首次 `open_viewer` 按需启动，之后所有 Agent 进程与所有项目共用一个服务、一个作品库；关闭 Agent 后 Viewer 仍可访问。页面访问 key 与最近端口保存在 `~/.flying-free/viewer.json`；服务身份、PID、管理凭证、项目注册表与轮转日志保存在 `~/.flying-free/viewer-runtime/`（`runtime.json`、`runtime.lock`、`projects.json`、`viewer.log`，敏感文件权限 0600）。默认作品根目录下的项目自动发现；其他位置的项目仅在 `open_viewer` 后登记，保留原始位置不复制不迁移；同名项目用 `目录名-短路径摘要` 区分，侧栏仍显示真实标题并提示来源目录。用 `npx -y flying-free viewer status [--json]` 查看、`viewer stop [--json]` 停止（有 Viewer 导出进行中时拒绝）。作品链接用于本机预览，跨设备分享请下载交付文件。

项目目录名即项目 ID：以英文字母或数字开头，只含英文字母、数字、`.`、`_`、`-`，最长 64 个字符。标题可以用中文。若要在 CLI 中操作 MCP 默认目录下的作品，可运行 `npx -y flying-free inspect ~/flying-free/demo --json`。

### 旁白引擎

`voice` 和 `synth_voice` 默认使用 Edge TTS，音色 `zh-CN-YunxiNeural`，语速 `0.95`，句间停顿 `120ms`。需要切换服务时指定 `--engine` 或 MCP 的 `engine`；密钥只从运行进程的环境变量读取。

| 引擎 | 配置 |
| --- | --- |
| `edge` | 需要联网，无需 API 密钥 |
| `minimax` | `MINIMAX_API_KEY`；可选 `MINIMAX_GROUP_ID`、`MINIMAX_TTS_MODEL` |
| `doubao` | `DOUBAO_TTS_APP_ID`、`DOUBAO_TTS_ACCESS_TOKEN`，兼容 `VOLC_TTS_APP_ID`、`VOLC_TTS_ACCESS_TOKEN`；可选 `DOUBAO_TTS_CLUSTER` |
| `say` | macOS 本地语音。云端合成失败时默认尝试回退到 `say`，可用 `--no-fallback` 关闭。仅使用本地语音时直接指定 `--engine say`。 |

可通过 `FLYING_FREE_TTS_ENGINE`、`FLYING_FREE_TTS_VOICE`、`FLYING_FREE_TTS_RATE`、`FLYING_FREE_TTS_PITCH`、`FLYING_FREE_TTS_VOLUME`、`FLYING_FREE_TTS_EMOTION` 和 `FLYING_FREE_TTS_GAP_MS` 设置默认值。

音频默认写入 `assets/voice-<id>.mp3`，自动登记到素材清单。`assets/narration.json` 保存分句文案、实际使用的音色和参数、实测时长与起止时间，不含 API 密钥。改一句时复用同一 ID；文案和参数未变时可复用音频，`--force` 强制重做。

## MCP 接口速查

共 18 个工具：

| 用途 | 工具 |
| --- | --- |
| 环境与创作指南 | `check_environment`、`read_skill`（省略 `name` 列出全部） |
| 项目与方案 | `manage_project`（建项目 + 保存方案）、`get_project`（传 `project` 看状态，省略则列项目）、`save_drafts` |
| 页面与恢复 | `read_page`、`update_page`（`content` 整页写入 / `old_text`+`new_text` 精确替换）、`manage_versions`（含 `restore_page`） |
| 场景与素材 | `manage_scenes`、`manage_assets`、`synth_voice`、`synth_audio`、`manage_captions`、`build_composition`（默认组装并自检） |
| 检查与交付 | `preview_sheet`（默认 standard）、`confirm_visual_review`、`open_viewer`、`render_video` |

**默认路径**：工具默认 MCP，CLI 兜底；能力文档优先读已安装的 Skill 文件，未安装时用 `read_skill` / Resource；简单作品单页，分幕作品多场景；组装时默认自检；旁白默认同步生成字幕；自检默认 standard 档，修复后按需复检。

`preview_sheet` 默认返回 `summary`，其他工具默认返回精简结果，需要完整诊断或时间轴时传 `detail: "full"`；修改单个场景（`manage_scenes`）或单条字幕（`manage_captions`）可传 `detail: "summary"`，只返回变更摘要、总时长 / 数量与冲突。`read_skill` 默认返回摘要、关键点和 Resource URI；读取全文可传 `detail: "full"` 或访问 `flying-free://skills/<id>`。旧调用不传 `detail` 时保持原有默认返回契约。

- **Resources**：[入口指南](skills/flying-free/SKILL.md) 对应 `overview`，[参考文档](skills/flying-free/references/) 的文件名对应其余 ID：`creation`、`direction`、`visual-design`、`motion-design`、`html-protocol`、`animation`、`interaction`、`content-accuracy`、`quality-check`。
- **Prompts**：`create-teaching-animation`、`create-product-launch-film`、`create-data-story`、`create-interactive-quiz`。

## 本地开发

```bash
npm ci
npm run typecheck
npm test                          # Node 测试 + Viewer 前端测试（jsdom）
npm run build                     # 构建 Viewer 到 web/dist/
npm run build:server              # 编译 CLI 和 MCP 服务端到 dist/
node bin/flying-free.mjs --help
npm pack --dry-run                # 检查 npm 发布内容
```

`bin/flying-free.mjs` 优先运行 `dist/` 中的编译产物，缺失时才回退到 TypeScript 源码。开发时可用 `node --experimental-strip-types src/cli/index.ts doctor --json` 或 `npm run mcp` 直接运行源码。Viewer 依赖 `web/dist/`，修改前端后需重新执行 `npm run build`。`prepack` 会依次构建前端和服务端，`skills/` 随 npm 包发布。

### 渲染性能基准与调试开关

渲染默认复用同进程内的 Chrome 进程（每次任务仍是独立 BrowserContext）；长视频导出在满足条件时自动双页面并行、按帧号有序写入单个 FFmpeg，画面一致性抽检不通过会自动回退串行重渲染一次。成片仍保持原分辨率和帧率、JPEG 质量 95、`libx264 medium / CRF 18` 与音频混合参数，不引入低画质预览档。

```bash
npm run bench:render                        # 连续自检 + 六个固定离线导出场景
npm run bench:render -- --suite inspect     # 仅连续自检 standard × 5
npm run bench:render -- --suite export      # 仅导出场景
npm run bench:render -- --compare .ff-bench/reports/baseline.json
```

基准产物只写入被忽略的 `.ff-bench/`（固定测试作品、JSON 报告），不会修改用户作品。每组记录冷启动、预热一次、测量三次的中位数，并附带 Node / Chrome 资源消耗与分阶段诊断（`timings.diagnostics`，可选字段，旧消费者不受影响）。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `FF_RENDER_WORKERS` | `auto` | `auto` / `1` / `2`，控制导出并行页面数；强制双页仍执行一致性校验与回退保护 |
| `FF_BROWSER_REUSE` | `1` | 设为 `0` 退回一次性 Chrome 实例，用于对照或排障 |
| `FF_BROWSER_IDLE_MS` | `60000` | 最后一个页面释放后回收 Chrome 的空闲等待毫秒数 |
| `FF_CHROME_GPU` | `auto` | `auto` / `0` / `1`，用于 GPU 加速 A/B 对照 |
| `FF_SHOT_OPTIMIZE` | 关 | 设为 `1` 启用截图编码 `optimizeForSpeed`（实验开关，默认不开） |
| `FF_SHOT_TIMEOUT_MS` | `3000` | 单帧截图等待合成器的超时毫秒数 |

MCP / CLI / Viewer 退出时会关闭复用的 Chrome 子进程与临时配置目录；MCP 输入结束会等待在途请求完成后再清理。
