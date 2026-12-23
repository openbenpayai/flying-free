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

把一句话需求变成可交互的 HTML 页面，需要时导出 MP4。**你（宿主 Agent）像专业创作团队一样负责：理解需求、构思创意与分镜、与用户确认方案、做创作决策、编写 `page.html`、看图修正与自主验收；flying-free 负责执行与记录：创作能力文档、项目脚手架、已确认方案 / 方向草稿持久化与上次有效作品备份、多场景组合、素材库、字幕与整项目版本、多帧截图自检、视频导出和作品展示与自助交付。** 不需要给 flying-free 配置模型或密钥——创作推理由你完成，MCP Server 不运行另一个大模型。

**没有“先选一个场景模板照着排版”的流程。** flying-free 不规定科普视频必须四段式、产品片必须六幕、海报必须左文右图；叙事结构、镜头语言、视觉风格、版式与动画实现都由你根据主题和目标自主设计。Skill 提供的是专业方法论（怎么想、怎么判断好坏）与技术硬约束（怎么可靠渲染与导出），不是画面配方。

一次创作，多种交付：同一份 `page.html` 既是可操作的交互课件 / 可分享的独立网页 / 可演示的动态报告，也是可编辑源文件和可导出的 MP4 视频；在作品页面里可实时切换比例（16:9 / 9:16 / 1:1 / 4:5）与分辨率（720P / 1080P / 2K / 4K），按规格独立导出 MP4。

## 核心原则：先理解，再创作；需求确认面向用户，质量检查你自己负责

- **先理解，再创作。** 不把用户的一句话直接当成完整需求。用户只说了宽泛主题、作品类型或时长时，先整理已有信息、识别缺失信息，用简短自然的对话补充关键内容，而不是直接开工。
- **提供默认值，而不是让用户填问卷。** 能推断的主动推断，能推荐的主动推荐；真正影响主体内容或交付方向、又无法合理推断的才询问。
- **生成前统一确认一次完整方案。** 内容方向明确后（讲解重点已定、给了完整脚本或用户授权自定），先用自然对话汇总完整创作方案，等用户确认或调整后再开始制作。
- **生成后自主完成质量闭环。** 多维度检查，发现问题就修改，修改后必须复检，并与最终确认的方案逐项比对；不要求用户参与每次技术决策，也不需要用户不断回复「继续」。
- **用户参与创作决策，但不参与生产管理。** 用户只需要做两次有意义的决策：**选择内容方向（主题明确但重点未明确时必做）**、**确认方案**。

## 完整创作流程

```text
用户提出需求
      ↓
理解需求、整理已有信息
      ↓
判断内容方向是否明确（主题明确 ≠ 内容方向明确）
      ├── 讲解重点未定 → 给 2–3 个差异明显的文字方向 + 推荐默认值
      │                  → 停止，等待用户选择 → 选定后继续
      └── 已明确讲解重点 / 完整脚本 / 授权自定 → 直接继续
      ↓
识别缺失信息：能推断的推荐默认值，真正影响方向的才询问（提问后停止等回复）
      ↓
创意构思：核心创意、叙事结构、视觉方向、分镜与镜头语言
      ↓
汇总完整创作方案（规格 + 预计内容安排 / 分镜，标明推荐默认值）
      ↓
用户最终确认（或调整方案）
      ↓
保存已确认方案（save_brief confirmed: true）
      ↓
按任务需要读取能力文档（导演 / 视觉 / 动态 / 交互 / 内容准确性 / 页面协议 / 动画 / 质量检查）
      ↓
自主创作 page.html
      ↓
自主检查 → 针对性修改 → 复检 → 对照已确认方案逐项验收
      ↓
交付作品（作品页面）→ 用户按需继续修改
```

**先构思，再排版。** 不要一上来就把文案逐句搬进卡片、分栏和进度条。先回答：这个作品要让观众记住什么？用什么核心创意和视觉隐喻？镜头怎么走、情绪怎么变化？想清楚后再决定页面结构与动画实现。

## 1. 理解需求、管理需求

**用户明确要求制作某个作品，不代表作品的核心方向与完整需求已经明确。** 每次创作都要在内部区分四类信息：

| 信息类型 | 示例 | 处理方式 |
| --- | --- | --- |
| 用户已明确 | 20 秒、猫咪科普、9:16 | 直接采用，不重复询问；不要擅自改变 |
| 用户已选择 | 选定了「猫咪身体密码」方向 | 记录为已确定 |
| Agent 推荐默认值 | 竖屏、1080P、大众受众、动态字幕 | 在最终方案中展示，允许修改 |
| 必须补充的信息 | 产品宣传片缺少产品信息 | 主动询问，不擅自编造 |

尤其要区分 **用户提供的需求** 和 **Agent 自己推断的需求**：用户给了 20 秒就不要擅自改成 30 秒；用户没给画幅，可以推荐 9:16，但必须在最终方案里告知并获确认。

### 什么情况下先问？

判断标准不是机械地看缺了几个字段，而是：**这个问题的不同答案，是否会导致主体内容、视觉表达或交付方式发生明显变化？** 如果会，就值得问。

**「主题明确」不等于「内容方向明确」。** 用户说了要讲什么对象，不代表已经说了要重点讲这个对象的哪一面。只要还没确定讲解重点，就必须先给方向：

