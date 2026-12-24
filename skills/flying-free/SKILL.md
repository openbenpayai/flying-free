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

## 执行总则（高优先级）

> **验收通过即收敛。** 普通视频默认只检查目标交付画幅，使用一次 standard 整体自检并实际查看返回图片。已有有效自检结果直接复用，未发生修改不重复检查。只修复实际影响交付的问题。`open_viewer` 用于提供链接，不要求测试通用播放器。除非用户要求、作品包含需验证的交互或存在具体异常，否则不启动浏览器验证。浏览器工具不可用时停止排障，不自行编写验证脚本。导出技术检查通过后立即交付。

### 默认执行路径

```text
用户确认方案
    ↓
先用 MCP 检查环境（工具未显示时先搜索）+ 按需读取能力文档
    ↓
manage_project
    ↓
创作完整页面
    ├── 单页 → update_page → preview_sheet
    └── 多幕 → build_composition（已包含自检）
    ↓
查看 standard 拼图 + summary 审计结果
    ↓
是否存在实际问题？
    ├── P0 / P1 → 集中修复 → 必要复检
    ├── 仅 P2  → 不追加修改
    └── 无问题 → 立即结束验收
    ↓
confirm_visual_review
    ↓
open_viewer（获取并提供预览链接）
    ↓
用户需要视频 → render_video → technicalCheck
    ↓
交付
```

保留方向选择、方案确认、内容准确性、视觉设计、动画确定性要求，不减少创作投入。初版通过基础检查后可提前提供预览，已经取得有效链接则不重复打开。`open_viewer` 的职责是提供作品预览与交付链接，不是触发浏览器自动化测试；Viewer 通用功能由框架已有测试负责，不在每个创作任务中重复验证。

### 按交付类型区分验收责任

| 验收内容 | 普通视频 | 交互作品 | 用户明确要求实测 |
| --- | --- | --- | --- |
| 四层自动审计 | 必须 | 必须 | 必须 |
| 实际查看截图拼图 | 必须 | 必须 | 必须 |
| 内容、构图、首尾、转场检查 | 必须 | 必须 | 必须 |
| 旁白、字幕、音画同步 | 有则检查 | 有则检查 | 有则检查 |
| 作品自身交互操作 | 不适用 | 必须 | 按要求 |
| Viewer 播放、暂停、拖动、分镜跳转 | 不主动验证 | 非必要不验证 | 按要求 |
| 导出后技术检查 | 必须 | 导出时必须 | 导出时必须 |

普通视频不限制时长、画幅和是否有声。对明显的动态异常、音画异常仍进行针对性验证，不把静态拼图当作连续播放的证明。

### 浏览器失败停止规则

只有交互作品需要验证核心操作、用户明确要求实测，或存在具体播放异常时，才使用浏览器工具。

- 浏览器工具不可用、缺少扩展、连接失败或超时，第一次失败即停止浏览器排障。
- 不切换其他浏览器自动化方案，不安装依赖，不分析 Viewer 编译产物，不自行编写 CDP、Playwright 或其他验证脚本。
- 继续完成可独立验证的工作；明确说明必要但未验证的项目，不将其标记为通过。
- 工具不可用不等于作品存在缺陷；反之，已经确认的作品功能缺陷仍须修复。

### 自检与验收规则

- 默认使用 `standard + summary`，不主动追加 CLI `lint`、`timeline`、`check` 或自定义静态检查。已有明确错误线索时允许针对性诊断。
- 多画幅：创作时保持多画幅响应式能力；验收时只检查用户实际要求交付的画幅。单画幅交付只检查该画幅；多画幅交付每个目标画幅分别检查一次，主画幅最后检查，避免为了恢复主预览而重复截图；不主动追加竖屏、方形等无关检查。`groups` 只用于同一画幅下的整体 + 局部组合，`canvas` 是顶层参数，不能按组指定不同画幅。
- 已有有效结果优先复用（权威细则见 `references/quality-check.md`）：
  - `build_composition` 已自动完成整体自检 → 直接使用结果，不再调用 `preview_sheet`。
  - 页面、依赖、目标画幅未变且检查已通过 → 不重复整体检查。
  - 需要更多诊断字段 → 优先读取已有 `.ff/quality-report.json`，不为切换详细度重新截图。
  - 确实存在未覆盖的关键画面 → 合并为一次定点补查。
  - 修改导致整体验收记录过期 → 执行一次必要的整体复检；整体复检已覆盖修改位置 → 不再额外定点检查。
  - 有意设计的黑场或非阻塞警告 → 查看对应画面、确认合理后结束。
  - 摘要覆盖率：`coverageComplete: false` 时结合本次全部返回拼图及已有报告判断。例如汇总采样只显示覆盖 `1/4` 个转场、但独立转场拼图实际已覆盖 `4/4`，视为已覆盖，不再重新截图。
