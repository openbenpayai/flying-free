# 自检、修改与验收

`preview_sheet`（MCP）和 `inspect`（CLI）走的是和导出（`render_video` / `render`）完全相同的渲染路径（同一个 headless Chrome、同样的画幅、同样的时间推进与 seek），所以拼图里看到的问题，成片里一定存在；拼图干净，成片画面才可信。

**但“没有报错、没有遮挡”不等于作品质量足够好。** 质量检查是 Agent 自己负责的：自动审计只能回答工程、布局、时间轴和运行时有没有高置信问题，构图、节奏、动效观感、声音表现与内容准确性仍必须由你看图和实际播放验收。要按下面六个维度检查，发现问题就修改，修改后必须复检，最后与用户确认的方案逐项比对。

| 检查环节 | 检查内容 |
| --- | --- |
| 需求检查 | 是否符合用户最终确认的方案，有没有遗漏（对照 `manage_project` / `get_project` 里的 `brief`） |
| 内容检查 | 信息准确性、错别字、逻辑、数据来源 |
| 视觉检查 | 排版、留白、层次、配色、主体突出程度 |
| 动态检查 | 动画流畅度、转场、字幕阅读时间、节奏 |
| 技术检查 | 页面报错、资源加载、播放、拖动、画幅适配 |
| 交付检查 | 作品是否可访问，导出文件是否符合约定规格 |

按用户意图选择收敛预算，不额外提问：标准档是默认值，用户说「快一点 / 先给我看」用快速档，明确要求「精修 / 商业级」用精修档。

| 档位 | 初始整体检查 | 修复复检预算 | 完整视频导出预算 |
| --- | ---: | ---: | ---: |
| 快速 | 1 次 | 1 次 | 1 次 |
| 标准 | 1 次 | 2 次 | 通常 1 次，修复实际问题后最多再导 1 次 |
| 精修 | 1 次 | 4 次 | 1～2 次 |

预算是停止指引，不是强制超时或工具拦截。**P0 阻塞**（报错、无法播放、知识错误、缺失约定内容、导出失败）必须解决；**P1 重要**（文字截断、明显重叠、意外空白转场、明显音画不同步）集中修复后复检并交付；**P2 优化**（配色、阴影、高光、装饰、非必要节奏）标准档不主动追加，仅精修档按预算处理。已有 P0 / P1 清零就交付，发现新的 P2 不重开循环。同一问题两轮仍未解决就改用更稳妥的简化实现；预算用尽仍有阻塞时如实说明。

## 自检怎么做

