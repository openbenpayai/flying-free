# 模板索引

入口模板都能用 MCP `list_templates` / `read_skill({ name: "<id>" })` 或 CLI `npx -y flying-free template <id>` 读取完整版式与页面契约（正文里的 `data-duration-ms`、`window.__ff.meta` 是硬要求）。MCP 客户端还可用 Resources `flying-free://skills/<id>` 读取，内容与仓库里的模板 Markdown 同源。
时间、画幅以 `list_templates` / `templates --json` 的实时输出为准；下表与仓库随包模板同步。

## 入口模板（12 个，可用于 `create_project({ template })` / `init --template <id>`）

| id | 标题 | 场景 | 画幅 | 建议时长 | 表现形式 | 什么时候选 |
| --- | --- | --- | --- | --- | --- | --- |
| `explainer-video` | 知识讲解长片 | 教学 | 16:9 | 60s | explainer | 科普 / 教程长视频：章节标题卡 + 要点逐条出现 + 顶部进度条 |
| `knowledge-micro-lesson` | 知识点微课 | 教学 | 16:9 | 60s | explainer | 一个知识点分章讲清，带例题与课堂小结 |
| `interactive-quiz` | 互动练习 | 教学 | 16:9 | 30s | interactive | 随堂练习 / 选择题：点选即时反馈、解析与得分，导出自动演示答题 |
| `math-dynamic-demo` | 数学动态演示 | 教学 | 16:9 | 36s | interactive | 函数图像 / 几何变换 / 物理量随参数变化：滑块拖动实时重绘，导出自动演示 |
| `paper-explainer` | 论文解读 | 科研 | 16:9 | 90s | explainer | 按论文讲清背景、问题、方法、结果、局限，保留出处与图表编号 |
| `research-data-compare` | 研究数据对比 | 科研 | 16:9 | 45s | dataviz | 实验 / 指标分组对比，标注样本量与数据来源 |
| `academic-report` | 学术成果汇报 | 科研 | 16:9 | 60s | presentation | 组会 / 答辩分页演示：背景、方法、结果、局限各给一个结论 |
| `data-story` | 数据故事短片 | 数据 | 9:16 | 9s | dataviz | 年报 / 战报关键数字：一个数字一个画面，竖屏直接发 |
| `product-launch-film` | 产品发布长片 | 营销 | 16:9 | 45s | explainer | 产品发布会讲解 / 完整卖点介绍：多幕时间线，不滚动 |
| `launch-landing` | 新品上市首屏 | 营销 | 16:9 | 6s | landing | 新品上市 / 促销首屏落地页：产品名、价格、日期、预约按钮 |
| `vertical-story` | 竖屏故事长片 | 创意 | 9:16 | 45s | story | 案例复盘 / 口播字幕短片：分幕切换 + 底部字幕条 |
| `event-invite` | 活动邀请卡 | 生活 | 1:1 | 5s | poster | 活动邀请 / 报名 / 倒计时海报：时间、地点、报名入口 |

每个模板可以再配一个领域规范（模板 frontmatter 的 `domain` 字段）：教学配 `education`，科研配 `research`，商业 / 营销配 `business`。

## 其他可读技能（不在模板列表，但 `read_skill` / `template <id>` 能读）

| id | 类型 | 用途 |
| --- | --- | --- |
| `education` | 领域规范 | 教学：学习目标、循序渐进、交互与理解验证、验收清单 |
| `research` | 领域规范 | 科研：证据可追溯、区分原文结论与解读、不编造数据 |
| `business` | 领域规范 | 商业：结论先行、论据支撑、决策建议、口径一致 |
| `interactive-tool` | 版式参考 | 可交互小工具 / 计算器 / 拖拽原型：单页无后端、状态驱动（16:9，8s） |
| `product-showcase` | 版式参考 | 产品介绍分屏：分屏叙事 + 卖点卡片（16:9，8s） |
| `social-poster` | 版式参考 | 社媒竖版海报：4:5，大标题 + 一句钩子（5s） |

## 创作指南（MCP `read_skill` 可读，或 `flying-free://guides/<name>`）

| name | 用途 |
| --- | --- |
| `overview` | 对外 Skill 总览与工具调用策略 |
| `creation` | 完整创作流程、三列工具映射、改稿规则 |
| `templates` | 本模板索引 |
| `html-protocol` | 页面契约：画幅、`window.__ff.meta`、时长、音频、自包含 |
| `animation` | 动画与时间轴规范 |
| `quality-check` | 自检清单与交付前检查 |

## 怎么选

1. 先看**要不要交互**：拖动参数 / 答题 / 小工具 → `math-dynamic-demo`、`interactive-quiz`、`interactive-tool`；其余多为按时间演示的成片页。
2. 再看**画幅**：竖屏内容（小红书 / 短视频）→ `data-story`、`vertical-story`、`social-poster`；方形邀请 / 海报 → `event-invite`、`social-poster`；默认 16:9。
3. 最后看**题材**：教学 → 教学类模板 + `education`；论文 / 数据 → 科研类模板 + `research`；产品 / 汇报 → 营销 / 商业类模板 + `business`。
4. 没有完全匹配的模板时：选最接近的读它的版式与时间表，再按 `references/html-protocol.md` 自由发挥；也可以在 `create_project` / `init` 时不传模板，直接按通用规范写页面。