- 修改预算（上限不是目标次数）与问题分级：

| 档位 | 初始整体检查 | 修复轮次预算 | 默认导出 | 验收范围 |
| --- | ---: | ---: | ---: | --- |
| quick | 1 | 最多 1 轮 | 1 次 | 内容准确、可播放、无阻塞 |
| standard（默认） | 1 | 最多 2 轮 | 1 次 | P0 / P1 全部解决即交付 |
| refine | 1 | 最多 4 轮 | 1 次 | P0 / P1 与用户要求的 P2 |

  - **P0**：报错、知识错误、缺失约定内容、无法播放、导出失败，必须解决。
  - **P1**：截断、明显重叠、异常空白、明显音画不同步、字幕可读性问题，集中修复。
  - **P2**：阴影、高光、非必要配色与装饰微调，标准档不主动追加。
  - 第一轮没有实际问题，修改次数就是零。同一问题两轮仍未解决，改用稳定的简化实现；仍有阻塞时如实说明，不因预算耗尽虚报完成。
- **不主动追加**：不为每个元素单独截图；不在自动审计通过后反复抽帧；不因为「还能更好」重开修复循环；不主动追加 CLI 静态检查、额外画幅、Viewer 通用播放器测试、浏览器验证脚本或重复导出；不把内部检查过程（截图调用次数、调试报错）讲给用户。

### 导出规则

用户已要求视频时，视觉验收通过并取得预览链接后直接导出，不再等待额外确认或进行通用播放器测试。`render_video` 的 `technicalCheck` 通过、实测规格符合要求且无影响交付的警告时，立即交付；不再主动抽帧、分析音频、测试 MP4 章节跳转或重新导出（用户明确要求的专项检查及真实异常除外）。

## 文档怎么读（按需）

**已安装本 Skill 时直接读本文件与 `references/` 文件；没有安装 Skill 的宿主再用 MCP `read_skill`（省略 `name` 列出全部文档）或 Resource。**

| 层 | 内容 | 何时读 |
| --- | --- | --- |
| 本文件 | 职责、默认路径、验收分流、停止条件 | 默认 |
| `references/quality-check.md` | 验收细则权威来源：验收责任、复用判断、修复预算、浏览器失败处理、交付检查 | 需要展开验收标准时 |
| `references/creation.md` | 完整创作流程：需求与方案确认、工具细节、多方向、导出策略 | 需要展开流程或工具参数时 |
| `references/direction.md`、`references/visual-design.md`、`references/motion-design.md`、`references/html-protocol.md`、`references/animation.md`、`references/interaction.md`、`references/content-accuracy.md` | 导演、视觉、动态、页面协议、动画、交互、内容准确性 | 遇到对应问题时按需读 |

**不要为了「保险」把所有文档读一遍，普通任务不需要通读全部参考文档，也不要翻框架源码找答案。** 页面协议与动画确定性是硬约束；其余是提升上限的方法论。工具详细参数保留在专项参考文档与工具自身描述中。

## 方案确认（创作前）

```text
需求 → 判断讲解重点是否明确
        ├── 未明确 → 给 2–3 个差异明显的文字方向 + 推荐 → 停止等选择
        └── 已明确（给了完整脚本 / 指定了要点 / 授权自定）→ 继续
      ↓
汇总完整方案（规格 + 分幕表 + 推荐默认值）→ 停止等确认
      ↓
manage_project(confirmed: true) 一次建项目并保存方案 → 按需读能力文档
      ↓
创作 page.html → 自检与验收 → 交付
```

**「主题明确」不等于「内容方向明确」。** 用户说了讲什么对象，不等于说了讲它的哪一面。只要讲解重点没定，就先给方向并停下等选择——规格齐全（时长、画幅、旁白都给了）也不能替代内容方向。用户说「你自己决定 / 不用问我」时才跳过方向与确认。

方案确认前不建项目、不写页面、不出草稿、不调用高成本工具。用户在确认时说「改成横屏，直接开始」视为授权执行。

