/**
 * MCP Prompts：把常见创作需求写成预设提示词，客户端可一键选用。
 * 提示词只描述目标与流程，不依赖 flying-free 自己的模型——实际创作仍由宿主模型完成。
 */

export interface PromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface PromptDefinition {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  render(args: Record<string, string>): string;
}

const WORKFLOW_FOOTER = `请优先使用当前环境里的 flying-free MCP 工具（没有 MCP 时可用 npx -y flying-free CLI），不要给 flying-free 配置模型或密钥：

**验收通过即收敛。** 普通视频默认只检查目标交付画幅，使用一次 standard 整体自检并实际查看返回图片。已有有效自检结果直接复用，未发生修改不重复检查。只修复实际影响交付的问题。open_viewer 用于提供链接，不要求测试通用播放器。除非用户要求、作品包含需验证的交互或存在具体异常，否则不启动浏览器验证。浏览器工具不可用时停止排障，不自行编写验证脚本。导出技术检查通过后立即交付。

1. 先理解需求：**「主题明确」不等于「内容方向明确」**——用户说了要讲什么对象，不代表说了重点讲哪一面。只要讲解重点未定，就必须给出 2–3 个差异明显的文字方向（每个一句话说清切入角度与讲什么），标出推荐并说明建议的默认值，然后停下来等待用户回复；规格齐全（时长、画幅、旁白、平台都给了）不能替代内容方向。只有已明确讲解重点、给了完整脚本或明确参考、只修改已有作品、或明确授权「你决定，直接做」时，才跳过方向选择直接进入方案确认。在内容方向明确前不要检查环境、建项目、写页面、出视觉草稿或调用高成本工具；
2. 生成前统一确认一次完整方案：内容方向明确后（即使信息已经充分或给了完整脚本），先用自然对话汇总完整创作方案（规格 + 预计内容安排，标明哪些是 Agent 推荐的默认值），等用户确认或调整后再开始制作。只有用户明确说“你自己决定，直接做 / 不用问我，按推荐方案做”时才跳过确认；只修改已有作品、或在最终确认时说“改成横屏，直接开始”视为已经授权执行；
3. 默认路径：工具默认用 MCP（CLI 兜底）；能力文档优先直接读已安装的 flying-free Skill 文件（SKILL.md 与 references/*.md），未安装时用 read_skill（省略 name 列出全部，传 name 读摘要）。用户确认后调用 check_environment → manage_project 一次建项目并保存已确认的创作方案（confirmed: true；用户授权跳过确认时 confirmedBy: "delegated"），简单作品用 update_page 写 page.html（局部改稿传 old_text/new_text）。MCP 工具默认返回 compact，只保留执行与验收所需字段；需要完整诊断、原始列表或完整时间轴时传 detail: "full"。read_skill 默认返回摘要与关键点，需要完整原文或边界规则时传 detail: "full" 或读取对应 Resource。没有“先选场景模板照着排版”的步骤：按任务需要读取能力文档，叙事结构、镜头语言、视觉风格与动画实现由你自主设计。默认精心做好一个版本——这里的“默认一个版本”只针对视觉设计草稿，不能用来跳过上面的文字内容方向选择；只有用户对风格没把握、明确要求多个视觉方向或对当前效果不满意时，才用 save_drafts 保存 2 个左右差异明显的真实可预览草稿；写页面时同时考虑 16:9 / 9:16 / 1:1 / 4:5 多种画幅的响应式布局（用 vw/vh/vmin、flex/grid、clamp()，不写死像素坐标），并按作品播放协议声明 mode / scenes 等章节信息。多幕或需要逐幕精修的作品用 manage_scenes 维护 scenes/ 与 composition.json，宿主生成或获取的图片 / 视频 / 音频用 manage_assets.import_batch 一次原子入库（flying-free 不内置图像 / 视频生成模型，不保存模型密钥），旁白用 synth_voice 的 segments 批量合成并自动登记素材（每句可带 caption / sceneId，默认同步自动生成字幕），配乐 / 音效可用 synth_audio 生成并写入 composition，再由 build_composition 组装 page.html（默认组装成功后自动按 standard 自检并返回拼图；只组装传 inspect: false；此时直接复用自检结果，不再调用 preview_sheet）；多幕作品可在 shared/ 放公共 theme.css / motion.js / symbols.svg；整项目快照与回退用 manage_versions（页面恢复传 action: "restore_page"）；
4. 生成后集中检查再收敛：默认使用 standard + summary，不主动追加 CLI lint / timeline / check 或自定义静态检查。一次整体自检用 preview_sheet（不传采样参数即默认 standard；它按页面情况自动降级并跳过不成立的转场组，降级原因见 presetNotes），需要自己控帧数时用 sampling=uniform 的 frames 或 sampling=scenes / transitions（最多 24 帧，长视频优先 9–12 帧）查看图片，并核对返回的 summary（status / coverage / issues 已汇总四层问题 / audio / visualReviewRequired；需要完整 quality / audit / layoutIssues 时传 detail: "compact"）；问题处局部截图会作为独立图片返回（issues 里的 cropIndex 对应第 cropIndex+1 张），不用自己再写截图脚本；自动审计通过仍必须实际看图（visualReviewRequired 始终为 true），确认后用 confirm_visual_review 记录视觉验收。已有有效结果直接复用：页面、依赖、目标画幅未变且检查已通过时不重复整体检查；需要更多诊断字段时优先读取已有 .ff/quality-report.json，不为切换详细度重新截图；coverageComplete 为 false 时结合本次全部返回拼图与已有报告判断（例如汇总只显示 1/4 转场但独立转场拼图已覆盖 4/4，视为已覆盖），不因此重新截图。多画幅：创作时保持响应式，验收只检查用户实际要求交付的画幅——单画幅只查该画幅，多画幅每个目标画幅各查一次、主画幅最后，不主动追加竖屏 / 方形等无关检查；groups 只组合同一画幅的整体与局部，canvas 是顶层参数、不能按组指定不同画幅。有修改时按需用 timesMs（1–24 个）复检局部或做一次必要整体复检：整体复检已覆盖修改位置就不再额外定点检查，同轮需要整体与转场等局部时用 groups 一次打开作品页（最多 8 组，各组独立返回拼图与自动避冲突的默认路径）；定点默认写 preview-detail.jpg、不刷新 quality，不能替代最终整体复检。只修复实际影响交付的 P0 / P1（报错、无法播放、内容错误、截断、明显重叠、异常空白转场、明显音画不同步、字幕可读性），集中修改受影响片段后即交付；不为新发现的配色、阴影、高光等 P2（装饰与配色微调）重开循环。修改预算上限不是目标次数（quick 1 / standard 2 / refine 4 轮修复），第一轮没有实际问题时修改次数为零；同一问题两轮未解决就换稳妥做法，仍有阻塞时如实说明；
5. 初版通过基础检查后先用 open_viewer 提供可用预览链接（已经取得有效链接不重复打开）；open_viewer 用于提供作品预览与交付链接，不要求测试通用播放器或触发浏览器自动化。验收按交付类型分流：普通视频完成四层自动审计、实际查看拼图、内容 / 构图 / 首尾 / 转场检查（旁白字幕有则检查）；交互作品还必须验证作品自身核心交互；用户明确要求实测时按要求验证。Viewer 的播放、暂停、拖动、分镜跳转不主动验证（框架已有通用测试），普通视频不因时长、画幅或是否发声而追加验证；对明显动态异常、音画异常仍做针对性验证，不把静态拼图当作连续播放的证明。只有交互验收、用户要求实测或存在具体播放异常时才使用浏览器工具；浏览器工具不可用、缺少扩展、连接失败或超时，第一次失败即停止排障，不切换其他浏览器自动化方案、不安装依赖、不分析 Viewer 编译产物、不自行编写 CDP / Playwright 等验证脚本，继续可独立验证的工作并如实说明未验证项，不把工具不可用当作作品缺陷（已确认的功能缺陷仍须修复）。用户已明确要求 MP4 时继续导出，不等再次确认；只有用户明确说“直接导出 / 生成 MP4 / 修改后重新导出 / 不用问我”时才调用 render_video。导出前完成主要画面与动态检查；导出后以返回的 technicalCheck 与实测规格为准：status=fail 时会拒绝交付并清理临时文件，技术上通过且无影响交付的警告时立即交付，不再主动抽帧、分析音频、测试 MP4 章节跳转或重新导出（用户明确要求的专项检查及真实异常除外）；只有实际影响交付的问题修复后才重导，通常只导 1 次。向用户说明规格、已完成检查与已知限制，用户可在作品页面里自己切换比例 / 分辨率、导出 MP4，或下载离线 HTML / 作品 ZIP / 源码 ZIP；页面只承载只读预览与交付，修改回到对话；
6. 页面必须单文件自包含、不引外网资源，数据与文献只用已提供或核实过的来源。使用自然对话说明作品与下一步，不要输出“当前阶段 / 请选择下一步”之类的向导话术；不要把内部检查的技术细节全部展示给用户。`;