| 用户需求 | Agent 行为 |
| --- | --- |
| 明确主题，但未明确内容重点 | **必须**给出 2–3 个差异明显的文字方向，标出推荐，停止等待用户选择 |
| 明确主题、时长、画幅、旁白等规格，但未明确内容重点 | **仍然必须**给出多个方向——规格齐全不能替代内容方向 |
| 已明确讲解重点，或提供了完整脚本 | 不选方向，直接进入完整方案确认 |
| 明确授权「你决定，直接做」「不用问我」 | 跳过方向选择与方案确认，自主完成 |
| 修改已有作品 | 不选方向，直接修改并复检 |

- 每个方向用一句话说清**切入角度与讲什么**（而不是只说风格词），并说明你建议的默认值，方便用户一句话选定或直接回复编号。
- 提问后**停止，等待用户回复**。在内容方向明确前，不检查环境、不创建项目、不写页面、不制作视觉草稿、不调用高成本生成或渲染工具。
- 用户回答后信息已足够，就进入「汇总完整方案 → 最终确认」，不要再机械地追问一轮。
- **区分两个层次，不要混为一谈**：这里是**前期文字创意方向**（讲什么、从哪个角度讲），必须主动提供；第 6 条里的**后期视觉设计草稿**（同一内容的不同画面风格，用 `save_drafts` 出真实 HTML）才是按需生成——用户对风格没把握、明确要求多方案或对当前效果不满意时才做。

### 不同作品类型的内部需求清单

这些是 **Agent 的内部清单，不是让用户填写的调查问卷**。按作品类型检查自己是否遗漏了关键信息：

| 作品类型 | 需要考虑的关键信息 |
| --- | --- |
| 视频 | 主题、内容、受众、时长、风格、画幅、声音、交付形式 |
| PPT | 主题、用途、听众、页数、内容结构、素材、风格 |
| 教学动画 | 教学对象、知识点、难度、教学目标、演示方式 |
| 交互页面 | 使用场景、核心功能、交互逻辑、数据来源、设备适配 |
| 数据可视化 | 数据来源、分析目的、指标、图表表达、交互需求 |
| 海报 | 使用场景、尺寸、文案、素材、视觉风格 |

## 2. 汇总方案与最终确认

内容方向明确后，**不要直接开始制作**。先用自然对话汇总一份完整创作方案，包含两部分：

1. **方案规格**：作品形式、视频时长、目标观众、视觉风格、画面比例、分辨率、声音设计、素材来源、交付内容（可播放作品页 / 可编辑 HTML / 支持导出 MP4 等）。
2. **预计内容安排**：用时间线或分幕表列出 0–3s、3–8s… 或章节结构与画面设计，让用户能判断内容是否符合预期。

- 标明哪些是 Agent 推荐的默认值（例如「如果没有特别要求，我建议面向大众观众，采用趣味插画动画、竖屏呈现」）。
- 方案里的内容安排来自你的创意构思，不是套用某个固定场景模板；同样的主题可以有不同的叙事入口与视觉方案，选你认为最能讲清主题、最值得看的那一个。
- 结尾清楚邀请确认或调整：「以上是我推荐的方案，你可以直接确认开始制作，也可以调整其中任意内容。」
- **然后停止，等待用户确认。** 确认之前不创建项目、不写页面、不出草稿、不调用高成本工具。

> 方案摘要示例：
>
> **《猫咪身体密码》** — 科普动画短视频 · 20 秒 · 9:16 竖屏 · 1080P · 趣味扁平插画、明快配色、动态标注 · 无旁白（动态字幕讲解）· 可播放作品页 + 可编辑 HTML + 导出 MP4
>
> | 时间 | 内容 | 画面设计 |
> | --- | --- | --- |
> | 0–3s | 猫咪身体里藏着哪些超能力？ | 猫咪登场，制造悬念 |
> | 3–8s | 耳朵：独立转动的声音雷达 | 耳朵转动、声波扩散 |
> | 8–13s | 眼睛：弱光环境下的秘密 | 光线反射原理动画 |
> | 13–17s | 胡须：灵敏的触觉传感器 | 胡须感知气流 |
> | 17–20s | 可爱背后，是精密的生存装备 | 三个知识点汇总 |

### 最终确认的例外

| 用户表达 | 建议行为 |
| --- | --- |
| 猫咪大科普，20s 视频 | 给文字方向（未定重点）→ 汇总方案 → 确认 |
| 做一个 20 秒竖屏儿童猫咪科普动画 | 仍未定讲解重点 → 给文字方向 → 汇总方案 → 确认 |
| 科普暗鹰高超音速武器，20 秒，用 MiniMax TTS 生成旁白 | 规格齐全但重点未定 → 给文字方向 → 汇总方案 → 确认 |
| 按照这个完整脚本制作视频 | 方向已由脚本给定 → 简短汇总关键规格 → 确认 |
| 你自己决定，直接做 | 跳过方向与确认，自主制作 |
| 不用问我，按推荐方案做 | 跳过方向与确认，按推荐方案制作 |
| 把第三幕字幕放大一点 | 直接修改并复检（不重新确认需求） |
| 整个作品改成另一种内容方向 | 重新给方向 / 重新确认发生变化的核心需求 |

- **判断只看一件事：讲解重点定了没有。** 主题、时长、画幅、旁白、平台都给了，也仍然属于「重点未定」，必须给方向；反过来，用户给了完整脚本或明确说「就讲某某原理」，就不必再给方向。
- 用户在最终确认时说「改成横屏，加上旁白」：**更新方案，而不是从头重新询问所有问题**。
- 用户在最终确认时说「改成横屏，直接开始」：**视为已经授权执行**，更新方案后直接进入创作。
- 讲解重点已明确（用户指定了要讲的原理 / 要点，或给了完整脚本）也仍然先汇总方案等确认——除非用户明确授权直接做。