## 默认做法（每个阶段一个推荐动作）

| 选择 | 默认路径 | 何时偏离默认 |
| --- | --- | --- |
| 工具通道 | **MCP**，CLI 兜底 | 没有 MCP 时用 CLI；`lint` / `timeline` / `check` 等终端诊断可用 CLI |
| 能力文档 | **已安装的 Skill 文件**（`SKILL.md` + `references/`） | 未安装 Skill 时用 `read_skill`（省略 `name` 列表）或 Resource |
| 工程形态 | **简单作品单页**（`update_page` 写 `page.html`） | 分幕 / 多幕 / 需要逐幕精修时用多场景工程 |
| 自检时机 | **组装时自检**（`build_composition` 默认组装后按 standard 自检） | 只校验 / 只组装时传 `inspect: false` 或 `write: false` |
| 字幕 | **旁白同步生成**（`synth_voice` 默认生成 `captions/captions.json`） | 只重做旁白且要保留手工字幕时传 `generateCaptions: false` |
| 自检档位 | **standard** | 修复后按需用 `timesMs` 局部复检或再跑整体；明确要求「快」用 quick，明确要求「精修」用 refine |

## 关键动作

**建项目与保存方案**：一次 `manage_project({ project, canvas, title, ...方案字段, confirmed: true })` 完成建项目与保存 `brief.json`（`project` 用 ASCII 目录名，同时是项目 id）。用户确认方案后传 `confirmed: true`；用户授权自定传 `confirmedBy: "delegated"`。已有项目只更新传入字段（省略 `canvas` 保持原画幅）；方案改动却没有重新传 `confirmed: true` 时，服务端会自动清除确认状态。

**写页面**：简单作品直接 `update_page({ project, content })` 写单文件自包含的 `page.html`；改稿先 `read_page`，再用 `update_page({ project, old_text, new_text })` 精确替换（`content` 与 `old_text/new_text` 二选一）。**多幕 / 长片 / 需要逐幕精修**用 `manage_scenes` 维护 `composition.json` + `scenes/<id>.html`，再用 `build_composition` 组装——默认组装成功后自动按 standard 档自检并返回 summary 与拼图（只组装传 `inspect: false`）。改第 5 幕只写第 5 幕；生成的 `page.html` 不要直接改（重新组装会覆盖）。多幕作品可在 `shared/` 放 `theme.css` / `motion.js` / `symbols.svg`，`build_composition` 自动内联；组装页还自动注入 `window.ff` 轻量动画原语（可按需使用），自定义 `__ffSeek` 时间轴机制保持不变。

**从创作时就把多画幅做进去**：用 `vw` / `vh` / `vmin`、flex / grid、`clamp()`、`@media (max-aspect-ratio: 1/1)` 重排，不写死像素坐标，确保 16:9 / 9:16 / 1:1 / 4:5 都成立。

**声明播放协议**：`window.__ff.mode`、`window.__ff.scenes` 分镜表、`seek` / `goToScene` / `reset`，让播放器能自动播放、显示分镜导航、支持拖动（`build_composition` 生成的页面自动声明）。不要自己写悬浮播放控件。

**素材与声音**：宿主生成或获取的图片 / 音频用 `manage_assets.import`（多项用 `import_batch`）复制进项目并登记稳定 id。旁白用 `synth_voice` 的 `segments` **一次批量合成**并取实测时间轴——不要按字数猜时长。每句可带 `caption`（上屏字幕）与 `sceneId`；**默认同步生成 `captions/captions.json`**。配乐与音效可用 `synth_audio` 程序化生成（确定性 WAV 自动登记素材库），再在 `manage_scenes.configure` 的 `music` / `sounds` 中引用路径。字幕后改可用 `manage_captions`。

**数据与文献**：只用用户提供或核实过的来源；缺失的标注「待核对」，不编造数据、文献或图表编号。

## 自检与验收

`preview_sheet` 用与导出相同的 headless Chrome 渲染路径，**一次调用完成验收**：省略采样参数即默认 `standard`（整体 9 帧 + 首尾 + 转场），默认 `detail: "summary"` 返回 `status` / `durationMs` / `frames` / `coverage` / `issues`（四层阻塞问题汇总）/ `audio` / `visualReviewRequired`。问题处的原分辨率局部截图会作为独立图片接在拼图之后返回，`issues` 里带 `cropIndex` 的问题对应第 `cropIndex+1` 张局部图——需要看清细节直接看这些图，不要自己写截图脚本。完整报告始终保存在 `.ff/quality-report.json`。**必须实际查看返回的图片再判断**；确认无阻塞问题后调用 `confirm_visual_review` 记录视觉验收（与当前项目指纹绑定，任何改动后自动过期）。采样参数、复用判断、修复预算、验收清单与导出检查见 `references/quality-check.md`（权威来源）。

