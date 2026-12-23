---
name: flying-free
description: >-
  Create interactive HTML visualizations, educational animations, data stories,
  presentations, posters and videos with HTML/CSS/JavaScript, then self-check
  with multi-frame screenshots and export to MP4. 当用户要求制作交互式可视化、
  教学动画、动态演示、数据故事、演示汇报、落地页、海报、互动练习或可导出视频的
  页面，或要修改已有 flying-free 项目并重新导出 MP4 时使用。由 Agent 自主设计
  叙事、视觉与动画，不使用固定场景模板。
---

# Flying Free

把一句话需求变成可交互的 HTML 页面，需要时导出 MP4。

**分工**：你（宿主 Agent）负责创作判断——理解需求、构思分镜、确认方案、编写 `page.html`、看图修正与验收。flying-free 负责确定性工作——项目脚手架、方案与版本持久化、多场景组装、素材库、字幕与时间轴、截图自检与审计、视频导出、作品页交付。不需要给 flying-free 配模型或密钥。

**没有模板。** 叙事结构、镜头语言、视觉风格、版式与动画实现都由你决定。Skill 给的是方法论（怎么想、怎么判断好坏）与技术硬约束（怎么可靠渲染与导出），不是画面配方。

一次创作，多种交付：同一份 `page.html` 既是交互课件 / 独立网页 / 动态报告，也是可导出 MP4 的源文件；作品页里可切比例（16:9 / 9:16 / 1:1 / 4:5）与分辨率（720P–4K）按规格独立导出。

## 三层文档：只读当前需要的那一层

**已安装本 Skill 时直接读本文件与 `references/` 文件；没有安装 Skill 的宿主再用 MCP `read_skill`（省略 `name` 列出全部文档）或 Resource。**

| 层 | 内容 | 何时读 |
| --- | --- | --- |
| 本文件 | 职责、流程、停止条件、默认做法 | 默认 |
| `references/creation.md`、`references/quality-check.md` | 完整流程细节、工具参数、验收清单 | 需要展开流程或验收标准时 |
| `references/direction.md`、`visual-design.md`、`motion-design.md`、`html-protocol.md`、`animation.md`、`interaction.md`、`content-accuracy.md` | 导演、视觉、动态、页面协议、动画、交互、内容准确性 | 遇到对应问题时按需读 |

**不要为了「保险」把所有文档读一遍，也不要翻框架源码找答案。** 页面协议与动画确定性是硬约束；其余是提升上限的方法论。

## 流程

```text
需求 → 判断讲解重点是否明确
        ├── 未明确 → 给 2–3 个差异明显的文字方向 + 推荐 → 停止等选择
        └── 已明确（给了完整脚本 / 指定了要点 / 授权自定）→ 继续
      ↓
汇总完整方案（规格 + 分幕表 + 推荐默认值）→ 停止等确认
      ↓
manage_project(confirmed: true) 一次建项目并保存方案 → 按需读能力文档
      ↓
创作 page.html（简单作品单页；分幕作品用 manage_scenes + build_composition，默认组装并自检）
      ↓
一次批量自检（默认 standard）→ 集中修复 → 按需复检受影响画面
      ↓
open_viewer 交付 → 按需导出 MP4
```

## 默认做法（每个阶段一个推荐动作）

| 选择 | 默认路径 | 何时偏离默认 |
| --- | --- | --- |
| 工具通道 | **MCP**，CLI 兜底 | 没有 MCP 时用 CLI；`lint` / `timeline` / `check` 等终端诊断可用 CLI |
| 能力文档 | **已安装的 Skill 文件**（`SKILL.md` + `references/`） | 未安装 Skill 时用 `read_skill`（省略 `name` 列表）或 Resource |
| 工程形态 | **简单作品单页**（`update_page` 写 `page.html`） | 分幕 / 多幕 / 需要逐幕精修时用多场景工程 |
| 自检时机 | **组装时自检**（`build_composition` 默认组装后按 standard 自检） | 只校验 / 只组装时传 `inspect: false` 或 `write: false` |
| 字幕 | **旁白同步生成**（`synth_voice` 默认生成 `captions/captions.json`） | 只重做旁白且要保留手工字幕时传 `generateCaptions: false` |
| 自检档位 | **standard** | 修复后按需用 `timesMs` 局部复检或再跑整体；明确要求「快」用 quick，明确要求「精修」用 refine |