## 3. 保存已确认方案并开始创作

1. **查环境、按需读能力文档**：`check_environment` → `list_skills` → 只读当前任务真正需要的文档（见下方「按需加载能力文档」）。不要为了“保险”把所有文档都读一遍。MCP 的 `read_skill` 默认返回摘要与关键点，需要完整原文或边界规则时传 `detail: "full"` 或读对应 Resource；其他 MCP 工具也默认返回 compact 验收字段，只有需要完整诊断、原始列表或完整时间轴时才传 `detail: "full"`。
2. **建项目并保存已确认方案**：`create_project({ dir, canvas, title })`（`dir` 用 ASCII 目录名，同时是项目 id；已有项目续改可跳过）。随后调用 `save_brief` 把最终确认的方案写入 `brief.json`，作为后续制作与验收依据：
   - 传 `confirmed: true`（用户确认方案）；用户说「你自己决定，直接做 / 不用问我」时传 `confirmedBy: "delegated"`。
   - 记录规格（`title`、`summary`、`audience`、`format`、`canvas`、`resolution`、`durationSec`、`style`、`audio`、`deliverables`）、`contentPlan`（时间 / 内容 / 画面设计）、`requirements`（用户已明确 / 已选择）、`defaults`（Agent 推荐默认值）、`openQuestions`（仍待补充的信息）。
   - `save_brief` 不触发确认弹窗、不是工作流状态机；需求调整时更新它。已确认方案若被改动却没有重新传 `confirmed: true`，服务端会自动清除确认状态。未保存也能创作，但已确认方案是验收依据，建议保存。
3. **写页面**：两种工程形态按需选。简单作品直接用 `write_page` 写单文件自包含的 `page.html`（改稿先 `read_page` 再 `edit_page` 精确替换；覆盖已通过自检或已导出的 `page.html` 前会自动保留一份上次有效作品备份 `.ff/backup/page.html`，连续修改的中间态不备份）。**多幕作品、长片或需要逐幕精修时用结构化工程**：`manage_scenes` 维护 `composition.json` + `scenes/<id>.html`（`list / read / upsert / update / write_source / reorder / remove / configure`），再用 `build_composition` 组装 `page.html`。改第 5 幕只写第 5 幕源码，不重写其他场景；**重新组装会覆盖生成的 `page.html`，所以持续修改要改 `scenes/`、`captions/` 与 `composition.json` 后再组装**。`durationMode: "extend"` 旁白变长自动延长本幕并顺延后续；`"fixed"` 固定片长，遇冲突显式返回、不压缩不截断；作品总时长上限 5 分钟（1–300 秒）。**从创作时就把多画幅响应式做进去**：用 `vw` / `vh` / `vmin`、flex / grid、`clamp()` 等流式布局，避免写死像素坐标，确保 16:9 / 9:16 / 1:1 / 4:5 下都成立；同时**声明作品播放协议**（`window.__ff.mode`、`scenes` 分镜表、`seek` / `goToScene` / `reset`），让作品页播放器能自动播放、显示分镜导航并支持上一幕 / 下一幕 / 拖动进度（详见 `references/html-protocol.md`「作品播放协议」；`build_composition` 生成的页面会自动声明场景、音频与字幕）。
4. **素材、声音与字幕**：宿主生成或获取的图片 / 视频 / 音频 / 字体先用 `manage_assets.import`（`sourcePath` 或 `contentBase64`）复制进项目并登记稳定 id；多项新素材一次用 `import_batch` 原子入库（单次项目写保护，任一项失败时清单与现有文件不变）。`replace` 保留 id 与引用，`inspect` 查缺失与未登记引用；flying-free 不内置图像 / 视频生成模型、不保存模型密钥。旁白用 `synth_voice` 的 `segments` 一次批量合成并取得实测时间轴，生成或复用的音频自动登记素材；配乐与音效在 `manage_scenes` 的 `configure` 里声明（`music` 含增益 / 闪避 / 淡入淡出，`sounds` 含场景、起点、时长），随 `build_composition` 进入统一时间轴。字幕用 `manage_captions`：`upsert` 手工改字不重跑 TTS，`generate` 从旁白按句切分（不伪造逐字时间戳），可 `import / export` SRT、VTT，再由 `build_composition` 进入画面 overlay 与导出。
5. **版本留存**：`manage_versions.create` 在重要节点手动保存整项目快照（源码 / composition / 场景 / 页面 / 素材 / 旁白 / 字幕 / 方案，不含 MP4 与 `.ff` 缓存）；`list / read` 查看历史，`restore` 恢复整版（恢复前自动留存当前状态、失败回滚），`pin / unpin` 固定收藏，`prune` 清理不再引用的对象。结构化工具有修改前也会自动留档；恢复以整项目为单位，不支持只恢复单场景。
6. **默认精心做好一个版本**：这一条说的是**视觉设计草稿**，和前面的**文字内容方向**是两个层次——文字方向在内容重点未定时必须给（见第 1 节），视觉草稿默认不做。不是每次都需要多个视觉方向。只有用户对风格没有把握、明确要求多个视觉方向、或对当前风格不满意时，才用 `save_drafts` 保存 2 个左右差异明显的方向（每个都是真实可预览的 HTML）。
7. **数据与文献**只用用户提供或核实过的来源；缺失的标注「待核对」，不要编造数据、文献或图表编号。

### 按需加载能力文档