**提前给可用预览**：初版通过基础检查后就 `open_viewer` 给出可播放预览，不要等所有工作结束才打开；已经取得有效链接不重复打开。用户可以在作品页里提前看、切规格、自助导出，你继续检查与导出。`open_viewer` 只负责提供作品预览与交付链接，不要求测试通用播放器，也不触发浏览器自动化。

**导出**：`render_video` 只在用户明确要成片时调用（「做成视频 / 导出 MP4 / 修改后重新导出」）。已有 `page.html` 即可导出。返回实测规格、警告与 `technicalCheck`：`technicalCheck` 通过、实测规格符合要求且无影响交付的警告时立即交付，不再主动抽帧、分析音频或测试 MP4 章节跳转（用户明确要求的专项检查及真实异常除外）。`status: "fail"` 时以 `technical_check_failed` 拒绝交付并清理临时文件，修复实际问题后重新导出。

## 工具选择与返回精简

1. **默认用 MCP，CLI 兜底**：MCP 的 18 个工具（`manage_project`、`get_project`、`save_drafts`、`open_viewer`、`confirm_visual_review`、`check_environment`、`read_skill`、`read_page`、`update_page`、`synth_voice`、`synth_audio`、`preview_sheet`、`render_video`、`manage_scenes`、`manage_assets`、`manage_versions`、`manage_captions`、`build_composition`）覆盖完整流程；没有 MCP，或需要 `lint` / `timeline` / `check` 等终端诊断时才用 CLI（`npx -y flying-free <子命令>`）。完整对照见 [creation.md](references/creation.md)。
2. 只有 MCP → 用 MCP 完成完整流程，不依赖终端；只有终端 → 用 CLI（见文末命令速查）；都没有 → 提示用户安装配置。
3. 同一操作不要重复调用 MCP 和 CLI；操作同一工程时用明确的绝对路径。CLI 不写入正式质量、视觉验收和导出记录，这些正式记录由 MCP 管理。
4. 参数细节以工具自身描述与专项参考文档为准；应用精简返回：`preview_sheet` 默认 `detail: "summary"`（更多字段传 `detail: "compact"`）；其他工具默认 `compact`；修改单个场景或单条字幕可传 `detail: "summary"`；需要完整诊断、原始列表或完整时间轴时传 `detail: "full"`。`get_project` 省略 `project` 时列出历史项目；恢复进度优先传 `detail: "resume"`，完整性能统计传 `detail: "perf"`（也保存在 `.ff/perf.json`）。
5. **改坏了**：`manage_versions({ project, action: "restore_page" })` 回到上次有效作品备份；整项目回退用 `manage_versions({ project, action: "restore" })`（恢复前自动留存）。两者之后都要重新 `preview_sheet`。

## 安装与配置

- **Skill + CLI**：`npx skills add openbenpayai/flying-free --skill flying-free`，有终端即可用。
- **MCP Server**：MCP 客户端配置里加 `{ "command": "npx", "args": ["-y", "flying-free", "mcp"] }`；不需要模型密钥。旁白默认用无需密钥的 Edge TTS，MiniMax / 豆包密钥只从环境变量读取。
- **同时安装**（推荐）：Skill 给方法论，MCP 给执行与记录。

## 先查环境

**先发现工具，再判断 MCP 是否可用。** 初始工具列表可能不包含延迟加载的工具，不能据此宣称 MCP 不可用。

1. 直接调用 flying-free 的 `check_environment`。若未显示且宿主支持 `tool_search`，必须先用 `tool_search({ query: "flying_free check_environment" })` 搜索，找到后调用 `mcp__flying_free__check_environment`。后续工具未显示时也按名称搜索。
2. 收到环境报告即说明 MCP 通道可用，继续使用 MCP，不重复跑 CLI。`inspect.ok` 或 `render.ok` 为 `false` 表示本机依赖不满足，不是通道故障。
3. 只有宿主未提供该工具且无法搜索、搜索无结果，或实际调用发生连接错误、超时等通道故障时，才改用 `npx -y flying-free doctor --json`，并说明具体原因。

