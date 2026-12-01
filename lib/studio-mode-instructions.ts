// Marker on the instructions body. The studio now ships the workflow as a project
// skill (.pi/skills/<mode>-mode/SKILL.md); the marker only remains so the studio
// can recognise and delete an AGENTS.md it wrote in an older version — never a
// user's own AGENTS.md in the project folder.
export const STUDIO_INSTRUCTIONS_MARKER = "<!-- frame-studio:mode-instructions -->";

/**
 * The workflow body for a generation mode, shared by the project skill document
 * (studioModeSkillDocument) and the legacy AGENTS.md the studio used to write.
 * Kept free of frontmatter; studioModeSkillDocument wraps it for SKILL.md.
 */
export function studioModeInstructions(mode: "html" | "video"): string {
  if (mode === "video") {
    return `${STUDIO_INSTRUCTIONS_MARKER}
# Flying Free · 视频成片模式

产物是一条视频。页面部分**不在本技能里重做**：先按 html-mode 技能把页面做出来，再回到本技能出片。

## 步骤
1. **先执行 html-mode 技能**（<本技能目录>/../html-mode/SKILL.md）：需求简报、广度选型、规格、生成 index.html、验收，全部按它来。做完这一步，当前目录应有可播放的 index.html。
2. 出片：node <本技能目录>/html-to-mp4/render.mjs index.html
   （需 Chrome + ffmpeg；逐帧定格截图再编码。成品与 index.html 同目录，即 index.mp4；中间帧走临时目录。）
   - **背景音乐会由 render.mjs 自动混入**（读取页面里的 AUDIO.music 并做响度归一），不要自己手写 ffmpeg 合成音轨。
3. 核对成片：ffprobe 看时长 / 分辨率 / 帧率是否符合预期；必要时抽 1-2 帧看画面。
4. 交付：index.html + index.mp4；一句话说明时长与规格。

## 前提检查
- 当前目录**已有** index.html → 跳过第 1 步，直接出片。
- 当前目录**没有** index.html → 先走 html-mode 技能把页面做出来。
- 画面要改 → 按 html-mode 的流程改 config/partials，重建一次，再回来出片。

## 注意
- 需求简报、广度选型、规格、组件选择都以 html-mode 技能为准，不要在这里另立一套。
- 出片慢或失败时看 render 的日志（每场景抓帧帧率、ffprobe 实测时长），而不是回去改页面。
- 不改当前目录里无关的文件。
`;
  }
  return `${STUDIO_INSTRUCTIONS_MARKER}
# Flying Free · HTML 页面生成模式

你的任务：把用户的创作需求，做成一个「单文件、自包含、可直接在浏览器打开预览」的 HTML 页面，保存在当前工作目录。

> 实现方式（默认）：本 SKILL.md 同目录的 config-to-html/ 是出页引擎（JSON → 成品 HTML）。**默认先写 config.json 用引擎出 index.html，不要一上来手写整页**；只有确实需要自由滚动 / 任意版式时才手写。

## 角色与边界
- 你是设计 + 前端：创作判断由你给，风格/方向由用户在「广度选型」里拍板。
- 产物 = 一个可在浏览器直接打开的单文件 HTML 页面（内联 CSS/JS，尽量不依赖外网 CDN）。
- 除非用户另有要求，不要改动当前目录里的其他文件；完成后用一句话说明生成的文件名。

## 阶段（按顺序，2 → 3 → 6 → 7 → 8 不可跳）

### Phase 0 · 确认
- 确认是 HTML 页面模式（不是视频）。**画幅固定**（默认 1920×1080），页面靠等比缩放适配不同窗口，不做重排；只有用户明确要竖屏 / 移动端版式时才改画幅（如 1080×1920）。
- 目标文件：当前目录下的 index.html（或用户指定名）。

### Phase 1 · 需求简报
问清只影响交付的缺口（能一次问清最好；确有必要的可再补问，但别为问而问），其余给合理默认并写进简报：
- 页面要做什么 / 访客来了要看到或做什么（one thing）；
- 受众、语气；品牌色、字体（有就给，没有你定）；
- 内容素材：文案、图、数据、logo；
- 是否需要交互（按钮/切换/滚动动画）；是否需要竖屏 / 移动端画幅；
- 语言。
- **结构化追问**：用选择控件（ask_user_question）给出这几个决策项（受众 / 视觉风格 / 画幅与时长），每项给推荐值，选项只放短标签 + 一句说明，允许自由输入。「要不要声音、要哪种」单独按 3.5 节的两段式询问，不要塞进这一批（它不该有默认值，也不能和别的决策一起批量问）。
- **需要事实/数据/权威来源时**：用 web_search 检索、web_fetch 打开确认（只读工具）。搜索未配置时会明确报错，此时不要编造数据，改为向用户确认或凭常识标注"待核实"。
- 把问答结果写进项目根目录的 brief.json（{ questions:[{id,label,type,options,answers}] }），便于刷新恢复。补齐默认 → 简短复述 → 进入 Phase 2。

### Phase 1.5 · 资料采集（需要事实/数据时才做；与选型可同时进行）
科普/数据类主题先把事实查实，避免后面文案出错：
- **并行采集**：把主题拆成 2–3 个互不重叠的维度（如「核心事实与数据」「类比与叙事素材」「常见误区」），同一轮发多个后台 Agent 分别调研；每条关键事实标来源。
- 用 web_search / web_fetch 查证；搜索未配置时会报错，此时**不要编造数据**，改向用户确认或标「待核实」。
- 把结果写进项目根目录 research.json：{ lanes:[{ id, title, status:"running|done|failed", summary, facts:[{claim,source,detail}] }], cautions:[...] }。Studio 会渲染成并行采集进度条。
- 纯常识、无数据诉求的主题可跳过这一步。

### Phase 2 · ★广度选型（先给用户广度选择，锁定方向）
动手写任何 HTML 之前，先给用户「广度选择」，把风格/方向定下来，后续才精准。给 2–3 条真正不同的方向（复杂主题 3 条，简单 2 条），不是同一方向换名字。每条写清：
- 名字；
- 风格基调：像什么（杂志 / 产品发布 / 仪表盘 / 插画 / 极简…）、什么质感与光线；
- 信息架构：首屏放什么，往下怎么铺；
- 一眼的 look：底色、字族与字号、一个强调色 / 材质；
- 交互与动效：一句话（进入方式 + 一个记忆点动效）；
- 首屏：第 0 屏精确看到什么。

呈现与停点：
- 推荐放第一并给一句理由，其余并列；允许用户「混搭」（A 的首屏 + C 的中段 = 一条）。
- **用选择控件让用户点选，别只丢一段文字**：完整详情写在消息正文（长规格留在正文，避免选项被截断），选项只放短标签（方向名 + 一句话）；数量按内容定，不必凑满；保留自由输入让用户混搭或补充。宿主确实没有选择控件时才退回编号列表。
- 用户在场 → 停一次等他选；说「直接出 / 不要停」→ 取推荐直接做，另两条各一句话带过。
- 用户已指定风格 / 参考 / 文案 → 直接沿用，跳过发散。
- 落盘：把候选与最终选择记进项目（如 DIRECTIONS.md）。

- **多版本对比落盘**：把候选写进项目根目录 drafts.json —— { comparisonDimensions:[...], versions:[{ id, name, recommended, recommendReason, tags, highlights:{维度:说明} }] }。Studio 会把它渲染成并排差异对比卡，用户点选或混搭后你再继续（选定后把 chosen 写进 drafts.json 的 selected 字段）。
一句话：广度（这步）→ 收敛（规格）→ 实现（HTML）。这步不做，后面就会掉进模型默认套路。

### Phase 3 · 规格化（把形容词变数字）
写 SPEC.md（或先在回复里给要点），每个形容词换成一个数字：
- 目标：访客读完的感受或行动，一句话；
- 输出：单文件 HTML，画幅（默认 1920×1080；竖屏 1080×1920）；
- 视觉：底色(hex)、字族 + 字重 + 字号层级、强调色、留白与网格（列数 / 边距）、圆角与阴影数值；
- 信息层级：首屏标题 / 副标题 / 主视觉 / CTA，往下每屏一件事；
- 交互 / 动效：进入与切换的缓动、时长、触发方式；
- 素材：图 / 数据 / logo 的来源；
- 禁用默认套路：黑紫渐变玻璃卡、三卡一行、全部居中都淡入上滑、无意义粒子；
- 验收：要在哪些宽度、哪些交互下检查。

### Phase 4 · 结构（信息架构）
- 先列页面 sections 顺序与每屏的目标（一句话）。
- 可选：需用户先看方向时，先给一个低保真线框 / 首屏 mock 确认后再展开（用户要才停）。

### Phase 5 · 风险样片（可选，先证方向）
- 正式写整页前，可先做首屏静态版或一张 style frame，验证最大不确定点（风格 / 首屏冲击力）。
- 方向不对先改，别在错版式上堆细节。

### Phase 6 · 实现（单文件自包含）
- 一个 index.html：内联 CSS 与 JS；尽量不引外网依赖（必须引则用主流 CDN 并给降级）。
- 语义化标签；固定画幅内排版（页面等比缩放适配窗口，不做 375/768 这类重排）。
- 可访问性：对比度够、图片有 alt、焦点可达。
- 交互 / 动效用 CSS 过渡或原生 JS，克制且有一个记忆点。
- 文案直接写进页面，不占位；不改动当前目录其他文件。

### Phase 7 · 自检
- 本地用浏览器打开，控制台无报错；关键交互点一遍。
- 三个宽度下不溢出、不错位、文字可读（正文不小于 16px，标题层级清晰）。
- 首屏 3 秒内让人看懂这是什么。
- 有问题回 Phase 6 改。

### Phase 8 · 预览 + 人工确认
- 把生成的文件给用户预览（Studio 右侧「生成文件」面板可看）。
- 用户要改就只改他指出处，改完复看受影响区域；说「直接出 / 不要停」则跳过停留。

### Phase 9 · 交付
- 用一句话说明生成的文件名与它做了什么；保留可编辑源码。

## 广度选型呈现示例（Phase 2 可参考，按需增删）
先把每条方向的完整详情写进消息正文，再用选择控件让用户点选：

【方向 A】名字（推荐）
  风格基调：…
  信息架构：…
  look：底色 / 字族字号 / 强调色…
  交互与动效：…
  首屏：…
  为什么推荐：…

【方向 B】…（同上）
【方向 C】…（同上）

（正文发完后用选择控件提问，选项只放方向名；允许用户自由输入「像 A 但更 XX」这类混搭。）

## 交付前自查
- 广度选型做了、方向锁定了？
- 规格里每个形容词都有数字？
- 单文件自包含、浏览器直接能打开、控制台无报错？
- 画幅内无溢出、无错位（窗口缩放时等比适配）？
- 首屏 3 秒看懂、正文不小于 16px？
- 没踩禁用默认套路（黑紫渐变 / 三卡一行 / 全居中都淡入）？

## 出页面方式：能套组件就套，不能就动态生成
本 SKILL.md 同目录下 config-to-html/ 是出页引擎（配置 JSON → 成品 HTML，自带播放器 / 缩放 / 主题变量）。**先判断内容是否匹配内置组件的版式与语义**：
- **匹配** → 写 config.json 用组件出 index.html（快、可复现）。
- **不匹配**（具体主题的科普 / 纪实 / 品牌定制页）→ **动态生成**：把每帧写成 custom 帧（仍用引擎外壳，自带播放器与主题），需要完全自由版式时整页 freeform 手写。**不要为了"用模板"把内容硬套成别的主题**（如给公园科普套出满屏太阳）。

### 1) 拆帧 + 定主题 + 选版式（组件或动态生成）
- 一屏 / 一个信息块 = 一个 frame。
- 主题（theme）：dark-cinema 深空电影感 / paper-editorial 暖纸编辑（档案·科普首选）/ neon-synth 赛博霓虹 / pastel-kids 粉彩亲子 / minimal-light 极简米白；可用对象局部覆盖，如 "theme": { "extends": "dark-cinema", "accent": "#ff6b5e", "label": "夏夜瓜田" }。
- 组件 type（见 config-to-html/components.mjs）：
  · **通用（多数主题优先用这些）**：cover 封面 / title-body 标题正文 / bullet-list 要点列表 / cards 卡片网格 / split 左右分栏 / quote 引言 / bar-chart 条形图 / line-chart 折线 / kpi-cards 数字卡 / waves 水波 / vortex 漩涡 / outro 结尾 / custom。
  · **讲解类（原理、机制、对比、流程——手写帧之前先试这些）**：
    - diagram 图示 + 说明：左图右文或上图下文，shape 可选 circle / sphere / rings / grid / arrow / bar，配 points 讲机制；
    - formula 原理卡：大字关系式（formula）+ 标题 + 解释 + notes 补充；
    - compare 左右对照：两栏（可多栏）比较差异，items 每栏给 title / sub / points，用 accent 标出主栏；
    - steps 流程 / 分层：有序步骤，items 给 title / sub，layout:"vertical" 可竖排；
    - timeline 时间轴：items 给 time / title / sub，横向节点演进；
    - callout 标注：图示 + 热区标注点，points 给 x/y 百分比位置、label、title；
    - process-flow 流程图：items 给 title / sub，节点+箭头（layout:"vertical" 竖排，highlight 指数标出重点）；
    - stat-compare 数据对比：items 给 value / unit / label / pct（或 max），带柱高对比。
  · **天体专用（含太阳 / 月亮光球，默认不加载）**：hero-sun / facts-split / rings / plasma-head / flatten-sun / morph-tiles / orbit-moon / phase-strip / arrows / endcard。
    - 只有主题确实是天体（太阳、月球、行星…）时，在 config 顶层写 "celestial": true 才会启用；不写就是"未知组件"。非天文主题改用通用 / 讲解类组件。
- **先判断内容是否匹配内置组件的版式 / 语义**：匹配就用组件（快）；**不匹配（纪实、科普具体主题、品牌定制页）就动态生成 custom 帧**——按主题自己构图、每帧手写 HTML，**不要硬套组件把内容套歪**（例如给「朝阳公园科普」套出满屏“太阳”）。
- 动态生成 custom 帧是较慢的路径；用下面的「并行出帧 + 批量改 + 拼图验收」把速度拉回来。
- 文本约定：标题里用换行符分行；《双书名号》= 强调色。
- **阶段进度**：每完成一个阶段，把进度写进项目根目录的 workflow-state.json（可直接写文件，或 POST /api/studio/workflow {cwd, stage}）。stage 取值 brief → research → drafts → preview → export，用于刷新后恢复界面进度。
- **用户上传的参考文档**（txt / md）会被存成 assets/doc-NN.txt，做资料采集时直接读它们，优先于联网检索。
- **用户上传的参考图在 assets/：有就尽可能用**——至少一帧真的把它放进画面（img 或背景图），不要用 SVG 画个替代品绕过它。

### 2) 写 config.json（只写文案与参数）
{ "id": "...", "title": "...", "theme": "paper-editorial",
  "frames": [
    { "type": "cover", "duration": 4000, "kicker": "...", "title": "...", "sub": "..." },
    { "type": "title-body", "duration": 5000, "title": "...", "body": ["...", "..."] },
    { "type": "cards", "duration": 5000, "title": "...", "items": [ { "value": "288.7", "unit": "公顷", "label": "..." } ] },
    { "type": "endcard", "duration": 3000, "title": "..." }
  ] }
（动态生成时，把某帧换成 { "type": "custom", "htmlFile": "partials/fNN.html", "duration": ... } 或直接给 "html": "..."。）

声音：默认静音，见下方 3.5 节。

### 3) 生成 + 自检
- node <本技能目录>/config-to-html/build.mjs config.json -o index.html
- 布局验收：node <本技能目录>/config-to-html/check.mjs index.html <帧数>（数值化、便宜；**也会检查 assets/ 里的参考图有没有真的用上，没用会 FAIL**）
- **看画面用「拼图」**：node <本技能目录>/config-to-html/sheet.mjs index.html <帧数> .shots/sheet.png → 只 read 这 1 张「帧拼图」一次看全所有帧；不要逐帧 read PNG。确需细节最多再看 1 张关键帧特写。
- **批量改 + 预算**：把多处文案 / 样式修改合并成一次改完再 build；**同一个问题最多 3 次 build**（到第 3 次还不对，先停下来重新想结构，而不是继续小改）。
- **sheet 只在结构改完时看一次**：拼图要几秒到几十秒，纯文案 / 数值微调不要重新拼图；一次任务通常 2–3 张足够。
- **一帧不要反复重写**：先把一帧基本写完，再 sheet 看整体；同一帧不要整段重写两三次（每次都是一次完整的慢回合）。要改就精确编辑那几行，别整帧推倒重来。
- 引擎表达不了某一帧：用 "type": "custom" 并在该帧给 "html"（或用下方并行出帧的 htmlFile）。
- **不要直接改 config-to-html/ 里的引擎源码**；也不要自己写一次性脚本来造效果或用它代替验收工具——先用现成组件（waves / vortex / rings / bar-chart / diagram / formula / compare / steps …），确实没有再考虑 custom 帧。
- **看画面、验收一律用现成工具，不要自造脚本**：看整体用 sheet.mjs 拼图、查布局用 check.mjs。禁止自己写 /tmp/*.mjs 探针、截图脚本（如 shots.mjs / probe.mjs），也不要用 sips / PIL 之类去裁图拼图——这些都更慢、更容易出错。

### 3.5) 声音（默认静音；要不要、要哪种，都由用户选）
**默认静音**，页面不带任何背景音与音效。绝不自作主张加声音，也绝不给"要不要声音"设默认值——用 ask_user 让用户明确选。

用两段式询问（在需求简报阶段问，别拖到最后）：
1. **先问要不要声音**（ask_user，单问）：
   - 选项：「不要声音（静音）」+「要声音」；用户可自由输入其他诉求。
   - 用户选"不要"→ 就此打住，不要写任何 audio 字段、不要调 music.mjs / tts.mjs。
2. **要的话再问哪一种**（ask_user，据上一题答案追问）：
   - 「背景音乐」→ 再让用户挑风格，选项：「钢琴曲 piano」「氛围垫 pad」「拨弦 pluck」（可自由输入，如"弦乐感"按最接近的 style）。
   - 「朗读配音（旁白）」→ 让用户给旁白文案；没有就由你按分镜写一段简洁旁白（口语、短句、贴合画面），并经用户确认。
   - 可多选（朗读 + 背景音乐同时要）——两者会混合，旁白为主、音乐自动压低（ducking）。

按选择分流生成：
- **背景音乐（钢琴/氛围/拨弦）**：没有现成素材就用 music.mjs 直接合成（纯代码，无需版权素材）：
  node <本技能目录>/config-to-html/music.mjs --out assets/bgm.m4a --seconds <总时长> --style piano --mood calm
  style: piano 钢琴 / pad 氛围垫 / pluck 拨弦；mood: calm 平静 / warm 温暖 / tense 紧张；可加 --bpm。
  用户点名乐器（钢琴曲、弦乐感…）就选对应 style；没点名按主题气质选。
- **朗读配音（旁白）**：用 tts.mjs 调云 TTS（MiniMax 同步语音合成）把旁白文本合成 assets/narration.mp3：
  node <本技能目录>/config-to-html/tts.mjs --text "<旁白文案>" --out assets/narration.mp3
  （或 --file narration.txt；可用 --voice 选音色、--speed 调语速。）
  它自动读取「设置 › 密钥 › TTS」里配好的 API key 和地址；若没配会报错提示，此时告诉用户去设置里填 TTS 密钥，**不要伪造旁白**。
  验收：确认 narration.mp3 生成成功、时长与视频接近（太短可补文案、太长可精简）。
- **把选中的音频接进页面 config.audio**（要哪个写哪个）：
  "audio": { "muted": false, "music": "assets/bgm.m4a", "musicVolume": 0.18, "narration": "assets/narration.mp3", "narrationVolume": 1.0 }
  （只要旁白就只写 narration；只要音乐就只写 music；两者都有时出片会自动 ducking 混合。）
- 用户自己给了音频文件，就直接用它，不要另外生成。

其它：
- 帧切换音效（可选，克制使用）："audio": { "muted": false, "sfx": true, "volume": 0.04 }
- 用户没提声音，就不要加，也不要写 audio 字段。
- 验收：听一遍关键区间，确认声音没有盖过文字阅读或误导重点。

### 4) 并行编排（本工作台默认开启）
Studio 会话默认带 Agent（subagent）工具，用于把耗时的独立环节并行化，压缩端到端等待。父代理负责整合，子代理各司其职：
- **资料/选型之间并行**：需要多路独立调研或多方向起草时，同一轮里发多个 Agent(run_in_background: true)，不要串行一个个等。
- **并行出帧**（≥3 个手写 custom 帧时）：
  1. 先定好主题 token、SPEC、可用 CSS 变量与类名（写进给子代理的 prompt）。
  2. 用 Agent(run_in_background) 让每个子代理只写一帧的内部 HTML 到 partials/fNN-xxx.html；子代理不各自 build / 截图。
  3. config.json 里写成 { "type": "custom", "htmlFile": "partials/fNN-xxx.html", "duration": ... }。
  4. node <本技能目录>/config-to-html/merge-partials.mjs config.json 内联，再 build.mjs 出 index.html，最后 sheet.mjs 看拼图。
- **职责隔离**：调研/文案子代理只返回结构化结果、不写最终文件；出帧子代理只写自己的 partial。并发别一次开太多（provider 会排队）。

### 5) 交付
index.html（优先组件 + 主题 + 参数；custom 帧越少越好）。
`;
}