- `preview_sheet` 默认 `detail: "summary"`，只返回 `status` / `durationMs` / `frames` / `coverage` / `issues`（已汇总 engineering / layout / timeline / render 四层全部阻塞问题）/ `audio` / `visualReviewRequired`；需要更多字段传 `detail: "compact"`（完整 `quality` / `audit` / `layoutIssues` 等），完整诊断才传 `detail: "full"`。完整自检报告始终写到工程目录 `.ff/quality-report.json`，需要时再读取，不要为常规验收反复拉取完整载荷。
- **默认一次完成整体验收**。`preview_sheet({ project })` 不传采样参数即按 `standard` 档自检，一次给出整体 9 帧 + 首尾 + 转场（也可显式传 `preset: "standard"`）；`quick` 更快、`refine` 额外补问题处原分辨率局部截图。`include` 按项覆盖默认（例如只写 `{ transitions: false }`，不会连带关掉 refine 的局部截图）。预设会**按页面实际情况自动降级**：页面没有声明 `window.__ff.scenes` 或只有一幕时跳过转场组，转场边界过多（超过单组 24 帧）时自动拆成「转场 1/2」多组——降级原因写在 `presetNotes` 里，看到就按结果继续，不要回头排查参数。返回的问题处局部截图会作为独立图片接在拼图之后（`issues[].cropIndex` 对应第 `cropIndex+1` 张，同时写到 `preview-crop-<n>.jpg`），细节看不清就看这些图，不要自己再写截图脚本。
- **MCP 整体检查（需要自己控帧数时）**：`preview_sheet({ project, sampling: "uniform", frames: 9 })`（默认 6，最多 24；30 秒六幕优先 9–12 帧；草稿加 `path: "drafts/A.html"`）。也可以换采样策略：`sampling: "scenes"` 每幕取一个代表画面，`sampling: "transitions"` 取每个转场边界前后各一帧；后两者由 `window.__ff.scenes` 决定帧数与时刻（需要页面声明分镜，最多 24 帧），不能与 `frames` / `timesMs` 混用。工具默认返回图片、summary 元数据与问题清单；传 `detail: "compact"` 还返回 `quality` / `audit` 四层报告以及 `sampling`、`coverage`、`layoutIssues`、`audioTracks`、`missingAudio`、`warnings`、`outputPath`、`timings` 等，拼图写到 `preview.jpg`。**直接查看工具结果里的图片**，只看元数据不算检查。每次整体自检记入 `.ff/quality.json`：`get_project({ project }).quality` 返回 `checked` / `errors` / `blockedRequests` / `warnings` / `checkedAt` 与 `audit` 摘要；改动页面或素材后旧记录 `stale: true`，最终交付仍需整体复检。
- **MCP 定点检查**：`preview_sheet({ project, timesMs: [4100, 4200, 4400] })`，根据分镜时间检查切幕前后。`timesMs` 与 `frames` 及 `sampling: scenes | transitions` 互斥，1–24 个非负整数毫秒、不超过成片时长，自动排序去重；标签显示毫秒。默认写 `preview-detail.jpg`，不覆盖 `preview.jpg` / `cover.jpg`，不更新 `quality`。它只用于局部复检，不能代替整体验收。首轮一次选取所有需要的转场时间，不为每个元素单独截图。
- **MCP 多组检查**：同轮既要整体又要转场等局部时，用 `preview_sheet({ project, groups: [{ sampling: "uniform", frames: 9 }, { timesMs: [4100, 4200, 4400] }] })` 一次打开作品页（1–8 组，顶层采样参数与 `groups` 互斥）。每组独立返回拼图，省略 `output` 时自动生成不冲突路径；集中查看返回的全部图片，再统一修改，不按每个问题重复开页面。
- **CLI**：

```bash
npx -y flying-free lint <项目目录> --json              # 静态检查（不启动 Chrome、不写工程）
npx -y flying-free timeline <项目目录> --json          # 时间轴与冲突（只读）
npx -y flying-free check <项目目录> --preset standard --json   # 一次完成静态 + 运行时综合检查，默认摘要
npx -y flying-free inspect <项目目录> --preset standard --detail summary --json
npx -y flying-free inspect <项目目录> --frames 9 --json
npx -y flying-free inspect <项目目录> --sampling scenes --json
npx -y flying-free inspect <项目目录> --sampling transitions --json
npx -y flying-free inspect <项目目录> --times-ms 4100,4200,4400 --json
```

`--detail summary` 返回精简摘要（状态、问题数量与定位、覆盖、音频计数、截图路径）；`--detail full` 保留完整诊断。`check` / `lint` / `timeline` 默认均为摘要，`--detail full` 展开；有阻塞问题时返回非零退出码，普通警告不阻塞。CLI 不写入 `.ff/quality.json`、视觉验收或导出记录，这些正式记录由 MCP 工具管理。

`--json` 只返回路径、字节数与结构化数据：拼图是 `outputPath`，问题处局部截图是 `detailCrops[].outputPath`（`preview-crop-<n>.jpg`），图片二进制不会进 JSON，所以不必担心上下文被二进制撑爆。`presetNotes` 会说明预设自动降级 / 拆组的原因，`timings` 给出分阶段耗时。

按实际返回的元数据逐项看：