**「主题明确」不等于「内容方向明确」。** 用户说了讲什么对象，不等于说了讲它的哪一面。只要讲解重点没定，就先给方向并停下等选择——规格齐全（时长、画幅、旁白都给了）也不能替代内容方向。用户说「你自己决定 / 不用问我」时才跳过方向与确认。

方案确认前不建项目、不写页面、不出草稿、不调用高成本工具。用户在确认时说「改成横屏，直接开始」视为授权执行。

## 什么时候可以结束（停止条件）

**这是本 Skill 最重要的一段。** 慢不来自检查本身，而来自没有终点的探索。

标准档（默认）：

1. 已确认方案逐项落实。
2. 一次批量自检（`preset: "standard"`）覆盖整体、首尾、转场。
3. `issues` 里的 P0 / P1 全部处理完，复检受影响画面。
4. 没有阻塞与重要问题 → 立即交付，不追加探索。
5. 导出技术检查通过 → 不再抽帧、不再做音频分析。

明确的停止信号：

| 情况 | 动作 |
| --- | --- |
| `issues` 只剩 `possible_blank_frame`（warning） | 看那几帧确认是否刻意黑场；是则交付 |
| 只剩 P2（配色微调、阴影、装饰） | 标准档不处理，直接交付 |
| 同一问题改了两轮还没解决 | 换成更稳妥的简化实现，然后交付 |
| 用户催「先给我看」 | 立即停止打磨，先 `open_viewer` |
| 导出 `technicalCheck` 没有 fail | 交付，不再复检 |

**不要做的事**：不要为每个元素单独截图；不要在自动审计通过后仍反复抽帧；不要因为「还能更好」重开修复循环；不要把内部检查过程（调用了几次截图、调试报错）讲给用户。

## 关键动作

**建项目与保存方案**：一次 `manage_project({ project, canvas, title, ...方案字段, confirmed: true })` 完成建项目与保存 `brief.json`（`project` 用 ASCII 目录名，同时是项目 id）。用户确认方案后传 `confirmed: true`；用户授权自定传 `confirmedBy: "delegated"`。已有项目只更新传入字段（省略 `canvas` 保持原画幅）；方案改动却没有重新传 `confirmed: true` 时，服务端会自动清除确认状态。

**写页面**：简单作品直接 `update_page({ project, content })` 写单文件自包含的 `page.html`；改稿先 `read_page`，再用 `update_page({ project, old_text, new_text })` 精确替换（`content` 与 `old_text/new_text` 二选一）。**多幕 / 长片 / 需要逐幕精修**用 `manage_scenes` 维护 `composition.json` + `scenes/<id>.html`，再用 `build_composition` 组装——**默认组装成功后自动按 standard 档自检并返回 summary 与拼图**；只组装传 `inspect: false`，自定义检查传 `inspect` 对象（如 `{ timesMs: [...] }`），组装失败不自检。改第 5 幕只写第 5 幕，重新组装会覆盖生成的 `page.html`，所以持续修改要改源文件再组装。总时长上限 5 分钟。多幕作品可在 `shared/` 放作品级公共资源：`theme.css`（全局 CSS 变量 / 字体 / 公共类，不按场景作用域化）、`motion.js`（场景脚本前执行的公共 JS）、`symbols.svg`（`<symbol>` 定义，组装成隐藏 SVG，各幕用 `<use href="#id" />` 复用），`build_composition` 会自动内联，不必每幕重复声明。组装页还会自动注入轻量动画原语 `window.ff`（`progress / range / stagger`、`clamp / lerp / mapRange`、`easeOut / easeIn / easeInOut / spring`、`transform / opacity / reveal`、`drawPath / followPath`、`counter / formatNumber`、`seededRandom`），可按需解构使用，不强制；自定义 `__ffSeek` 时间轴机制保持不变。

**从创作时就把多画幅做进去**：用 `vw` / `vh` / `vmin`、flex / grid、`clamp()`，不写死像素坐标，确保 16:9 / 9:16 / 1:1 / 4:5 都成立。

**声明播放协议**：`window.__ff.mode`、`window.__ff.scenes` 分镜表、`seek` / `goToScene` / `reset`，让播放器能自动播放、显示分镜导航、支持拖动（`build_composition` 生成的页面自动声明）。不要自己写悬浮播放控件。