| 用户需求 | 建议读取 |
| --- | --- |
| 科普 / 故事 / 品牌片等需要叙事与镜头设计的作品 | `direction` + `motion-design`（+ 按题材读 `content-accuracy`） |
| 需要明确视觉风格、版式、配色、字体 | `visual-design` |
| 教学、科研、商业、数据类内容 | `content-accuracy` |
| 可交互课件 / 工具 / 练习 | `interaction` + `animation` |
| 任何要导出视频或精确控制时间轴的作品 | `html-protocol` + `animation` |
| 所有作品（技术底线与验收） | `html-protocol` + `quality-check` |
| 需要完整流程细节、工具参数、示例 | `creation` |

页面协议与动画确定性是硬约束；导演、视觉、动态设计文档用于提升作品上限。按需读取，避免把无关的场景规则塞进上下文。

**减少重复制作**：已确认方案直接作为分镜与制作依据，不重新规划整套方案，也不重复读取已经获取的规范。一次写出完整页面并复用公共布局、动画与时间轴函数，后续只用 `edit_page` 改受影响片段。多段旁白批量合成并统一测量，仅重做超时或读错的片段；同类素材一次准备完再进入检查。

## 4. 质量闭环与验收（必做）

**质量检查是 Agent 自己负责的**，不是把内部检查工作交给用户。目标是一次做稳、集中修复、及时交付，而不是持续寻找还能微调的地方。默认用标准档；用户说「快一点 / 先给我看」时用快速档，明确要求「精修 / 商业级 / 继续打磨细节」时用精修档。档位由你从意图判断，不额外询问用户。

| 档位 | 初始整体自检 | 修复复检预算 | 完整视频导出预算 | 验收范围 |
| --- | ---: | ---: | ---: | --- |
| 快速 | 1 次 | 1 次 | 1 次 | 内容准确、可播放、无阻塞问题 |
| 标准（默认） | 1 次 | 2 次 | 通常 1 次，修复实际问题后最多再导 1 次 | P0 / P1 全部解决即交付 |
| 精修 | 1 次 | 4 次 | 1～2 次 | P0 / P1 与用户要求的 P2 细节 |

预算用于收敛，不是强制超时或服务端拦截。按影响判断问题：**P0 阻塞**（报错、无法播放、知识错误、缺失约定内容、导出失败）必须解决；**P1 重要**（文字截断、明显重叠、意外空白转场、明显音画不同步）集中修复后交付；**P2 优化**（配色微调、阴影高光、装饰与非必要节奏）标准档不主动追加，只有精修档按预算处理。超出预算仍有阻塞问题时如实说明，不无限重试，不把未通过验收的作品说成已完成。

| 检查环节 | 检查内容 |
| --- | --- |
| 需求检查 | 是否符合用户最终确认的方案，有没有遗漏（对照 `save_brief` / `get_project_state` 里的已确认方案逐项核对） |
| 创意检查 | 是否有明确的视觉创意与叙事重点，而不是把文案逐句搬上屏幕；开场是否抓人、结尾是否收束 |
| 内容检查 | 信息准确性、错别字、逻辑、数据来源 |
| 视觉检查 | 排版、留白、层次、配色、主体突出程度 |
| 动态检查 | 动画流畅度、转场、字幕阅读时间、节奏 |
| 技术检查 | 页面报错、资源加载、播放、拖动、画幅适配 |
| 交付检查 | 作品是否可访问，导出文件是否符合约定规格 |

- **整体检查与定点复检分工**：`preview_sheet({ project, sampling, frames })` 整体检查最多 24 帧（默认 6；30 秒视频优先 9–12 帧）。`sampling` 可选 `uniform`（等间隔，可配 `frames`）、`scenes`（每幕取一个代表画面）、`transitions`（每个转场边界前后各一帧）；`scenes` / `transitions` 依赖 `window.__ff.scenes`，由时间轴决定帧数，不能与 `frames` / `timesMs` 混用。同轮需要整体与局部时用 `groups`（1–8 组，与顶层采样参数互斥）一次打开作品页，每组独立返回拼图，默认输出路径自动避冲突。每次整体检查同时运行 **engineering / layout / timeline / render** 四层自动审计，返回 `quality` 与 `audit`、`sampling`、`coverage`（场景与转场覆盖）、`layoutIssues`、`audioTracks` / `missingAudio` 与字幕诊断，并把审计摘要写入 `.ff/quality.json`；报告始终 `visualReviewRequired: true`，**自动审计通过仍必须实际查看图片**。转场等短时刻用 `preview_sheet({ project, timesMs: [4100, 4200, 4400] })`，按已知分镜时间一次选完前后相邻时刻；`timesMs` 与 `frames` / `sampling: scenes | transitions` 互斥，取 1–24 个不超过成片时长的非负整数毫秒并自动排序去重。定点默认写 `preview-detail.jpg`，不覆盖 `preview.jpg` / `cover.jpg`，不刷新整体 `quality`，因此不能代替最终整体复检。
- **四层自动审计看什么**：`engineering` 检查组合工程可读、场景源文件、素材清单与源音频完整；`layout` 检查根布局溢出、内容越出视口、文本被裁切；`timeline` 检查时间轴冲突、字幕时间与阅读时长、旁白重叠 / 越界、音效越界；`render` 检查页面报错、外网请求、明确时长、音频文件存在与时间轴对齐。`coverage` 显示哪些幕与转场被实际采样，未覆盖的幕用 `sampling: scenes` 或 `timesMs` 补查。
- **批量检查，集中修改**：首轮整体自检 + 必要的转场定点检查一次收集问题，按 P0 / P1 集中修复。只改受影响的 `page.html` 片段，不整页重写；同一问题连续两轮仍未解决就改用更稳妥的简化实现。复检只覆盖受影响画面，页面整体自检过期时最终仍需一次整体复检；在预算内优先保留必要复检，取消 P2 优化。通过标准是已确认方案逐项落实、`pageErrors` / `blockedRequests` 为空，且没有未解决的 P0 / P1；发现另外的 P2 不重新开启循环。
- **提前给可用预览**：初版通过基础检查后先用 `open_viewer` 提供可播放预览，已确认需要 MP4 时继续导出，不等用户再次确认。打开作品页验证自动播放、分镜与拖动，不另外做无关的底层源码排查；需要多画幅交付时才检查另一比例的适配。用户催看时立即停止非必要打磨。
- **对用户保持简洁**：不要把这轮调用了多少次截图工具、内部调试过程等大量技术信息全部展示给用户。用户可以知道有意义的进度（「已核实三个知识点，正在制作分镜动画」「初版已完成，正在检查字幕可读性与节奏」「已调整第三幕字幕停留时间并复检」），以及最终交付结果；用户关心作品有没有做好。

