# flying-free

**面向 AI Agent 的可视化创作与交付引擎。** 让任何支持 MCP 的 AI Agent（Codex、Claude Code、Cursor、WorkBuddy 等）通过自然语言完成需求澄清、方案确认、方向选稿、交互页面生成、视觉质量检查和视频交付；也让知识、数据和想法变成可交互、可演示、可传播的可视化作品，需要时导出成视频，全程在本地完成。

宿主 Agent 负责思考和与用户交流，flying-free 负责执行与记录（创作能力文档、项目与产物持久化、多场景组合、素材库、字幕与整项目版本、旁白合成、多帧截图自检、视频导出与作品展示 / 自助交付）——**MCP Server 不运行另一个大模型，不保存模型密钥**。旁白默认使用免费的 Edge TTS；需要 MiniMax / 豆包时，密钥只从环境变量读取。产品只包含四块：**MCP + Skill + CLI + Viewer**。

![作品空间 Viewer](docs/screenshots/viewer.png)

> 截图为演示项目「晨雾咖啡 · 新品上市」。

## 快速开始

需要 **Node.js ≥ 22.19**。

### 1. 配置 MCP Server（推荐）

`npx -y flying-free mcp` 以 stdio 方式启动 MCP Server，在 MCP 客户端配置里加入：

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

### 2. 安装 Skill（推荐与 MCP 一起）

```bash
npx skills add openbenpayai/flying-free --skill flying-free
# 指定全局安装到 Codex
npx skills add openbenpayai/flying-free --skill flying-free -a codex -g
```

对外 Skill 位于 [`skills/flying-free/`](skills/flying-free/SKILL.md)，会根据当前环境自适应：有 flying-free MCP 工具时优先用 MCP，没有 MCP 但宿主有终端能力时用 CLI；同一操作不会重复调用两边。安装后直接向 Agent 提需求即可，例如 `$flying-free 帮我制作一个讲解勾股定理的交互式动画，支持拖动三角形顶点，并导出成一分钟的视频`。

### 3. 可选：通过 CLI 使用

```bash
npx flying-free doctor --json     # 检查 Node / Chrome / ffmpeg 等依赖
npx flying-free skills --json     # 列出内置创作能力文档
```

导出成片需要本机装有 `ffmpeg`（含 `ffprobe`）和 Chrome / Chromium / Edge 之一：

```bash
brew install ffmpeg
```

也可用环境变量指定路径：`FF_FFMPEG_PATH`、`FF_FFPROBE_PATH`、`FF_CHROME_PATH`。

### 4. 可选：生成旁白

`voice` / `synth_voice` 默认使用 Edge TTS，逐句生成到 `assets/voice-<id>.mp3`，再用 `ffprobe` 测量真实时长并写入 `assets/narration.json`：

```bash
npx flying-free voice ./f35 \
  --id intro \
  --text "同样是 F-35，为什么要造三个版本？" \
  --rate 0.95 --json
```

只改某一句时用相同 `--id` 再调用一次；文案和参数未变会复用已有文件，`--force` 才强制重做。MCP 的 `synth_voice` 可一次传 `segments` 批量合成，自动把新生成或复用的音频登记到 `assets/manifest.json`，并直接返回每句的 `durationMs`、`startMs` 与 `endMs`，供页面时间轴使用。默认音色为 `zh-CN-YunxiNeural`，语速 `0.95`，单句响度目标 `-18 LUFS`，句间停顿 `120ms`；导出混音时仍统一做最终响度标准化。

可选高品质引擎使用环境变量：

- MiniMax：`MINIMAX_API_KEY`，可选 `MINIMAX_GROUP_ID`、`MINIMAX_TTS_MODEL`。
- 火山引擎豆包：`DOUBAO_TTS_APP_ID`、`DOUBAO_TTS_ACCESS_TOKEN`，兼容 `VOLC_TTS_APP_ID` / `VOLC_TTS_ACCESS_TOKEN`；可选 `DOUBAO_TTS_CLUSTER`。
- macOS 系统 `say`：Edge 失败时默认兜底（`--no-fallback` 可关闭），也可用 `--engine say` 主动选择。