**素材与声音**：宿主生成或获取的图片 / 音频用 `manage_assets.import`（多项用 `import_batch` 原子入库）复制进项目并登记稳定 id。旁白用 `synth_voice` 的 `segments` **一次批量合成**并取实测时间轴——不要按字数猜时长。每句可带 `caption`（上屏字幕，可与朗读文本不同）与 `sceneId`（有 composition 时自动加入该幕旁白引用）；**默认同步生成 `captions/captions.json`**（按实测时间；`caption` 缺省用朗读文本），旁白、字幕与场景归属不用分开录入。只重做旁白且要保留已有手工字幕时传 `generateCaptions: false`。配乐与音效可用 `synth_audio` 程序化生成（`ambience`：low-drone / cinematic-pulse / soft-synth / minimal-beat / ambient-texture / ethereal；`sfx`：whoosh / impact / click / beep / rise / transition；支持 durationMs / intensity / volume / pace / tone / seed），确定性 WAV 自动登记素材库，再在 `manage_scenes.configure` 的 `music` / `sounds` 中引用路径。字幕后改可用 `manage_captions`：`upsert` 手工改字不重跑 TTS，`generate` 从旁白按句切分。

**数据与文献**：只用用户提供或核实过的来源；缺失的标注「待核对」，不编造数据、文献或图表编号。

## 自检与验收

`preview_sheet` 用与导出相同的 headless Chrome 渲染路径，**一次调用完成验收**：

| 参数 | 用途 |
| --- | --- |
| **省略采样参数** | **默认 standard**（整体 9 帧 + 首尾 + 转场）——日常验收不用传 `preset` |
| `preset: "quick"` | 整体 6 帧 + 首尾（用户说「快一点 / 先给我看」时） |
| `preset: "standard"` | 整体 9 帧 + 首尾 + 转场（**默认档**） |
| `preset: "refine"` | 整体 12 帧 + 首尾 + 转场 + 问题处原分辨率局部截图（明确要求精修时） |
| `include` | 按项覆盖预设默认，如 `{ transitions: false }`（只改这一项，其它默认保留） |
| `timesMs: [4100, 4200]` | 已知时刻的定点复检（修复后按需用；与 preset 互斥） |
| `path: "drafts/A.html"` | 草稿自检，不冒充正式页面 |

预设会**按页面实际情况自动降级**，不会因为作品形态不同而报错：页面没有声明 `window.__ff.scenes` 或只有一幕时自动跳过转场组；转场边界太多（超过单组 24 帧）时自动拆成「转场 1/2」多组。降级原因写在返回的 `presetNotes` 里，看到就直接按结果继续，不要回头排查采样参数。

返回结果里 **`issues` 是结构化问题清单**（`type` / `severity` / `timeMs` / `selector` / `text`），照着改就行，不用自己从拼图里找问题。问题处的原分辨率局部截图会作为**独立图片**接在拼图之后返回，`issues` 里带 `cropIndex` 的问题对应第 `cropIndex+1` 张局部图，同时写到 `preview-crop-<n>.jpg`——需要看清细节时直接看这些图，不要自己再写截图脚本。`layout` 层已自动检测字幕末行孤字（`caption_orphan`，P1）与疑似空白帧（`possible_blank_frame`，仅提示——黑场可能是刻意设计；它按"是否真的画出内容"判断，纯 CSS 画面不会被误判）。同时运行 engineering / layout / timeline / render 四层审计，写入 `.ff/quality.json`；返回的 `timings` 给出本次自检各阶段耗时。

**必须实际查看返回的图片再判断。** 自动审计通过不代表可以跳过视觉验收；它不判断构图、节奏、动效观感、声音表现与内容准确性。实际看过图并确认无阻塞问题后调用 `confirm_visual_review` 记录视觉验收（与当前项目指纹绑定，任何改动后自动过期）。

档位与预算（用于收敛，不是服务端拦截）：

| 档位 | 初始自检 | 修复复检 | 完整导出 | 验收范围 |
| --- | ---: | ---: | ---: | --- |
| 快速 | 1 | 1 | 1 | 内容准确、可播放、无阻塞 |
| 标准（默认） | 1 | 2 | 1（修实际问题后最多再 1 次） | P0 / P1 全部解决即交付 |
| 精修 | 1 | 4 | 1–2 | P0 / P1 与用户要求的 P2 |