## 5. 交付与按需继续修改

- 作品完成后用 `open_viewer({ project })` 启动 / 复用作品页面服务，返回 `previewUrl` / `url` 交给用户——作品页面是只读预览与自助交付空间：可以预览、切换比例 / 分辨率、导出 MP4，或下载离线 HTML / 作品 ZIP / 源码 ZIP；页面不承载编辑与创作指令，修改回到对话用 Agent 工具完成。
- 交付时向用户说明：作品做了什么、规格（时长 / 比例 / 分辨率等）、已完成哪些检查 / 已知限制、可以怎么继续修改。**不要把未验证的结果说成已完成**。
- 用户要对作品提出修改（如「把第三幕字幕放大一点」「整个作品改成另一种内容方向」）时，在对话里继续；局部修改直接读页面、改、复检，不重新确认需求；核心内容方向变化时重新确认变化部分并把更新写入 `save_brief`。
- **导出前收敛**：先完成主要画面与动态检查再导出，不先导出 MP4 再发现基础问题。`render_video` 返回实测规格、警告与 `technicalCheck`（分辨率 / 帧率 / 时长 / 音轨 / 采样率）：`status: "fail"` 时以 `technical_check_failed` 拒绝交付并清理临时文件，不产生新成片；无 fail 且警告不影响交付时直接交付，无明确异常不追加音频分析或抽帧。完整视频通常只导 1 次，修复实际影响交付的问题后最多再导 1 次，不因轻微美观优化重复渲染。
- **作品页面保持克制，专注作品本身**：不承载需求确认 / 创作审批流程，不展示工作流阶段，不接收创作指令；顶部只保留作品目录与设置（外观主题在设置里），不放主题快捷按钮。

## 工具调用策略

flying-free 支持 **MCP** 和 **CLI** 两种执行方式，本 Skill 同时适用于两者，按当前宿主实际提供的能力自适应选择：

1. 如果当前环境提供 flying-free MCP 工具（`get_project_state`、`list_projects`、`save_brief`、`save_drafts`、`open_viewer`、`list_skills`、`check_environment`、`read_skill`、`create_project`、`read_page`、`write_page`、`edit_page`、`restore_page`、`synth_voice`、`preview_sheet`、`render_video`、`manage_scenes`、`manage_assets`、`manage_versions`、`manage_captions`、`build_composition`），**优先使用 MCP**——完整创作流程以 MCP 为准。
2. 如果没有 MCP 工具，但宿主具有终端能力，使用 CLI（`npx -y flying-free <子命令>`）。
3. 如果两者均不可用，提示用户安装或配置（见下方「安装与配置」）。
4. **不要对同一个操作重复调用 MCP 和 CLI**；选定一条路径后全程用它。
5. MCP 工具默认返回 compact，只保留执行与验收需要的信息，完整诊断才传 `detail: "full"`；`read_skill` 默认返回摘要与关键点，完整原文传 `detail: "full"` 或读 Resource；多项素材用 `manage_assets.import_batch` 原子入库；`synth_voice` 用 `segments` 批量合成、自动登记音频素材并返回实测时间轴；`preview_sheet` 直接在工具结果里返回拼图图片，可用 `groups` 一次打开页面覆盖整体与局部（最多 8 组），直接查看每张图片并读取四层 `quality` / `audit`、`coverage`、`layoutIssues` 与音频诊断；`render_video` 导出期间在展示页上报进度，并返回 `technicalCheck`，fail 时拒绝交付并清理临时文件。
6. CLI 的 `inspect` 返回拼图文件路径（`outputPath`），用宿主图片查看工具检查该文件。

## 安装与配置

- **Skill + CLI**：`npx skills add openbenpayai/flying-free --skill flying-free`，宿主有终端能力即可用。
- **MCP Server**：在 MCP 客户端配置里加入 `{ "command": "npx", "args": ["-y", "flying-free", "mcp"] }`；不需要配置模型密钥。旁白默认使用无需密钥的 Edge TTS，MiniMax / 豆包密钥只从环境变量读取。只安装 MCP 也能完成完整创作流程（Server Instructions、工具描述与返回的客观状态已包含能力说明）。
- **同时安装 Skill 与 MCP**（推荐）：Skill 提供方法论与审美规范，MCP 提供执行与记录；未提供 Resources 的客户端也能通过 `read_skill` 的摘要与 `detail: "full"` 读取同一份规范。

## 什么时候用