export const PROMPTS: readonly PromptDefinition[] = [
  {
    name: "create-teaching-animation",
    title: "制作教学动画 / 互动课件",
    description: "生成一份教学场景的创作需求：把知识点做成可交互、可导出视频的演示页面。按需读取导演、交互、动画与内容准确性能力文档。",
    arguments: [
      { name: "topic", description: "要讲解的知识点或课题，例如「一次函数图像随 k、b 变化」", required: true },
      { name: "audience", description: "教学对象与学段，例如「初中二年级」" },
      { name: "duration", description: "建议时长（秒），例如 36 或 60" },
      { name: "interactive", description: "是否需要学生动手操作（拖动 / 答题 / 点击），默认需要" },
    ],
    render: (args) => `请使用 flying-free 制作一个教学演示 / 互动课件。

- 主题：${args.topic}
- 教学对象：${args.audience ?? "根据主题判断合适的学段"}
- 建议时长：${args.duration !== undefined ? `${args.duration} 秒` : "根据内容量与阅读节奏建议"}
- 交互：${args.interactive ?? "需要动手操作（拖动参数 / 答题 / 小工具）"}

先读 content-accuracy（教学部分）与 interaction / animation / direction，确认学习目标、概念递进与分幕时间表，再开始写页面。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-product-launch-film",
    title: "制作产品发布片",
    description: "生成一份产品发布 / 卖点讲解长片的创作需求。按需读取导演、视觉、动态与内容准确性能力文档。",
    arguments: [
      { name: "product", description: "产品或品牌名称与一句话定位", required: true },
      { name: "highlights", description: "核心卖点 / 关键数字，多个用逗号分隔" },
      { name: "duration", description: "建议时长（秒），例如 45" },
      { name: "canvas", description: "画幅：16:9 / 9:16 / 1:1 / 4:5，默认 16:9" },
    ],
    render: (args) => `请使用 flying-free 制作一个产品发布视频。

- 产品：${args.product}
- 核心卖点：${args.highlights ?? "根据产品定位提炼 3 个卖点（缺资料时标明待确认，不要编造数据）"}
- 建议时长：${args.duration !== undefined ? `${args.duration} 秒` : "根据内容量与阅读节奏建议"}
- 画幅：${args.canvas ?? "16:9"}

先读 direction / visual-design / motion-design 与 content-accuracy（商业部分），规划多幕时间线与每屏结论，再写页面。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-data-story",
    title: "制作数据故事短片",
    description: "生成一份数据故事 / 竖屏关键数字短片的创作需求。按需读取导演、视觉、动态与内容准确性能力文档。",
    arguments: [
      { name: "data", description: "数据内容、主题或要展示的指标", required: true },
      { name: "conclusion", description: "观众看完要记住的结论 / 关键数字" },
      { name: "canvas", description: "画幅：默认 9:16 竖屏" },
    ],
    render: (args) => `请使用 flying-free 制作一个数据故事短片。

- 数据 / 主题：${args.data}
- 核心结论：${args.conclusion ?? "从数据里提炼一句话结论"}
- 画幅：${args.canvas ?? "9:16"}

先读 content-accuracy（数据可视化 / 科研 / 商业部分）与 direction / visual-design：一个数字一个画面，数字、单位、样本量与出处必须与资料一致，没有的数据标明待核对，不要编造。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-interactive-quiz",
    title: "制作互动练习",
    description: "生成一份随堂练习 / 选择题互动页面的创作需求。按需读取交互、动画与内容准确性能力文档。",
    arguments: [
      { name: "topic", description: "练习的知识点或范围", required: true },
      { name: "questions", description: "题目数量或题库要点，默认 4 题" },
      { name: "audience", description: "适用学段 / 对象" },
    ],
    render: (args) => `请使用 flying-free 制作一个互动练习页面。

- 知识点范围：${args.topic}
- 题目：${args.questions ?? "4 道选择题，覆盖该知识点的不同层次"}
- 适用对象：${args.audience ?? "根据主题判断"}

先读 interaction / animation 与 content-accuracy（教学部分）：点选即时反馈、有解析与得分，导出时按时间线自动演示答题并在结论页停住。

${WORKFLOW_FOOTER}`,
  },
];

export const promptListResult = (): {
  prompts: { name: string; title: string; description: string; arguments: PromptArgument[] }[];
} => ({
  prompts: PROMPTS.map((prompt) => ({
    name: prompt.name,
    title: prompt.title,
    description: prompt.description,
    arguments: prompt.arguments,
  })),
});