**P0 阻塞**（报错、无法播放、知识错误、缺失约定内容、导出失败）必须解决；**P1 重要**（文字截断、明显重叠、意外空白转场、明显音画不同步、字幕孤字）集中修复后交付；**P2 优化**标准档不主动追加。

## 提前给可用预览

初版通过基础检查后就 `open_viewer` 给出可播放预览，**不要等所有工作结束才打开**。用户可以在作品页里提前看、切规格、自助导出，你继续检查与导出。

`open_viewer` 启动或复用独立共享的 Viewer 后台服务（默认优先 `127.0.0.1:31415`，被占用时自动回退备用端口；同机多个 Agent / 进程共用同一服务与作品库，关闭 Agent 后仍可访问），返回 `previewUrl` / `url`。作品页是只读预览与自助交付空间：切比例 / 分辨率、导出 MP4（显示百分比，已导出规格可直接下载）、下载离线 HTML / 作品 ZIP / 源码 ZIP。**不承载方案确认、不展示工作流阶段、不接收创作指令**；修改回到对话里做。把链接交给用户即可，不必再追问是否确认导出。

## 导出

`render_video` 只在用户明确要成片时调用（「做成视频 / 导出 MP4 / 修改后重新导出」）。已有 `page.html` 即可导出。返回实测规格、警告与 `technicalCheck`（分辨率 / 帧率 / 时长 / 音轨 / 采样率）：`status: "fail"` 时以 `technical_check_failed` 拒绝交付并清理临时文件。**通常只导 1 次**；无明确异常不追加音频分析或抽帧，不为 P2 微调重导。

## 工具选择

1. **默认用 MCP，CLI 兜底**：工程状态 / 方案 / 页面 / 场景 / 字幕 / 素材 / 版本 / 正式截图验收 / 正式导出 / 作品交付用 MCP 的 18 个工具（`manage_project`、`get_project`、`save_drafts`、`open_viewer`、`confirm_visual_review`、`check_environment`、`read_skill`、`read_page`、`update_page`、`synth_voice`、`synth_audio`、`preview_sheet`、`render_video`、`manage_scenes`、`manage_assets`、`manage_versions`、`manage_captions`、`build_composition`）；只有没有 MCP，或需要 `lint` / `timeline` / `check` 等终端诊断时用 CLI（`npx -y flying-free <子命令>`）。完整对照见 [creation.md](references/creation.md) 的调用策略表。
2. 只有 MCP → 用 MCP 完成完整流程，不依赖终端。
3. 只有终端 → 用 CLI，见文末命令速查。
4. 都没有 → 提示用户安装配置。
5. **同一操作不要重复调用 MCP 和 CLI**；操作同一工程时用明确的绝对路径。CLI 不写入正式质量、视觉验收和导出记录，这些正式记录由 MCP 管理。

`preview_sheet` 默认 `detail: "summary"`，只返回 `status` / `durationMs` / `frames` / `coverage` / `issues`（汇总四层阻塞问题）/ `audio` / `visualReviewRequired`；需要更多字段传 `detail: "compact"`。其他工具默认返回 compact，只保留执行与验收所需字段；修改单个场景（`manage_scenes`）或单条字幕（`manage_captions`）可传 `detail: "summary"`，只返回变更摘要、总时长 / 数量与冲突，不重复返回完整 composition / timeline / 全部字幕。需要完整诊断、原始列表或完整时间轴时才传 `detail: "full"`。完整自检报告始终保存在工程目录 `.ff/quality-report.json`，需要再读。`read_skill` 默认返回摘要与关键点，完整原文传 `detail: "full"` 或读 Resource。

**恢复进度**：`get_project({ project })` 返回已确认方案（`brief`）、产物（`page` / `video` / `drafts`）、自检状态（`quality`：`checked` / `errors` / `stale` / `audit`）、`composition` 与 `timeline`、素材与版本摘要、`previewUrl`；省略 `project` 时列出历史项目。上下文压缩或隔一段时间回来优先传 `detail: "resume"`：只返回 `briefConfirmed` / `durationMs` / `scenes` / `voiceReady` / `audioReady` / `compositionBuilt` / `quality`（`automatic` + `stale`，来自实际记录）/ `visualReview` / `remaining` 与 `perf` 摘要，不必重读整个工程；没有 `confirm_visual_review` 记录时 `visual_review` 不会默认通过。需要完整性能统计时传 `detail: "perf"`（各工具耗时、返回文本字符数、图片数、墙钟跨度与近似思考时间，也保存在 `.ff/perf.json`）。