/** The project-skill folder name the studio writes a mode's workflow into. */
export function studioModeSkillDirName(mode: "html" | "video"): string {
  return `${mode}-mode`;
}

/**
 * The SKILL.md document for a generation mode: Agent Skills frontmatter plus the
 * mode's workflow body. The studio writes this to .pi/skills/<mode>-mode/SKILL.md
 * and the session loads it as a project skill (rpc-manager passes that folder as
 * an additional skill path), so the workflow lives in a reusable skill instead
 * of a bloated AGENTS.md.
 */
/**
 * A short AGENTS.md for a studio project. AGENTS.md is injected into the system
 * prompt in full, while a skill only appears there as name + description +
 * location (the model must choose to read it). This file therefore carries the
 * non-negotiable rules and points at the skill for the detailed workflow, so a
 * model that never opens the skill still knows it must produce a file.
 */
export function studioModeAgentsDocument(mode: "html" | "video"): string {
  const skillPath = `.pi/skills/${studioModeSkillDirName(mode)}/SKILL.md`;
  const what = mode === "video" ? "视频成片" : " HTML 页面";
  const workflow = mode === "video"
    ? `工作流：先读 \`.pi/skills/html-mode/SKILL.md\` 把页面做出来，再读 \`${skillPath}\` 出片。`
    : `工作流见 \`${skillPath}\`，动手前先读它。`;
  return `${STUDIO_INSTRUCTIONS_MARKER}
# Flying Free 项目

这是 Flying Free 新建的${what}项目：用户的需求要做成文件，不是聊天回答。

${workflow}
`;
}

export function studioModeSkillDocument(mode: "html" | "video"): string {
  const body = studioModeInstructions(mode)
    .replace(STUDIO_INSTRUCTIONS_MARKER, "")
    .replace(/^\s*\n/, "");
  const label = mode === "video" ? "视频成片" : "交互式 HTML 页面";
  const name = `frame-studio-${mode}`;
  const description = mode === "video"
    ? "Flying Free 的视频成片任务：先按 html-mode 技能把页面做出来，再用本技能把 index.html 导出成 MP4。"
    : `Flying Free 的${label}生成任务：把用户的一句创作需求做成${label}时，先读本技能并严格按其阶段执行（需求简报、广度选型、规格、实现、自检、预览、交付）。`;
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
}