默认配音配置可用 `FLYING_FREE_TTS_ENGINE`、`FLYING_FREE_TTS_VOICE`、`FLYING_FREE_TTS_RATE`、`FLYING_FREE_TTS_PITCH`、`FLYING_FREE_TTS_VOLUME`、`FLYING_FREE_TTS_EMOTION` 调整；这些值或 API 密钥都不写入项目与 `settings.json`。

## 它是怎么工作的

由宿主 Agent 负责理解需求、构思创意与分镜、与用户确认完整创作方案、做创作决策、编写页面与自主验收；flying-free 的 MCP / CLI 提供执行与记录能力。流程是：先理解需求与整理已有信息 → **判断内容方向是否明确（主题明确 ≠ 内容方向明确：讲解重点未定时必须先给 2–3 个文字方向让用户选）** → 识别缺失信息（能推断的推荐默认值，真正影响方向的才询问）→ 创意构思与分镜 → 汇总完整方案（规格 + 预计内容安排）→ 用户最终确认 → 用 `save_brief` 保存已确认方案（`confirmed: true`）→ 按需读取能力文档 → 创作 → 检查 / 修改 / 复检 → 对照已确认方案验收 → `open_viewer` 交付作品页。详见 [创作交互理念](docs/interaction-design.md)。

**没有“先选模板再创作”的流程。** flying-free 不规定科普视频必须四段式、产品片必须六幕、海报必须左文右图；叙事结构、镜头语言、视觉风格、版式与动画实现由 Agent 根据主题自主设计。Skill 提供的是专业方法论（导演、视觉、动态、交互、内容准确性、质量验收）与技术硬约束（页面协议、动画确定性、渲染导出），不是画面配方。

MCP 采用**对话式创作 + 已确认方案驱动**的设计，**不引入强制性的工作流状态机、阶段审批页面或确认弹窗**：`save_brief` 只记录已确认的创作方案作为制作与验收依据，不做拦闸；`get_project_state` 可随时恢复项目上下文与已确认需求。内容方向（讲什么、从哪个角度讲）在讲解重点未定时由 Agent 在对话里给 2–3 个文字方向让用户选，这是必做步骤；视觉设计草稿（同一内容的不同画面风格）才默认一个版本，只在用户对风格没把握、明确要求多方案或不满意当前风格时才用 `save_drafts` 产出多个方向。生成后 Agent 按档位自主检查：默认标准档集中修复 P0 / P1，用户说「快一点」用快速档，明确要求精修才扩展细节预算；初版可用就先提供预览，通常只导出一次，不因配色、阴影等细节无限重导。

`preview_sheet` 支持 `sampling: uniform | scenes | transitions` 的整体采样（最多 24 帧）和互斥的 `timesMs` 定点复看；同轮需要整体与局部时用 `groups`（最多 8 组）一次打开作品页，各组独立返回拼图，默认输出路径自动避冲突。每次整体检查会运行 **engineering / layout / timeline / render** 四层自动审计并写入 `.ff/quality.json`，但报告始终 `visualReviewRequired: true`——自动审计和拼图通过都不能替代实际看图。`timesMs` 默认写 `preview-detail.jpg`，不覆盖整体拼图、封面或质量状态。MCP 工具默认返回 compact 验收字段，完整诊断才传 `detail: "full"`；交付默认在作品页面自助完成，已确认要 MP4 时按实测规格与 `technicalCheck` 交付。

## 场景工程、素材、版本、声音与字幕

简单作品仍可直接写一份单文件 `page.html`；多幕长片或需要逐幕精修时，可以开启结构化工程：