**改坏了**：`manage_versions({ project, action: "restore_page" })` 回到上次有效作品备份；整项目回退用 `manage_versions({ project, action: "restore" })`（恢复前自动留存）。两者之后都要重新 `preview_sheet`。

## 安装与配置

- **Skill + CLI**：`npx skills add openbenpayai/flying-free --skill flying-free`，有终端即可用。
- **MCP Server**：MCP 客户端配置里加 `{ "command": "npx", "args": ["-y", "flying-free", "mcp"] }`；不需要模型密钥。旁白默认用无需密钥的 Edge TTS，MiniMax / 豆包密钥只从环境变量读取。
- **同时安装**（推荐）：Skill 给方法论，MCP 给执行与记录。

## 先查环境

```bash
npx -y flying-free doctor --json
```

`inspect.ok` 为 true 才能截图自检（需要 Chrome）；`render.ok` 为 true 才能导出（还要 `ffmpeg` 和 `ffprobe`）。缺失时把 `hints` 转告用户，不要声称已导出。MCP 用 `check_environment` 取同样信息。

## 什么时候用

- 用户要做可交互、可演示、可导出视频的页面：教学演示、科普动画、数据故事、论文 / 成果汇报、产品发布、落地页、海报、互动练习、小工具。
- 用户已有 flying-free 项目，要改页面、重新自检、重新导出，或要恢复上次进度与已确认方案。

## 原则

- **用宿主自己的模型与联网 / 文件工具**，不要要求用户给 flying-free 配密钥；没有联网能力时基于用户给的资料创作并说明局限。
- **做判断，不转嫁**：叙事结构、镜头语言、配色、字体、间距、分镜时间分配、动画实现、技术方案、自检与排版修正都由你决定；只把真正影响结果、又无法推断的核心方向与方案交给用户确认。
- **保留已有项目**：改稿前先读现有页面，只改受影响部分，不覆盖用户素材。
- **结构化工程改源不改果**：`page.html` 由 `build_composition` 生成，修改落到 `scenes/` / `captions/` / `composition.json` 再组装。
- **素材由宿主提供**：flying-free 不内置图像 / 视频生成模型，不保存模型参数或密钥。
- **页面自包含**：不引外网 CDN / 字体 / 图片；固定画幅、不滚动、时长可控。
- **先看后交、改后复检**：没看过截图、没核对 `pageErrors` / `blockedRequests`、没对照已确认方案验收，不要说「已完成」或「已导出」。
- **如实报告**：时长 / 分辨率 / 字节数取工具返回的实测值；失败时说明原因、`code` 与 `message` / `hint`。

## CLI 路径（终端可用时）

**默认用 MCP，CLI 兜底**：有 MCP 时工程管理、正式截图验收与导出交付都用 MCP；只有没有 MCP，或需要 `lint` / `timeline` / `check` 等终端诊断时才用 CLI。只有 MCP 或只有终端时，用对应路径同样能完成创作。同一操作不要重复调用 MCP 和 CLI；操作同一工程时用明确的绝对路径，避免两边工作目录不同。CLI 不写入正式质量、视觉验收和导出记录（这些记录仍由 MCP 管理）。

CLI 没有状态机与强制确认节点，但**同样遵循先理解、汇总方案、最终确认、质量闭环的方法论**。

1. `npx -y flying-free doctor --json` 查环境。
2. `npx -y flying-free skills --json` → `npx -y flying-free skill <id>` 按需读能力文档（不是选模板）。
3. 方向明确后汇总完整方案并等确认（或用户授权直接做）。
4. `npx -y flying-free init <目录> --canvas <画幅> --title "<标题>" --json` 建项目。CLI 不保存方案 brief；页面直接用宿主工具写到 `<目录>/page.html`。
5. 有旁白时逐句 `npx -y flying-free voice <目录> --id <分句id> --text "<文案>" --json`，用返回的 `durationMs` / `startMs` 编排时间轴。
6. 默认写单文件 `<目录>/page.html`；需要比较方向时写 `drafts/<id>.html`。多场景工程直接编辑 `composition.json` / `scenes/` / `assets/` / `captions/`，用 `npx -y flying-free lint <目录> --json` 静态检查、`timeline <目录> --json` 看时间轴、`build <目录> --dry-run --json` 校验、`build <目录> --json` 组装 `page.html`。
7. `npx -y flying-free inspect <目录> --preset standard --detail summary --json` 自检，实际查看 `outputPath` 指向的拼图；需要完整诊断时传 `--detail full`（或直接看 `quality`）。开发阶段也可先 `npx -y flying-free check <目录> --json` 一次完成静态与运行时的综合检查（默认 standard，--detail full 展开）。
8. 已确认要成片时 `npx -y flying-free render <目录> --output <名字>.mp4 --json`，核对实测规格与警告；通常只导 1 次。
9. 让用户亲手交互：`npx -y flying-free preview <目录>`。