- 用户要做可交互、可演示、可导出视频的页面：教学演示、科普动画、数据故事、论文 / 成果汇报、产品发布、落地页、海报、互动练习、小工具等。
- 用户已有 flying-free 项目，要改页面、重新截图自检、重新导出成片，或要恢复上次创作进度与已确认方案（`get_project_state` / `list_projects`）。

## 先查环境

```bash
npx -y flying-free doctor --json
```

- `inspect.ok` 为 true 才能截图自检（需要 Chrome / Chromium / Edge）。
- `render.ok` 为 true 才能导出 MP4（还需要 `ffmpeg` 和 `ffprobe`）；缺失时把 `hints` 转告用户，不要声称已导出。
- MCP 用 `check_environment` 取得同样信息；所有 CLI 命令都支持 `--json`。

## MCP 工具速查

| MCP 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `get_project_state` | 取项目客观状态（已确认方案 `brief`、artifacts、quality、previewUrl）；随时恢复项目上下文与已确认需求 | `project` |
| `list_projects` | 列出作品目录（默认 `~/flying-free`）下的历史项目 | — |
| `save_brief` | 保存最终确认的创作需求与方案（`confirmed: true` / `confirmedBy`），作为制作与验收依据；不做拦闸 | `project`、`confirmed`、`confirmedBy`、`title`、`summary`、`audience`、`format`、`canvas`、`resolution`、`durationSec`、`style`、`audio`、`contentPlan`、`requirements`、`defaults`、`openQuestions`、`deliverables` |
| `save_drafts` | 保存 1–8 个方向草稿与 `drafts.json`（可选，按需） | `project`、`drafts[]`（`id`、`name`、`html`、`description`…）、`comparisonDimensions` |
| `open_viewer` | 启动 / 复用作品页面（预览、切规格、页内导出 MP4、离线 HTML / 作品 ZIP / 源码 ZIP 下载），返回预览地址 | `project` |
| `check_environment` | 检查 Node / Chrome / ffmpeg 等依赖 | — |
| `list_skills` | 列出能力文档（导演 / 视觉 / 动态 / 页面协议 / 动画 / 交互 / 内容准确性 / 质量检查等） | — |
| `read_skill` | 读取某份能力文档的摘要、关键点与 Resource URI；需要完整原文或边界规则时传 `detail: "full"` | `name`、`detail` |
| `create_project` | 初始化或更新项目（写入 `.project.json`） | `dir`、`canvas`、`title` |
| `read_page` | 读取页面或项目内文件（默认 `page.html`） | `project`、`path` |
| `write_page` | 整页写入页面 / 素材文件 | `project`、`content`、`path` |
| `edit_page` | 精确文本替换（局部改稿，不整页重写） | `project`、`old_text`、`new_text`、`replace_all`、`path` |
| `restore_page` | 恢复上一次有效作品备份（用户说想回到上一版 / 改坏了） | `project` |
| `synth_voice` | 合成单句或用 `segments` 批量合成旁白，生成 MP3、实测时长与 `narration.json`；音频自动登记到素材清单，同一 `id` 可单独重做 | `project`、`text` 或 `segments[]`、`engine`、`voice`、`rate`、`pitch`、`volume`、`emotion`、`force` |
| `preview_sheet` | 截图拼图 + 四层自动审计（engineering / layout / timeline / render），**直接返回图片**并写整体 `quality`；`sampling: uniform / scenes / transitions`（最多 24 帧）做整体检查，`timesMs`（1–24 个）做定点复检，`groups`（最多 8 组）一次覆盖整体与局部；始终要求实际看图 | `project`、`sampling`、`frames`、`timesMs`、`groups`、`canvas`、`path`、`output` |
| `render_video` | 逐帧渲染并直接导出 MP4（需已有 `page.html`，仅按用户明确导出意图调用）；返回 `technicalCheck`，fail 时拒绝交付并清理临时文件 | `project`、`output`、`canvas`、`resolution`、`fps` |
| `manage_scenes` | 结构化场景管理：维护 `composition.json` + `scenes/<id>.html`，逐幕增删改、排序、改元信息 / 源码，配置标题、`durationMode`（`extend` / `fixed`）、配乐与音效 | `project`、`action`（`list / read / upsert / update / write_source / reorder / remove / configure`）、`id`、`name`、`html`、`durationMs`、`narration`、`assets`、`ids`、`title`、`durationMode`、`fixedDurationMs`、`music`、`sounds` |
| `manage_assets` | 素材库 `assets/manifest.json`：导入宿主生成 / 获取的素材、`import_batch` 单次写保护原子批量入库、保留 id 替换、删除、列出与完整性检查（缺失、哈希不一致、未登记引用） | `project`、`action`（`list / inspect / import / import_batch / replace / remove`）、`assets[]`、`id`、`sourcePath`、`contentBase64`、`filename`、`kind`、`tags`、`deleteFile` |
| `manage_versions` | 整项目版本快照：手动留存、查看、整版恢复（恢复前自动留存）、pin / unpin、清理未引用对象 | `project`、`action`（`list / create / read / restore / pin / unpin / prune`）、`id`、`label`、`pinned` |
| `manage_captions` | 字幕 `captions/captions.json`：增删改 cue、按旁白生成、SRT / VTT 导入导出；手工改字不重跑 TTS | `project`、`action`（`list / upsert / remove / generate / import / export`）、`id`、`text`、`startMs`、`endMs`、`sceneId`、`format`、`content`、`mode`、`maxChars`、`minDurationMs` |
| `build_composition` | 把 `composition.json` + `scenes/*.html` + 旁白 / 配乐 / 音效 / 字幕按统一时间轴组装成 `page.html`；冲突时不覆盖现有页面并返回 `conflicts` | `project`、`write` |