- `width` / `height`：实际渲染画幅（来自 `--canvas` 或页面 `window.__ff.meta`，默认 1920×1080）。
- `durationMs` / `durationSource`：成片时长与来源（`ff` = `window.__ff.meta`；`data-duration` = `<html data-duration-ms>`；`animations` = 动画最晚结束 + 0.5s；`default` = 默认 5 秒）。
- `timesMs`：每一帧对应的时刻（毫秒）。
- `pageErrors`：未捕获异常与 `console.error`。
- `blockedRequests`：被拦截的外网请求地址。
- `warnings`：对上面几项的提醒（外网请求、页面报错、默认时长）。
- `output` / `outputPath`：拼图的相对 / 绝对路径（CLI 用宿主图片查看能力打开 `outputPath`；MCP 用返回的图片内容）。
- `sampling` / `coverage`：本次整体采样策略；覆盖了哪些幕（`coveredScenes`）、省略了哪些幕（`omittedScenes`）、转场边界（`transitionBoundariesMs`）及覆盖情况。`uniform` 可能漏掉短幕或关键转场，需要时用 `scenes` / `transitions` 或 `timesMs` 补查。
- `quality` / `audit`：四层自动审计的完整报告与摘要（见下节）。
- `layoutIssues`：高置信布局问题（`root_overflow` / `content_outside_viewport` / `clipped_text`），含 `timeMs`、`selector`、`text` 与矩形；`audioTracks` / `missingAudio`：页面声明的旁白 / 配乐 / 音效及缺失文件。
- `--frames` 按成片时长等间隔截 1–24 帧（默认 6，含首尾帧）；`--sampling scenes | transitions` 由场景时间轴决定帧数与时刻（最多 24 帧），不能与 `--frames` / `--times-ms` 混用；`--times-ms` 按指定毫秒时刻截图（1–24 个），默认写 `preview-detail.jpg` 且不覆盖封面。定点标签精确到毫秒，不视为完成整体验收。
- **必须实际查看这张拼图**。只看文字元数据不足以发现溢出、遮挡、文字截断、节奏等问题。

## 四层自动审计

每次整体检查（以及不带 `timesMs` 的 CLI `inspect`）都会运行四层自动审计，报告里每层给出 `status`（`pass` / `warning` / `fail`）、`errors`、`warnings`、逐项 `checks`，顶层还有 `issues`（带 `layer` / `check` / `code` / `severity` / `message`，以及可定位的 `sceneId` / `path` / `captionId` / `narrationId` / `soundId` / `frameMs` / `selector`）：

| 层 | 检查内容 |
| --- | --- |
| `engineering` | 组合工程可读（或兼容的单页模式）、所有场景源文件存在、素材清单与文件完整、旁白 / 配乐 / 音效源文件存在 |
| `layout` | 根布局无高置信溢出、可见文本与控件都在视口内、文本未被 `overflow: hidden` 裁切 |
| `timeline` | `composition` 时间轴无冲突、字幕时间范围 / 重叠 / 阅读时长正常、旁白不重叠不越界、音效起点与时长在作品范围内 |
| `render` | 页面无脚本异常、无外网请求、声明了明确时长、页面声明的音频文件都存在、音频与 `composition` 时间轴一致 |

约束：

- 报告始终 `visualReviewRequired: true`，原因写明了自动审计不判断构图、节奏、动效观感、声音表现与内容准确性。**自动审计通过不能替代实际查看拼图与播放验收**；它只是帮你快速发现高置信的工程 / 时间轴 / 布局 / 运行时问题。
- `layout` 层是基于 DOM 几何的高置信检测，可能漏掉重叠、遮挡、可读性差、层级混乱等审美与复杂布局问题；不要把它当作零缺陷证明。
- `timesMs` 定点检查用于看局部画面，不刷新整体 `quality`；整体记录过期（`checked: false` / `stale: true`）时，最终仍需做大范围或 `scenes` / `transitions` 整体复检。

## 看拼图逐项检查

### 1. 需求检查（逐项对照已确认方案）

先读 `get_project` / `brief.json` 的已确认方案，逐项核对：

- [ ] 作品形式、主题、内容方向与用户选定的方向一致；没有擅自换成别的主题。
- [ ] 时长符合用户/方案给定的值（如 20 秒就是 20 秒，不是 30 秒）。
- [ ] 目标受众、视觉风格、画面比例 / 分辨率、声音设计（是否旁白）与最终确认的方案一致。
- [ ] `contentPlan`（时间 / 内容 / 画面设计）中的每一幕 / 每一节都已出现，没有遗漏。
- [ ] 交付内容（作品页、HTML、可选 MP4）与约定一致；`requirements` 中的每一项都有落点。
- [ ] Agent 推荐的默认值也满足（用户已确认它们属于方案的一部分）。