- **场景管理**：`composition.json` + `scenes/<id>.html`。`manage_scenes` 支持 `list / read / upsert / update / write_source / reorder / remove / configure`，改第 5 幕只写第 5 幕源码，其他场景不受影响；`build_composition` 把场景、旁白、配乐、音效与字幕按统一时间轴组装成可预览、可导出的 `page.html`。`durationMode: "extend"` 在旁白变长时自动延长本幕并顺延后续场景；`"fixed"` 固定片长，遇到旁白溢出、字幕越界或总时长不匹配时显式返回冲突，不压缩不截断。作品时长上限 5 分钟（1–300 秒）。
- **素材管理**：`assets/manifest.json` 登记每个图片 / 视频 / 音频 / 字体的稳定 id、项目内路径、SHA-256、字节数与尺寸 / 时长。`manage_assets` 支持 `import / import_batch / replace / remove / inspect / list`；`import_batch` 单次项目写保护并原子入库，任一项失败时清单与现有文件保持不变；`replace` 保留 id 与全部引用，`inspect` 报告缺失文件、哈希不一致与未登记引用。宿主 Agent 生成的图片、视频、音频先落盘，再用 `manage_assets.import` 或 `import_batch`（`sourcePath` 或 `contentBase64`）复制进项目——**flying-free 不内置图像 / 视频生成模型，也不保存模型参数或密钥**。
- **声音与字幕**：旁白用 `synth_voice` 的 `segments` 批量合成并取得实测时间轴，生成或复用的音频自动登记素材；配乐 `music`（增益、旁白闪避、淡入淡出）与音效 `sounds`（场景作用域、起点、时长）在 `composition` 中声明并混入导出。`manage_captions` 维护 `captions/captions.json`：手工 `upsert` 改字不重跑 TTS，`generate` 从旁白按句切分（不伪造逐字时间戳），支持 `import / export` SRT 与 VTT；字幕由 `build_composition` 进入画面 overlay 与导出时间轴。
- **整项目版本**：`manage_versions` 支持 `create / list / read / restore / pin / unpin / prune`。快照覆盖源码、`composition`、场景、页面、素材、旁白、字幕与方案，内容按 SHA-256 去重存入 `.ff/objects/`，索引在 `.ff/versions/index.json`；不含 MP4、封面、拼图与缓存。恢复以整项目为单位，恢复前自动留存当前状态、失败回滚；结构化修改前也会自动留档。普通版本保留最近 10 个，pin 的版本不会被计入这个上限。
- **交付**：Viewer 只承载只读预览与自助交付——可按比例 / 分辨率预览、导出 / 下载 MP4、下载**离线 HTML**（本地资源尽量内嵌为 data URI）、**作品 ZIP**（`page.html` + `assets/`）与**源码 ZIP**（`composition` / `scenes` / 素材 / 字幕等，不含 `.ff` 与成片）。Viewer 不接收创作指令，修改回到 Agent 对话完成。

## MCP 协议能力

| 类型 | 内容 |
| --- | --- |
| 项目与产物 Tools | `get_project_state`（客观状态：已确认方案 `brief` / `artifacts` / `quality`（含四层 `audit`）/ `composition` / `timeline` / `assets` / `versions` / `fingerprint` / `previewUrl`）、`list_projects`、`save_brief`（保存已确认创作方案与需求来源）、`save_drafts`（可选，1–8 个方向）、`open_viewer` |
| 页面与声音 Tools | `list_skills`、`check_environment`、`read_skill`、`create_project`、`read_page`、`write_page`、`edit_page`、`restore_page`、`synth_voice`、`preview_sheet`、`render_video`；MCP 工具默认返回 compact，完整诊断传 `detail: "full"`；`read_skill` 默认返回摘要、关键点与 Resource URI；`synth_voice` 默认用 Edge TTS 批量合成旁白、返回实测时间轴并自动登记音频素材；`preview_sheet` 直接在结果里返回拼图图片，支持 `sampling: uniform / scenes / transitions`（最多 24 帧）、互斥的 `timesMs` 与一次覆盖最多 8 组的 `groups`，整体检查返回四层 `quality` / `audit` / `coverage` / `layoutIssues` / `audioTracks` 并记入项目 `quality`（页面改动后过期）；`render_video` 校验项目已有 `page.html` 与 Chrome / ffmpeg 环境，可按 `canvas` / `resolution` 导出指定规格，并返回分辨率 / 帧率 / 时长 / 音轨 / 采样率的 `technicalCheck`，fail 时拒绝交付并清理临时文件 |
| 多场景与工程 Tools | `manage_scenes`（维护 `composition.json` + `scenes/*.html`，逐幕增删改排序与配置）、`manage_assets`（素材批量导入 / 替换 / 删除 / 完整性检查）、`manage_versions`（整项目快照 / 恢复 / pin / prune）、`manage_captions`（字幕增删改、按旁白生成、SRT/VTT 导入导出）、`build_composition`（组装统一时间轴为 `page.html`） |
| Resources | `flying-free://skills/<id>`（overview / creation / direction / visual-design / motion-design / html-protocol / animation / interaction / content-accuracy / quality-check） |
| Prompts | `create-teaching-animation`、`create-product-launch-film`、`create-data-story`、`create-interactive-quiz` |