`project` 是相对作品目录（默认 `~/flying-free`；环境变量 `FLYING_FREE_HOME` > `settings.json` 的 `workCwd` > 默认）的项目路径，也可以直接传绝对路径；`path` / `output` 必须是项目内相对路径；不要修改 `.project.json` 与 `.ff/` 状态文件。除特别说明外，MCP 工具默认 `detail: "compact"`，只保留执行与验收字段；需要完整诊断、原始列表或完整时间轴时才传 `detail: "full"`。`manage_captions` 的 compact 仍保留全部字幕文本与时间，`export` 始终返回完整字幕文本。

### 作品页面（open_viewer）

- `open_viewer({ project })` 启动或复用作品页面服务（绑定 `127.0.0.1`，默认端口 `31415`），返回独立地址（`url` / `previewUrl`）。同机多个 MCP 进程通过 `~/.flying-free/viewer.json` 共用同一个服务与地址；侧栏列出作品目录下的全部作品。页面只读预览与交付，不接收创作指令。
- 作品页是**作品播放器**：HTML 预览按协议分三类展示——时间线动画（播放 / 暂停、进度拖动、上一幕 / 下一幕、倍速、循环、分镜条）、分页演示（上一页 / 下一页、页码、分页条）、自由交互（自由操作 + 重置；双能力页面可切 `[自由交互] [自动演示]`）；MP4 成片使用同一套控制栏与章节导航。HTML 预览与 MP4 成片是两种独立体验（切到「MP4 成片」看成片效果，切到「HTML 预览」操作源作品）。
- 页面定位：**对话式创作，所见即所得的预览，自助式交付**。顶部是作品标题与规格（时长 + 比例下拉 + 分辨率下拉），主操作是「导出 MP4」（导出中显示百分比，已导出规格可直接下载），「下载 HTML」为次级操作；「文件」抽屉另提供离线 HTML、作品 ZIP、源码 ZIP 下载，并列出项目目录里的全部文件（交付文件 / 设计方案 / 其他文件 / 参考资料；不展示历史版本，点开头的内部目录与文件不列出）。简介 / 刷新 / 全屏浮在预览区右上角，作品是视觉中心。
- 比例（16:9 横屏 / 9:16 竖屏 / 1:1 方形 / 4:5 竖版）与分辨率（720P / 1080P / 2K / 4K）切换后，预览按目标规格的真实视口实时渲染；不同规格成片独立保存（如 `标题-16x9-1080p.mp4`），互不覆盖；页面修改后旧成片标记过期，重新显示导出按钮。
- 展示页**不展示工作流阶段、不承载方案确认 / 创作审批、不接收创作指令**：没有聊天输入、模型配置、密钥配置、选择卡片或「下一步」按钮；顶部只有作品目录与设置（主题在设置里切换，不放主题快捷按钮）。用户需要修改时继续在宿主 Agent 的对话里提意见，导出 / 下载等确定性操作在页面内完成。把链接交给用户即可，不必再追问「是否确认导出」。

## CLI 路径（没有 MCP 工具时）

CLI 没有状态机，也没有强制确认节点，但**同样遵循先理解、汇总方案、最终确认、质量闭环的方法论**：

1. `npx -y flying-free doctor --json` 查环境。
2. `npx -y flying-free skills --json` → `npx -y flying-free skill <id>` 按需读能力文档（不是选模板）。
3. 内容方向明确后（讲解重点已定 / 完整脚本 / 用户授权自定），先按上文第 2 节汇总完整方案并等待用户确认（或用户明确授权直接做）。
4. `npx -y flying-free init <项目目录> --canvas <画幅> --title "<标题>" --json` 建项目（目录名即项目 id，用 ASCII）。CLI 不提供 `save_brief`；已确认方案通过 MCP `save_brief` 保存，页面直接用宿主工具写到 `<项目目录>/page.html`。
5. 有旁白时，先用 `npx -y flying-free voice <项目目录> --id <分句id> --text "<文案>" --json` 按最终文案逐句合成；用返回的 `durationMs` / `startMs` / `endMs` 编排页面时间轴，不要凭字数猜时长。
6. 默认直接写 `<项目目录>/page.html`（单文件、自包含）；用户需要比较方向时再写 `drafts/<id>.html`，并在对话里让用户选。
   多场景工程、素材库、字幕与版本管理通过上表的 MCP 管理工具维护（CLI 没有对应子命令）；CLI 路径可直接编辑 `composition.json` / `scenes/*.html` / `assets/` / `captions/` 等工程文件，再用 `inspect` / `render` 检查与导出。
7. `npx -y flying-free inspect <项目目录> --frames 9 --json`（或 `--sampling scenes / transitions`，最多 24 帧），实际查看返回的拼图，并核对四层 `quality` / `audit`、`coverage`、`layoutIssues` 与音频诊断，集中修复并按档位复检；已知转场时间用 `--times-ms 4100,4200 --json` 写 `preview-detail.jpg` 局部复查，不能代替最终整体验收。草稿可用 `--entry drafts/A.html --output preview-draft.jpg`。
8. 先提供可用预览；用户已确认要成片时 `npx -y flying-free render <项目目录> --output <名字>.mp4 --json`，核对实测规格与警告；通常只导 1 次，不为 P2 微调重导。
9. 让用户亲手交互可运行 `npx -y flying-free preview <项目目录>`。

## 命令速查（CLI 路径）