方案本身后来被用户调整过时，先更新 `manage_project`（`confirmed: true`）再按新方案检查。

### 2. 内容检查

- [ ] 没有占位文案（lorem、TODO、「标题」示例字）、没有乱码、没有断行把词拆坏。
- [ ] 数字 / 结论 / 出处与用户给的资料一致；没有编造的数据、文献或图表编号；该标「待核对 / 原文未提供」的地方有标注。
- [ ] 术语全程一致，同一概念同一称呼；逻辑顺序清楚，标题写结论而不是空标签。
- [ ] 错别字、标点、单位正确。

### 3. 视觉检查

- [ ] 中性底 + 一个强调色；没有未经要求的默认渐变、霓虹、玻璃拟态堆砌。
- [ ] 排版、留白、层次、对齐整齐；图片 / 图标没有变形、破图或空白占位。
- [ ] 字号可读：正文不为了塞内容缩到看不清；层级靠字号与字重区分；主体突出。
- [ ] 每屏只讲一件事，符合已确认方案与视觉方向；关键信息离边缘留有安全边距（约 5% 画面）。
- [ ] 所有内容都在视口内：文字不截断、不重叠、不超出边缘；没有滚动条，也没有本该出现却被 `overflow:hidden` 切掉的内容。
- [ ] 画面比例与项目画幅一致（16:9 / 9:16 / 1:1 / 4:5），没有被拉伸或裁切。

### 4. 动态检查

- [ ] `t=0.0s` 是有意义的初始画面（标题 / 封面 / 初始参数），不是空白、加载文案或隐藏状态。
- [ ] 最后一帧停在完整结论 / 结果页 / 最终状态，不是动画中间态。
- [ ] 内容在结束前有足够静止时间可读（关键屏至少 1.5 秒；字幕按正常语速能读完）。
- [ ] 动画流畅、转场自然，没有明显的半透明叠影、两个场景同时在场、元素飞错位置或突兀跳变。
- [ ] 整体检查覆盖每一幕 / 每一章；已知转场时间用 `timesMs` 一次检查切幕前后，排除长时间空白或明显叠影，不要求零毫秒差异或所有元素同时入场。
- [ ] 章节进度条 / 高亮 / 字幕与当前画面同步，没有停在第一段或同时亮多段。
- [ ] 交互页面的关键状态可见：初始状态、操作后状态、结果页（答题得分、结论）；导出时的自动演示走完了完整流程。

### 5. 技术检查

- [ ] `pageErrors` 为空（有报错先修脚本）。
- [ ] `blockedRequests` 为空（有外网地址就改成内联或放进 `assets/`）。
- [ ] `durationSource` 不是 `default`（除非确实就是要 5 秒）；`durationMs` 与规划的分幕时间表一致（1–300 秒，上限 5 分钟）。
- [ ] 页面用 `window.__ff.meta` 声明画幅时，宽高与项目画幅一致。
- [ ] 有 `audio` 声明时，音频文件真实存在（`missingAudio` 为空），旁白 / 配乐 / 音效起点与 `composition` 时间轴对齐（`audit.layers.timeline` / `render` 通过）。
- [ ] 多场景工程：场景源文件与素材清单完整，`composition` 时间轴没有 `conflicts`；`fixed` 模式下没有旁白溢出、字幕越界或总时长不匹配。
- [ ] 字幕：条目时间在作品范围内、不长时间重叠、单条可读完；手工改字后没有重新跑 TTS 的需求就不要重跑；字幕与旁白内容一致。
- [ ] 四层审计已查看：没有未处理的 `error`；`warning` 若影响交付（缺失素材、哈希不一致、未登记引用、默认时长等）要修复，不影响的要在心里确认。
- [ ] 需要交付多个比例时，用 `canvas` 检查实际交付的另一比例无溢出 / 遮挡 / 截断；只交付一个比例时不主动追加无关画幅。
- [ ] 播放、拖动、交互操作、重置等能力真实可用（在 `open_viewer` 的作品页验证）。

### 6. 交付检查