流程（按用户意图组合）：理解需求 / 判断内容方向（讲解重点未定时必须先给 2–3 个文字方向等用户选）→ 汇总完整方案等用户确认 → `create_project` → `save_brief` 保存已确认方案（`confirmed: true`）→ 有旁白时先用 `synth_voice` 的 `segments` 按最终文案批量合成并取得实测时间轴 → 简单作品用 `write_page` 写 `page.html`（按多画幅响应式规范编写；改稿 `read_page` + `edit_page`，覆盖已通过自检或已导出的页面时会自动保留一份上次有效作品备份，改坏了可用 `restore_page` 恢复）；多幕作品用 `manage_scenes` 维护 `scenes/` 与 `composition.json`，宿主生成或获取的多项素材用 `manage_assets.import_batch` 原子入库，字幕用 `manage_captions`（可从旁白 `generate`），配乐 / 音效写进 `composition`，再用 `build_composition` 组装 `page.html`；重要节点用 `manage_versions.create` 手动留存 → `preview_sheet` 用 `groups` 一次覆盖整体与必要的局部拼图，核对四层自动审计、集中修正并复检（正式页面自检同时写出作品封面 `cover.jpg`）→ 对照已确认方案验收 → `open_viewer` 把作品页面链接交给用户：预览页里可直接切换比例 / 分辨率、导出 MP4（导出中显示百分比，已导出规格可直接下载），或下载离线 HTML / 作品 ZIP / 源码 ZIP，也可以在对话里继续修改；用户明确要求直接导出时 Agent 才调用 `render_video`，并按 `technicalCheck` 与实测规格汇报。需要比较视觉方向时才 `save_drafts` 保存 2 个左右差异明显的真实 HTML 草稿，在作品页对比。任何时刻都能用 `get_project_state` 恢复客观状态与已确认需求（`brief`、`artifacts`、`quality`、`composition`、`timeline`、`assets`、`versions`、`previewUrl`）——导出会按规格记录对应的页面内容，页面再改后旧成片标为过期并重新显示导出按钮。

`open_viewer` 启动本地作品页面服务（127.0.0.1，默认端口 `31415`；同机多个 MCP 进程共用同一个服务与地址，端口和访问 key 记在 `~/.flying-free/viewer.json`），页面是 React 版「作品空间」：顶部导航（作品目录轻量入口 / 设置——外观主题在设置里切换，不放主题快捷按钮）+ 左侧最近项目（搜索、封面缩略图、类型与时长）+ 中央作品预览。作品是视觉中心：标题下方是时长与「比例 × 分辨率」下拉（切换后按目标规格的真实视口实时预览），主操作「导出 MP4」/「下载 MP4」，「下载 HTML」为次级操作；「文件」抽屉另提供离线 HTML、作品 ZIP、源码 ZIP 下载，并列出项目里的全部文件（交付文件、页面源文件、设计方案、封面与自检拼图等其他文件及参考资料；不展示历史版本，点开头的内部目录与文件不列出）；简介 / 刷新 / 全屏浮在预览区右上角；已导出成片按规格独立保存（如 `标题-16x9-1080p.mp4`、`标题-9x16-4k.mp4`），互不覆盖。Viewer 只读预览与交付，不承载编辑；设置只保留外观、作品存储与关于；不展示工作流阶段、不承载方案确认 / 创作审批、不接收创作指令、没有新建项目入口，也没有模型 / 密钥配置。