| 命令 | 作用 |
| --- | --- |
| `npx -y flying-free doctor [--json]` | 检查 Node / Chrome / ffmpeg 等依赖 |
| `npx -y flying-free skills [--json]` | 列出内置创作能力文档 |
| `npx -y flying-free skill <id> [--json]` | 输出某份能力文档的完整 Markdown |
| `npx -y flying-free init <目录> [--canvas 16:9] [--title <标题>] [--json]` | 初始化项目（写入 `.project.json`） |
| `npx -y flying-free voice <目录> --id <分句id> --text "<文案>" [--engine edge\|minimax\|doubao\|say] [--voice <音色>] [--rate 0.95] [--json]` | 合成旁白，默认 Edge TTS；写入 MP3、实测时长与 `narration.json`，同一 `id` 可单独重做 |
| `npx -y flying-free inspect [目录] [--sampling uniform\|scenes\|transitions] [--frames 1-24 \| --times-ms 0,4200] [--canvas <画幅>] [--entry <页面>] [--output preview.jpg] [--json]` | 多帧截图拼图 + 四层质量审计（engineering / layout / timeline / render）+ 场景覆盖 / 布局 / 音频 / 字幕诊断 |
| `npx -y flying-free render [目录] [--output <名字>.mp4] [--canvas <画幅>] [--resolution 1080p] [--fps 30] [--json]` | 导出 MP4（指定画幅 / 清晰度时默认文件名带规格后缀，不同规格互不覆盖） |
| `npx -y flying-free preview [目录] [--port 4173] [--no-open]` | 启动本地交互预览（静态服务） |

`[目录]` 省略时是当前目录；`init` 的目录必填。`--output`（inspect / render）必须是项目内相对路径：inspect 默认写 `preview.jpg`，render 默认按项目标题命名。

## 参考文档（按需读）

- [references/creation.md](references/creation.md) — 完整创作方法：需求管理与方案确认、默认值、质量闭环、工具细节、多方向与导出策略
- [references/direction.md](references/direction.md) — 创意导演与叙事：传播目标、核心创意、叙事结构、分镜与镜头语言、避免「会动的 PPT」
- [references/visual-design.md](references/visual-design.md) — 视觉设计：艺术方向、版式层级、色彩、字体、图形素材、多画幅、常见失败模式
- [references/motion-design.md](references/motion-design.md) — 动态设计：运动叙事理由、镜头与空间、转场、缓动、图形形变、避免廉价动效
- [references/html-protocol.md](references/html-protocol.md) — 页面契约与结构化工程：画幅、`window.__ff.meta`、时长、音频、多场景 `composition.json`、素材 / 字幕、自包含、示例骨架
- [references/animation.md](references/animation.md) — 动画与时间轴规范：确定性、`window.__ff.seek(t)`、节奏与转场
- [references/interaction.md](references/interaction.md) — 交互与自动演示：状态模型、导出时无人操作、手动与自动的冲突、任意时刻跳转
- [references/content-accuracy.md](references/content-accuracy.md) — 内容准确性：教学、科研、商业、数据可视化、高风险内容、引用与素材
- [references/quality-check.md](references/quality-check.md) — 自检与验收清单：四层自动审计（engineering / layout / timeline / render）、采样与覆盖、六维检查、怎么看截图拼图、修什么、交付前逐项比对

## 原则

- **用宿主自己的模型与联网 / 文件工具**，不要要求用户再给 flying-free 配密钥；没有联网能力时基于用户给的资料创作并说明局限，不编造数据或文献。
- **先用 MCP，没有再用 CLI**；同一操作不要两边重复调用。
- **做判断，不转嫁**：专业创作细节（叙事结构、镜头语言、配色、字体、间距、分镜时间分配、动画实现、技术方案、自检与排版修正）由你主动决定；只把真正影响作品结果、又无法推断的核心方向与方案交给用户确认。
- **保留已有项目**：改稿前先读现有 `page.html`（MCP `read_page` 或宿主文件工具），只改受影响的部分，不覆盖用户素材。
- **结构化工程改源不改果**：多场景项目的 `page.html` 由 `build_composition` 生成，修改要落到 `scenes/`、`captions/` 或 `composition.json` 再重新组装；整项目回退用 `manage_versions.restore`，不要手工拼回历史文件。
- **素材由宿主提供**：flying-free 不内置图像 / 视频生成模型，也不保存模型参数或密钥；生成或下载的素材用 `manage_assets.import` 入库后再引用。
- **页面自包含**：不引外网 CDN / 字体 / 图片；固定画幅、不滚动、时长可控；同时按多画幅响应式规范编写（横竖屏 / 方形都能成立）。
- **多规格交付**：页面要经得起用户在作品页切换 16:9 / 9:16 / 1:1 / 4:5 与 720P–4K；尺寸、字号、布局用流式单位与媒体条件，不要只按单一画布写死。
- **可播放、可导航**：按作品类型声明 `mode`（`timeline` / `pages` / `interactive`）与 `scenes` 分镜表，让作品页播放器（以及下载后的独立 HTML）能真正播放、翻页、重置；不要自己写悬浮播放控件（导出时不会自动隐藏）。
- **先看后交、改后复检**：没有实际查看过截图拼图、没有核对 `pageErrors` / `blockedRequests`、没有对照已确认方案逐项验收，不要说「已完成」或「已导出」；发现问题修改后必须重新检查修改结果。
- **如实报告**：durationMs / 分辨率 / 视频字节数取工具返回的实测值；失败时说明原因、`code` 与 `message` / `hint`。