## 命令速查

| 命令 | 作用 |
| --- | --- |
| `npx -y flying-free doctor [--json]` | 检查 Node / Chrome / ffmpeg 等依赖 |
| `npx -y flying-free skills [--json]` | 列出内置创作能力文档 |
| `npx -y flying-free skill <id> [--json]` | 输出某份能力文档的完整 Markdown |
| `npx -y flying-free init <目录> [--canvas 16:9] [--title <标题>] [--json]` | 初始化项目 |
| `npx -y flying-free lint [目录] [--detail summary\|full] [--json]` | 静态检查工程配置、源码 / 素材 / 音频引用与时间轴冲突（不启动 Chrome、不写工程） |
| `npx -y flying-free timeline [目录] [--detail summary\|full] [--json]` | 只读输出场景起止、旁白 / 音轨、字幕与冲突 |
| `npx -y flying-free build [目录] [--dry-run] [--detail summary\|full] [--json]` | 组装多场景工程；`--dry-run` 只校验不写文件，冲突不覆盖页面 |
| `npx -y flying-free check [目录] [--preset quick\|standard\|refine] [--detail summary\|full] [--json]` | 一次完成静态 + 浏览器运行时综合质量检查 |
| `npx -y flying-free voice <目录> --id <分句id> --text "<文案>" [--engine edge\|minimax\|doubao\|say] [--voice <音色>] [--rate 0.95] [--json]` | 合成旁白，写入 MP3、实测时长与 `narration.json` |
| `npx -y flying-free inspect [目录] [--detail summary\|full] [--preset quick\|standard\|refine] [--sampling uniform\|scenes\|transitions] [--frames 1-24 \| --times-ms 0,4200] [--canvas <画幅>] [--entry <页面>] [--output preview.jpg] [--json]` | 多帧截图拼图 + 四层审计 + 结构化 issues；`--detail summary` 返回精简摘要与截图路径 |
| `npx -y flying-free render [目录] [--output <名字>.mp4] [--canvas <画幅>] [--resolution 1080p] [--fps 30] [--json]` | 导出 MP4，不同规格互不覆盖 |
| `npx -y flying-free preview [目录] [--port 4173] [--no-open]` | 启动本地交互预览 |

`[目录]` 省略时是当前目录；`--output` 必须是项目内相对路径：inspect 默认 `preview.jpg`，render 默认按标题命名。

## 参考文档

- [references/creation.md](references/creation.md) — 完整创作方法：需求管理与方案确认、默认值、质量闭环、工具细节、多方向与导出策略
- [references/direction.md](references/direction.md) — 创意导演与叙事：传播目标、核心创意、叙事结构、分镜与镜头语言、避免「会动的 PPT」
- [references/visual-design.md](references/visual-design.md) — 视觉设计：艺术方向、版式层级、色彩、字体、图形素材、多画幅、常见失败模式
- [references/motion-design.md](references/motion-design.md) — 动态设计：运动叙事理由、镜头与空间、转场、缓动、图形形变、避免廉价动效
- [references/html-protocol.md](references/html-protocol.md) — 页面契约与结构化工程：画幅、`window.__ff.meta`、时长、音频、多场景 `composition.json`、素材 / 字幕、自包含、示例骨架
- [references/animation.md](references/animation.md) — 动画与时间轴规范：确定性、`window.__ff.seek(t)`、节奏与转场
- [references/interaction.md](references/interaction.md) — 交互与自动演示：状态模型、导出时无人操作、手动与自动的冲突、任意时刻跳转
- [references/content-accuracy.md](references/content-accuracy.md) — 内容准确性：教学、科研、商业、数据可视化、高风险内容、引用与素材
- [references/quality-check.md](references/quality-check.md) — 自检与验收清单：四层自动审计、采样与覆盖、六维检查、怎么看截图拼图、修什么、交付前逐项比对