Resources 直接读取仓库里的 Markdown（`skills/flying-free/`），新增能力文档自动对所有入口生效；不支持 Resources / Prompts 的客户端也能通过 `list_skills` + `read_skill` 先读摘要，需要完整原文时传 `detail: "full"`。创作知识只维护一份、渲染能力只实现一份，对外 Skill / MCP / CLI 共用同一套核心能力。只安装 MCP 也能完成完整创作流程（Server Instructions 与工具描述已包含能力说明）。

## 创作能力文档

对外只有一个 `flying-free` Skill，内部按专业能力组织参考文档，由 Agent 按任务需要加载，不要求逐份套用：

| 文档 | 解决什么问题 |
| --- | --- |
| `direction` | 传播目标、核心创意、叙事结构、分镜与镜头语言，避免「会动的 PPT」 |
| `visual-design` | 艺术方向、版式层级、色彩、字体、图形素材、多画幅、常见失败模式 |
| `motion-design` | 为什么动、怎么动：镜头、空间、转场、缓动、图形形变、节奏 |
| `html-protocol` | flying-free 私有页面协议：画幅、`window.__ff`、时长、自包含、播放协议，以及多场景 `composition.json`、素材、字幕目录约定 |
| `animation` | 确定性逐帧渲染、`seek(t)` 时间轴、素材加载、动画技术实现 |
| `interaction` | 交互状态模型、导出时自动演示、手动与自动的冲突、任意时刻跳转 |
| `content-accuracy` | 教学、科研、商业、数据可视化、高风险内容、引用与素材准确性 |
| `quality-check` | 自主验收：需求、创意、内容、叙事、视觉、动态、节奏、技术、成片一致性 |
| `creation` | 完整创作方法：需求管理、方案确认、工具细节、多方向与导出策略 |

## CLI 子命令

CLI 子命令都支持 `--json`，失败时输出 `{ "success": false, "error": "..." }` 并以非 0 退出：

| 命令 | 作用 |
| --- | --- |
| `npx flying-free doctor --json` | 检查 Node / Chrome / ffmpeg 等依赖 |
| `npx flying-free skills --json` | 列出内置创作能力文档 |
| `npx flying-free skill direction` | 输出某份能力文档的完整 Markdown |
| `npx flying-free init pythagorean --canvas 16:9 --json` | 初始化项目（写入 `.project.json`） |
| `npx flying-free inspect ./pythagorean --frames 9 --json` | 整体截图拼图（`--frames` 1–24）+ 四层质量审计（engineering / layout / timeline / render）+ 页面报错 / 外网请求 / 布局 / 音频 / 字幕检查 |
| `npx flying-free inspect ./why-seasons --sampling scenes --json` | 每幕取代表画面整体检查；`--sampling transitions` 取每个转场边界前后（两者最多 24 帧） |
| `npx flying-free inspect ./why-seasons --times-ms 4100,4200 --json` | 指定时刻定点复看转场（1–24 个时刻，默认 `preview-detail.jpg`，不刷新整体 quality） |
| `npx flying-free voice ./f35 --id intro --text "…" --json` | 合成 / 重做一句旁白，默认 Edge TTS，输出 MP3、实测时长与旁白清单 |
| `npx flying-free render ./pythagorean --output result.mp4 --json` | 导出 MP4 |
| `npx flying-free preview ./pythagorean` | 启动本地交互预览（静态服务，默认 `127.0.0.1:4173`） |
| `npx flying-free mcp` | 以 MCP Server（stdio）方式运行，供外部 Agent 调用 |