`inspect.ok` 为 true 才能截图自检（需要 Chrome）；`render.ok` 为 true 才能导出（还要 `ffmpeg` 和 `ffprobe`）。缺失时把 `hints` 转告用户，不要声称已导出。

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
- **先看后交、改后复检**：没看过截图、没核对 `pageErrors` / `blockedRequests`、没对照已确认方案验收，不要说「已完成」或「已导出」。已通过且未改动的检查结果直接复用，不重复验收。
- **如实报告**：时长 / 分辨率 / 字节数取工具返回的实测值；失败时说明原因、`code` 与 `message` / `hint`；未验证项如实说明。

## CLI 路径（终端可用时）

**默认用 MCP，CLI 兜底**：有 MCP 时工程管理、正式截图验收与导出交付都用 MCP；只有没有 MCP，或需要 `lint` / `timeline` / `check` 等终端诊断时才用 CLI。同一操作不要重复调用 MCP 和 CLI；操作同一工程时用明确的绝对路径。CLI 不写入正式质量、视觉验收和导出记录（这些记录仍由 MCP 管理）。CLI 没有状态机与强制确认节点，但**同样遵循先理解、汇总方案、最终确认、质量闭环的方法论**。

1. `npx -y flying-free doctor --json` 查环境。
2. `npx -y flying-free skills --json` → `npx -y flying-free skill <id>` 按需读能力文档（不是选模板）。
3. 方向明确后汇总完整方案并等确认（或用户授权直接做）。
4. `npx -y flying-free init <目录> --canvas <画幅> --title "<标题>" --json` 建项目。CLI 不保存方案 brief；页面直接用宿主工具写到 `<目录>/page.html`。
5. 有旁白时逐句 `npx -y flying-free voice <目录> --id <分句id> --text "<文案>" --json`，用返回的 `durationMs` / `startMs` 编排时间轴。
6. 默认写单文件 `<目录>/page.html`；需要比较方向时写 `drafts/<id>.html`。多场景工程直接编辑 `composition.json` / `scenes/` / `assets/` / `captions/`，用 `npx -y flying-free lint <目录> --json` 静态检查、`timeline <目录> --json` 看时间轴、`build <目录> --dry-run --json` 校验、`build <目录> --json` 组装 `page.html`。
7. `npx -y flying-free inspect <目录> --preset standard --detail summary --json` 自检，实际查看 `outputPath` 指向的拼图；需要完整诊断时传 `--detail full`（或直接看 `quality`）。开发阶段可先 `npx -y flying-free check <目录> --json` 一次完成静态与运行时的综合检查（默认 standard，--detail full 展开）。
8. 已确认要成片时 `npx -y flying-free render <目录> --output <名字>.mp4 --json`，核对实测规格与警告；技术检查通过且无影响交付的警告时直接交付，通常只导 1 次。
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

- [references/quality-check.md](references/quality-check.md) — 验收细则权威来源：验收责任分流、复用已有结果、修复预算、浏览器失败处理、采样与覆盖、六维检查、导出检查
- [references/creation.md](references/creation.md) — 完整创作方法：需求管理与方案确认、默认值、工具细节、多方向与导出策略
- [references/direction.md](references/direction.md) — 创意导演与叙事：传播目标、核心创意、叙事结构、分镜与镜头语言、避免「会动的 PPT」
- [references/visual-design.md](references/visual-design.md) — 视觉设计：艺术方向、版式层级、色彩、字体、图形素材、多画幅、常见失败模式
- [references/motion-design.md](references/motion-design.md) — 动态设计：运动叙事理由、镜头与空间、转场、缓动、图形形变、避免廉价动效
- [references/html-protocol.md](references/html-protocol.md) — 页面契约与结构化工程：画幅、`window.__ff.meta`、时长、音频、多场景 `composition.json`、素材 / 字幕、自包含、示例骨架
- [references/animation.md](references/animation.md) — 动画与时间轴规范：确定性、`window.__ff.seek(t)`、节奏与转场
- [references/interaction.md](references/interaction.md) — 交互与自动演示：状态模型、导出时无人操作、手动与自动的冲突、任意时刻跳转
- [references/content-accuracy.md](references/content-accuracy.md) — 内容准确性：教学、科研、商业、数据可视化、高风险内容、引用与素材
