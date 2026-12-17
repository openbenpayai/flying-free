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

const WORKFLOW_FOOTER = `请优先使用当前环境里的 flying-free MCP 工具（没有 MCP 时可用 npx flying-free CLI），不要给 flying-free 配置模型或密钥：
1. 调用 check_environment 检查 inspect / render 是否可用；
2. 调用 list_templates，再用 read_skill 读最接近的模板和领域规范；
3. 调用 create_project 建项目（ASCII 目录名），用 write_page / edit_page 写并迭代 page.html；
4. 调用 preview_sheet，查看返回的拼图图片并逐项检查（画幅、溢出、首帧/末帧、分幕、报错、外网请求），修改后复检；
5. 用户需要成片时调用 render_video，按返回的实测规格（宽高、fps、时长、字节数）如实汇报；
6. 页面必须单文件自包含、不引外网资源，数据与文献只用已提供或核实过的来源。`;

export const PROMPTS: readonly PromptDefinition[] = [
  {
    name: "create-teaching-animation",
    title: "制作教学动画 / 互动课件",
    description: "生成一份教学场景的创作需求：把知识点做成可交互、可导出视频的演示页面。使用教学模板与 education 领域规范。",
    arguments: [
      { name: "topic", description: "要讲解的知识点或课题，例如「一次函数图像随 k、b 变化」", required: true },
      { name: "audience", description: "教学对象与学段，例如「初中二年级」" },
      { name: "duration", description: "建议时长（秒），例如 36 或 60" },
      { name: "interactive", description: "是否需要学生动手操作（拖动 / 答题 / 点击），默认需要" },
    ],
    render: (args) => `请使用 flying-free 制作一个教学演示 / 互动课件。

- 主题：${args.topic}
- 教学对象：${args.audience ?? "根据主题判断合适的学段"}
- 建议时长：${args.duration !== undefined ? `${args.duration} 秒` : "按模板建议"}
- 交互：${args.interactive ?? "需要动手操作（拖动参数 / 答题 / 小工具）"}

先读 education 领域规范与最接近的教学模板（如 math-dynamic-demo、interactive-quiz、knowledge-micro-lesson、explainer-video），确认学习目标与分幕时间表，再开始写页面。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-product-launch-film",
    title: "制作产品发布片",
    description: "生成一份产品发布 / 卖点讲解长片的创作需求，使用 product-launch-film 或 launch-landing 模板与 business 领域规范。",
    arguments: [
      { name: "product", description: "产品或品牌名称与一句话定位", required: true },
      { name: "highlights", description: "核心卖点 / 关键数字，多个用逗号分隔" },
      { name: "duration", description: "建议时长（秒），例如 45" },
      { name: "canvas", description: "画幅：16:9 / 9:16 / 1:1 / 4:5，默认 16:9" },
    ],
    render: (args) => `请使用 flying-free 制作一个产品发布视频。

- 产品：${args.product}
- 核心卖点：${args.highlights ?? "根据产品定位提炼 3 个卖点（缺资料时标明待确认，不要编造数据）"}
- 建议时长：${args.duration !== undefined ? `${args.duration} 秒` : "按模板建议"}
- 画幅：${args.canvas ?? "16:9"}

先读 business 领域规范与 product-launch-film（或 launch-landing）模板，规划多幕时间线与每屏结论，再写页面。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-data-story",
    title: "制作数据故事短片",
    description: "生成一份数据故事 / 竖屏关键数字短片的创作需求，使用 data-story 或 research-data-compare 模板。",
    arguments: [
      { name: "data", description: "数据内容、主题或要展示的指标", required: true },
      { name: "conclusion", description: "观众看完要记住的结论 / 关键数字" },
      { name: "canvas", description: "画幅：默认 9:16 竖屏" },
    ],
    render: (args) => `请使用 flying-free 制作一个数据故事短片。

- 数据 / 主题：${args.data}
- 核心结论：${args.conclusion ?? "从数据里提炼一句话结论"}
- 画幅：${args.canvas ?? "9:16"}

先读最接近的模板（data-story / research-data-compare）与相关领域规范（research / business）：一个数字一个画面，数字、单位、样本量与出处必须与资料一致，没有的数据标明待核对，不要编造。

${WORKFLOW_FOOTER}`,
  },
  {
    name: "create-interactive-quiz",
    title: "制作互动练习",
    description: "生成一份随堂练习 / 选择题互动页面的创作需求，使用 interactive-quiz 模板与 education 领域规范。",
    arguments: [
      { name: "topic", description: "练习的知识点或范围", required: true },
      { name: "questions", description: "题目数量或题库要点，默认 4 题" },
      { name: "audience", description: "适用学段 / 对象" },
    ],
    render: (args) => `请使用 flying-free 制作一个互动练习页面。

- 知识点范围：${args.topic}
- 题目：${args.questions ?? "4 道选择题，覆盖该知识点的不同层次"}
- 适用对象：${args.audience ?? "根据主题判断"}

先读 education 领域规范与 interactive-quiz 模板：点选即时反馈、有解析与得分，导出时按时间线自动演示答题并在结论页停住。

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