`[目录]` 省略时是当前目录；`init` 的目录必填。`--output`（inspect / render）必须是项目内相对路径：inspect 整体检查默认写 `preview.jpg`，定点检查默认写 `preview-detail.jpg`，render 默认按项目标题命名。`--frames` 与 `--times-ms` 互斥；`--sampling scenes` / `transitions` 由页面声明的 `window.__ff.scenes` 决定时刻与帧数，不能与 `--frames` 或 `--times-ms` 混用。作品时长为 1–300 秒（5 分钟），超过上限会明确报错、不截断。多场景 / 素材 / 版本 / 字幕管理目前通过 MCP 工具完成，CLI 侧仍可直接编辑工程文件并用 `inspect` / `render` 验证与导出。

## 配置与数据

全部保存在本机：

- `~/flying-free/`：默认作品目录，每个项目一个独立子目录。作品目录解析优先级：明确指定的项目目录（MCP 绝对路径 / 命令行传入目录）→ 环境变量 `FLYING_FREE_HOME` → `~/.flying-free/settings.json` 里保存的 `workCwd` → 默认 `~/flying-free/`。
- `~/.flying-free/settings.json`：只兼容读取 `workCwd`（旧配置里若为当前用户主目录，视为未设置并回到默认作品目录）；flying-free 不保存模型端点或密钥。
- `~/.flying-free/viewer.json`：Viewer 的端口与访问 key（0600）；Viewer 默认 `127.0.0.1:31415`，多个 MCP 进程共用同一个展示服务。
- `<作品目录>/<projectId>/`：项目产物，包括 `page.html`、`assets/`（含 `assets/manifest.json` 素材清单与 `assets/narration.json` 旁白清单）、`drafts/`、`brief.json`、`drafts.json`、`research.json`；多场景工程还包含 `composition.json`、`scenes/<id>.html` 与 `captions/captions.json`；`.project.json` 是项目元信息，`.ff/quality.json` 自检记录（含四层 `audit` 摘要）、`.ff/export.json` 导出记录、`.ff/backup/page.html` 上次有效作品备份、`.ff/versions/index.json` + `.ff/objects/` 整项目版本。`assets/narration.json` 保存旁白分句、音色、参数、实测时长与起止时间，不保存 API 密钥。

## 开发

```bash
npm install
npm run typecheck
npm test                          # Node 测试 + Viewer 前端测试（jsdom），均不联网
npm run build                     # 构建 Viewer 前端到 web/dist
npm run build:server              # 编译服务端 TypeScript 到 dist/（npm publish 前的 prepack 会同时执行两者）
node bin/flying-free.mjs --help   # 直接用源码运行 CLI / mcp
npm pack --dry-run                # 检查 npm 发布内容
```

服务端直接以 TypeScript 源码运行（Node 类型剥离）；安装后的发布包使用 `dist/`。`npm run build` 只构建 Viewer 前端，`npm run build:server` 只编译服务端；Skill Markdown 随 `skills/` 目录一起发布。

架构与设计文档：[创作交互理念](docs/interaction-design.md)。

## 现状与限制

- 导出成片依赖本机 `ffmpeg` 与 Chrome / Chromium / Edge；截图自检只需要 Chrome / Chromium / Edge 之一。作品时长上限 5 分钟（1–300 秒），超过上限会报错而不是截断。
- 支持语音合成：`synth_voice` / CLI `voice`（默认 Edge TTS，可选 MiniMax / 豆包 / macOS `say`），生成音频与 `assets/narration.json`；也可以由宿主 Agent 准备音频文件放进 `assets/`。
- 不内置图像 / 视频等素材生成模型：宿主 Agent 用自身能力生成或获取素材后，通过 `manage_assets.import` 入库；flying-free 只负责项目内保管、引用、完整性检查与渲染导出。
- 版本以整项目为单位恢复，不支持只回退单个场景；快照不含 MP4 与 `.ff` 内部缓存。Viewer 只读预览与交付，不承载编辑、版本对比或创作指令。
- 暂无登录与多语言；Viewer 前端只有 jsdom 行为测试，暂无视觉回归测试。