- [ ] 项目里 `page.html` 存在且是最新版；`preview.jpg` 是最后一次自检的图。
- [ ] 多场景工程：最后改了 `scenes/`、`captions/` 或 `composition.json` 之后重新执行过 `build_composition`，`page.html` 不是旧组装结果；需要回退时用 `manage_versions.restore` 恢复整版并重新自检。
- [ ] 作品页能正常打开、自动刷新到最新作品，播放器能从头播放并同步分镜 / 翻页 / 交互。
- [ ] 交付下载可用：离线 HTML 能脱离本地服务打开（资源已尽量内嵌），作品 ZIP 含 `page.html` + `assets/`，源码 ZIP 含 `composition` / `scenes` / 素材 / 字幕等可编辑工程（不含 `.ff` 与成片）。
- [ ] 需要导出时，成片规格（宽高、fps、时长、字节数）与约定一致，`technicalCheck.status` 不是 `fail`，且成片不是过期的（页面在导出后又改过会标记 `videoStale`）。
- [ ] 没有遗留临时 / 半成品文件（`.export-*.mp4` 等临时文件由 `render` / `render_video` 清理；如果因中断留下了，可以删除）。

## 修正循环

1. 一次整体检查加必要的转场定点检查，集中列出 P0 / P1（哪一帧、哪一区域、什么现象）；不边看边改每一处。
2. 只改受影响片段（MCP 单页用 `update_page`；多场景用 `manage_scenes.read` → `write_source` / `update` 只改受影响的幕，字幕用 `manage_captions`，然后 `build_composition` 重新组装（默认自动自检）；CLI 用宿主编辑工具），不整页重写；一轮修复只复检受影响画面。
3. 页面改动使整体记录过期时，最终再做一次整体检查；在预算内优先保证必要复检，P2 优化直接取消。
4. 同一问题连续两轮未解决就换简化做法；P0 / P1 清零且方案已落实即交付，不把全部 P2 清单当作完成条件。

## 导出后检查（用户要求成片时）

- MCP：完成并验收后先 `open_viewer` 把作品页面链接交给用户，用户可在页面里选比例 / 分辨率并导出 MP4，或在「文件」抽屉下载离线 HTML / 作品 ZIP / 源码 ZIP；只有用户明确说「直接导出 / 生成 MP4 / 修改后重新导出 / 不用问我」时才在自检通过后 `render_video({ project, output, canvas, resolution })`。导出只需要项目已有 `page.html`（没有导出确认闸门），并会记录成片对应的页面内容（`artifacts.videoStale` 可判断成片是否落后于当前页面）。
- 多画幅检查：只有作品确实会在多个比例下交付时，才检查对应画幅的溢出、遮挡或文字截断。
- CLI：`npx -y flying-free render <项目目录> --output result.mp4 --json`

- [ ] 成功返回（CLI `success` 为 `true`）；记下 `width`、`height`、`fps`、`durationMs`、`bytes`、`outputPath` 与 `technicalCheck`。
- [ ] 检查 `technicalCheck.status`：`fail` 会以 `technical_check_failed` 拒绝交付并清理临时文件，不产生新成片，必须修复实际问题后重导；`pass` 或无影响交付的 `warning` 直接交付。
- [ ] 检查 `warnings` 与返回规格；有影响交付的警告或实际异常才修复并重导，不因轻微美观细节重复完整导出。无 fail 且警告不影响交付时不追加音频分析或抽帧。
- [ ] 成片规格与预期画幅、时长一致。
- [ ] 向用户报告实测规格与文件路径，并说明可编辑项目在哪里（`page.html` / 项目目录）。
- [ ] 导出失败时如实说明 `error` / `hint`，不要隐藏失败或声称已完成。

## 对用户汇报

- 用户关心的是作品有没有做好，不是调用了多少次截图工具。
- 可以把有意义的进度用简单的话告诉用户（「初版已完成，正在检查字幕可读性、动画节奏和画面布局」「发现第三幕字幕停留时间偏短，已调整，正在重新检查播放效果」）。
- 不要把内部技术细节全部倒给用户（每一步工具调用、报错堆栈、自检元数据）；但已知限制、未验证项、失败原因要如实说明，不能把未验证的结果说成已完成。
- 交付时给出：做了什么、规格（时长 / 比例 / 分辨率）、自检 / 验收看到的最终效果、如何查看或修改作品、已知限制（例如无配音 / 数据待核对）。
