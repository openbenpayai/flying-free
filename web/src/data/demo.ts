/**
 * 原型演示数据（`flying-free-new/studio-prototype/demo-data.js` 的 TS 移植）。
 *
 * 只有**后端还没有对应接口**的面板用这些数据：资料 / 选稿 / 文件 / 原始数据 / 导出进度 /
 * 设置 / 工作目录选择器。会话链路（对话流、发消息、停止、选择卡）走真实 SSE，不在这里。
 */

export interface DemoProject {
  id: string;
  title: string;
  sub: string;
  time: string;
  running?: boolean;
  active?: boolean;
  tag?: string;
}

export interface DemoFact {
  claim: string;
  source?: string;
}

export interface DemoLane {
  id: string;
  title: string;
  status: "running" | "done" | "failed";
  summary?: string;
  facts?: DemoFact[];
}

export interface DemoResearch {
  lanes: DemoLane[];
  cautions: string[];
}

export interface DemoVersion {
  id: string;
  letter: string;
  name: string;
  tags: string[];
  recommended: boolean;
  reason: string;
  dims: Record<string, string>;
}

export interface DemoDraftsMeta {
  title: string;
  dimensions: string[];
  versions: DemoVersion[];
}

export type FileKind = "page" | "video" | "image" | "dir" | "script" | "other";

export interface DemoFile {
  name: string;
  size: string;
  kind: FileKind;
  indent?: number;
  children?: DemoFile[];
}

export interface DemoFsNode {
  parent: string | null;
  dirs: { name: string; note?: string; project?: boolean }[];
}

export interface DemoTheme {
  id: string;
  name: string;
  scheme: "light" | "dark" | null;
}

export interface DemoModel {
  id: string;
  name: string;
  provider: string;
  enabled: boolean;
  contextWindow: number;
  baseUrl: string;
  capabilities: string[];
  cost: { input: string; output: string; cacheRead: string; cacheWrite: string };
  thinking: "off" | "on" | "adaptive";
}

export interface DemoAgent {
  id: string;
  name: string;
  desc: string;
  enabled: boolean;
  model: string;
  prompt: string;
}

export interface DemoPlugin {
  id: string;
  name: string;
  desc: string;
  enabled: boolean;
  version: string;
  source: string;
  config: string;
}

export interface DemoKeyProvider {
  name: string;
  url: string;
  fmt: string;
}

export interface DemoKey {
  title: string;
  set: boolean;
  hint: string;
  url: string;
  urlPlaceholder: string;
  providersLabel: string;
  providersHint: string;
  providers: DemoKeyProvider[];
}

export const demoProjects: DemoProject[] = [
  { id: "p1", title: "咖啡新品上市页", sub: "互动 HTML · 含 3 个版本", time: "刚刚", running: true, active: true },
  { id: "p2", title: "城市慢跑路线地图", sub: "已导出 MP4", time: "2 小时前", tag: "MP4" },
  { id: "p3", title: "季度产品发布会邀请函", sub: "互动 HTML", time: "昨天" },
  { id: "p4", title: "读书会报名落地页", sub: "互动 HTML", time: "3 天前" },
  { id: "p5", title: "年度报告数据故事", sub: "已导出 MP4", time: "上周", tag: "MP4" },
];

/** 三个方向的草稿：同一份内容的不同视觉处理。预览窗、草稿卡和成品卡直接用 iframe 渲染。 */
export const demoDrafts: Record<string, string> = {
  a: `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,"PingFang SC",sans-serif;color:#1b1a17;background:#f6efe6}
.wrap{display:grid;grid-template-columns:1.05fr .95fr;height:100vh}
.left{padding:56px 48px;display:flex;flex-direction:column;justify-content:center}
.tag{display:inline-block;font-size:12px;letter-spacing:.18em;color:#8a5a2b;border:1px solid #d8b98c;border-radius:99px;padding:4px 12px;align-self:flex-start}
h1{font-size:52px;line-height:1.1;margin:20px 0 14px;letter-spacing:-.02em}
p{font-size:15px;line-height:1.8;color:#5c5346;max-width:30ch}
.cta{margin-top:28px;display:flex;gap:12px;align-items:center}
.btn{background:#2b2118;color:#fff;padding:13px 26px;border-radius:99px;font-size:14px}
.ghost{font-size:13px;color:#8a5a2b}
.right{position:relative;background:linear-gradient(150deg,#3a2a1c,#6b4526)}
.cup{position:absolute;left:50%;top:50%;width:220px;height:220px;transform:translate(-50%,-50%);border-radius:50%;background:radial-gradient(circle at 35% 30%,#f3d9b4,#b97c3f 62%,#6b3f1c)}
.cup::after{content:"";position:absolute;inset:26px;border-radius:50%;border:3px solid rgba(255,255,255,.35)}
.pill{position:absolute;bottom:38px;left:38px;background:rgba(255,255,255,.92);border-radius:14px;padding:12px 16px;font-size:13px}
.pill b{display:block;font-size:17px}
</style></head><body><div class="wrap">
<div class="left"><span class="tag">NEW · 春季限定</span>
<h1>把春天<br>装进一杯里</h1>
<p>桂花燕麦拿铁，3 月 20 日上市。前 100 名到店免费试饮。</p>
<div class="cta"><span class="btn">预约试饮</span><span class="ghost">查看门店 →</span></div></div>
<div class="right"><div class="cup"></div><div class="pill"><b>¥ 32</b>中杯 · 冷热皆可</div></div>
</div></body></html>`,

  b: `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,"PingFang SC",sans-serif;background:#0d0f14;color:#eef1f6;overflow:hidden}
.hero{position:relative;height:100vh;display:flex;align-items:center;padding:0 56px}
.glow{position:absolute;right:-10%;top:-20%;width:70vh;height:70vh;border-radius:50%;background:radial-gradient(circle,#2f6bff55,transparent 62%)}
.grid{position:absolute;inset:0;background-image:linear-gradient(#ffffff0d 1px,transparent 1px),linear-gradient(90deg,#ffffff0d 1px,transparent 1px);background-size:46px 46px}
.box{position:relative;max-width:560px}
.kicker{font-size:12px;letter-spacing:.24em;color:#7aa5ff}
h1{font-size:58px;line-height:1.06;margin:18px 0 16px;letter-spacing:-.03em}
p{font-size:15px;line-height:1.8;color:#9aa6bd}
.bar{margin-top:30px;display:flex;gap:10px}
.btn{background:#2f6bff;color:#fff;padding:13px 26px;border-radius:12px;font-size:14px;font-weight:600}
.line{background:#ffffff14;padding:13px 22px;border-radius:12px;font-size:14px}
.chip{position:absolute;right:56px;bottom:46px;display:flex;gap:8px}
.chip span{font-size:12px;padding:6px 12px;border-radius:99px;background:#ffffff12;color:#c7d2e6}
</style></head><body>
<div class="hero"><div class="grid"></div><div class="glow"></div>
<div class="box"><div class="kicker">NEW · 春季限定</div>
<h1>把春天<br>装进一杯里</h1>
<p>桂花燕麦拿铁，3 月 20 日上市。前 100 名到店免费试饮。</p>
<div class="bar"><span class="btn">预约试饮</span><span class="line">查看门店</span></div></div>
<div class="chip"><span>冷热皆可</span><span>¥32 起</span><span>3.20 上线</span></div>
</div></body></html>`,

  c: `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,"PingFang SC",sans-serif;background:#eef4ec;color:#1c2a22}
.page{height:100vh;display:grid;grid-template-rows:auto 1fr auto;padding:30px 44px;gap:22px}
.top{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#4f6a58}
.top b{font-size:15px;color:#1c2a22}
.mid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;align-items:stretch}
.card{background:#fff;border-radius:20px;padding:20px;display:flex;flex-direction:column;justify-content:space-between;border:1px solid #d7e6d6}
.card .n{font-size:12px;color:#6b8a76}
.card h2{font-size:26px;letter-spacing:-.02em;margin-top:8px}
.card p{font-size:13px;line-height:1.7;color:#56705f}
.card .go{margin-top:14px;font-size:13px;color:#1e6559;font-weight:600}
.card.hi{background:#1e6559;color:#fff;border-color:#1e6559}
.card.hi .n,.card.hi p{color:#cfe6dc}
.card.hi .go{color:#fff}
.bot{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#4f6a58}
.bot .cta{background:#1c2a22;color:#fff;padding:12px 24px;border-radius:99px}
</style></head><body><div class="page">
<div class="top"><b>把春天装进一杯里</b><span>春季限定 · 3.20</span></div>
<div class="mid">
<div class="card"><div><div class="n">01 / 风味</div><h2>桂花</h2><p>金桂花瓣慢熬成糖浆，开盖先闻到香气。</p></div><div class="go">了解 →</div></div>
<div class="card hi"><div><div class="n">02 / 主推</div><h2>燕麦拿铁</h2><p>桂花糖浆 + 燕麦奶 + 浓缩，3 月 20 日上市。</p></div><div class="go">预约试饮 →</div></div>
<div class="card"><div><div class="n">03 / 门店</div><h2>12 城</h2><p>前 100 名到店免费试饮，线上可查门店。</p></div><div class="go">查看 →</div></div>
</div>
<div class="bot"><span>© 2025 春季限定</span><span class="cta">立即预约</span></div>
</div></body></html>`,
};

export const demoResearch: DemoResearch = {
  lanes: [
    {
      id: "l1",
      title: "竞品落地页结构",
      status: "done",
      summary:
        "头部 5 个咖啡品牌新品页，普遍用「主视觉 + 3 个卖点 + 预约 CTA」三段式，首屏停留时长更长的版本都把价格放进了首屏。",
      facts: [
        { claim: "8/10 的新品页把价格与上市日期放在首屏", source: "https://example.com/a" },
        { claim: "预约类 CTA 的点击率高于「了解更多」约 1.6 倍", source: "https://example.com/b" },
        { claim: "移动端首屏文字量控制在 40 字以内更易读完", source: "https://example.com/c" },
      ],
    },
    {
      id: "l2",
      title: "用户决策因素",
      status: "done",
      summary: "访谈与社媒讨论中，价格、甜度可调、是否含乳糖是三大高频问题，其中「甜度可调」在差评里出现最多。",
      facts: [
        { claim: "甜度可调被提及 1,204 次，居讨论首位", source: "https://example.com/d" },
        { claim: "含乳糖/植物奶标注影响 37% 的购买决定", source: "https://example.com/e" },
      ],
    },
    {
      id: "l3",
      title: "视觉与配色参考",
      status: "running",
      summary: "正在整理 2025 春季饮品页的配色与字体趋势，暖色背景 + 高对比标题的组合占多数。",
      facts: [{ claim: "暖米色背景占比 46%，冷色深底占 21%", source: "https://example.com/f" }],
    },
  ],
  cautions: [
    "「前 100 名免费试饮」为活动文案占位，需与运营确认名额与有效期后再上线。",
    "价格 ¥32 为示例数据，上市前请核对门店实际定价。",
  ],
};

export const demoDraftsMeta: DemoDraftsMeta = {
  title: "选一个方向",
  dimensions: ["首屏", "转化路径", "适配"],
  versions: [
    {
      id: "a",
      letter: "A",
      name: "暖调叙事",
      tags: ["暖色", "大图", "故事感"],
      recommended: true,
      reason: "图文左右分栏，视线从标题自然落到价格与 CTA；暖色调与春季限定主题最贴。",
      dims: {
        首屏: "标题 + 价格 + 预约按钮一屏可见",
        转化路径: "单按钮，预约一步完成",
        适配: "桌面优秀，移动端需重排",
      },
    },
    {
      id: "b",
      letter: "B",
      name: "深色科技感",
      tags: ["深色", "网格", "强对比"],
      recommended: false,
      reason: "深色高对比，视觉冲击强；但与饮品温暖主题略有距离，更适合数码类主题。",
      dims: {
        首屏: "标题 + 特性标签，信息密度高",
        转化路径: "双按钮，主次分明",
        适配: "响应式友好，移动端完整",
      },
    },
    {
      id: "c",
      letter: "C",
      name: "卡片信息流",
      tags: ["卡片", "结构化", "易扫读"],
      recommended: false,
      reason: "三卡片把卖点拆开，适合信息量大的场景；首屏缺少大图，氛围感弱一些。",
      dims: {
        首屏: "三个卖点并列，扫读效率高",
        转化路径: "多入口，适合多门店/多sku",
        适配: "天然响应式，移动端最佳",
      },
    },
  ],
};

export const demoFiles: DemoFile[] = [
  { name: "index.html", size: "14.2 KB", kind: "page" },
  { name: "index.mp4", size: "8.4 MB", kind: "video" },
  { name: "brief.json", size: "1.1 KB", kind: "other" },
  { name: "drafts.json", size: "3.6 KB", kind: "other" },
  { name: "research.json", size: "5.2 KB", kind: "other" },
  { name: "workflow-state.json", size: "0.4 KB", kind: "other" },
  {
    name: "assets/",
    size: "",
    kind: "dir",
    children: [
      { name: "hero-cup.png", size: "1.8 MB", kind: "image", indent: 1 },
      { name: "logo.svg", size: "12 KB", kind: "image", indent: 1 },
    ],
  },
  {
    name: "scripts/",
    size: "",
    kind: "dir",
    children: [
      { name: "render.mjs", size: "4.1 KB", kind: "script", indent: 1 },
      { name: "frames.json", size: "2.2 KB", kind: "other", indent: 1 },
    ],
  },
];

export const demoRaw: Record<string, string> = {
  "workflow-state.json": `{
  "stage": "drafts",
  "completed": ["brief", "research"],
  "updatedAt": "2025-03-12T09:41:22.000Z"
}`,
  "brief.json": `{
  "goal": "咖啡新品上市页，引导预约试饮",
  "audience": "22-35 岁城市白领，春季限定",
  "must": ["首屏可见价格与上市日期", "预约 CTA", "门店查询入口"],
  "tone": "温暖、克制、有质感",
  "constraints": ["单页", "无外部依赖", "移动端可用"]
}`,
  "research.json": `{
  "lanes": 3,
  "facts": 6,
  "cautions": 2,
  "sources": ["example.com/a", "example.com/b", "…"]
}`,
  "drafts.json": `{
  "comparisonDimensions": ["首屏", "转化路径", "适配"],
  "versions": [
    { "id": "a", "name": "暖调叙事", "recommended": true },
    { "id": "b", "name": "深色科技感" },
    { "id": "c", "name": "卡片信息流" }
  ],
  "selected": null
}`,
  "config.json": `{
  "fps": 30,
  "width": 1280,
  "height": 720,
  "duration": 6
}`,
};

/** 工作目录选择器的假文件系统。键是绝对路径；project 标出该目录下的 studio 项目。 */
export const demoFs: Record<string, DemoFsNode> = {
  "/Users/wangruoxing": {
    parent: "/Users",
    dirs: [
      { name: "code", note: "12 项" },
      { name: "Documents", note: "8 项" },
      { name: "Downloads", note: "34 项" },
      { name: "Pictures", note: "5 项" },
    ],
  },
  "/Users": {
    parent: "/",
    dirs: [
      { name: "Shared", note: "3 项" },
      { name: "wangruoxing", note: "4 项" },
    ],
  },
  "/": {
    parent: null,
    dirs: [
      { name: "Applications", note: "61 项" },
      { name: "Library", note: "— " },
      { name: "System", note: "— " },
      { name: "Users", note: "2 项" },
      { name: "Volumes", note: "— " },
      { name: "bin", note: "— " },
      { name: "etc", note: "— " },
      { name: "tmp", note: "— " },
    ],
  },
  "/Users/wangruoxing/code": {
    parent: "/Users/wangruoxing",
    dirs: [
      { name: "flying-free", note: "代码仓库", project: false },
      { name: "flying-free-projects", note: "5 个项目", project: true },
      { name: "notes", note: "3 项" },
      { name: "playground", note: "9 项" },
    ],
  },
  "/Users/wangruoxing/code/flying-free-projects": {
    parent: "/Users/wangruoxing/code",
    dirs: [
      { name: "flying-free-0312-4f2a", note: "咖啡新品上市页", project: true },
      { name: "flying-free-0311-9c7d", note: "城市慢跑路线地图", project: true },
      { name: "flying-free-0310-1b6e", note: "季度产品发布会邀请函", project: true },
      { name: "flying-free-0308-7a3c", note: "读书会报名落地页", project: true },
      { name: "flying-free-0302-5e91", note: "年度报告数据故事", project: true },
    ],
  },
  "/Users/wangruoxing/Documents": { parent: "/Users/wangruoxing", dirs: [] },
  "/Users/wangruoxing/Downloads": { parent: "/Users/wangruoxing", dirs: [] },
  "/Users/wangruoxing/Pictures": { parent: "/Users/wangruoxing", dirs: [] },
};

export const demoThemes: DemoTheme[] = [
  { id: "auto", name: "跟随系统", scheme: null },
  { id: "light", name: "浅色", scheme: "light" },
  { id: "mist", name: "雾青", scheme: "light" },
  { id: "lilac", name: "丁香", scheme: "light" },
  { id: "sand", name: "暖沙", scheme: "light" },
  { id: "rose", name: "蔷薇", scheme: "light" },
  { id: "dark", name: "深色", scheme: "dark" },
  { id: "pine", name: "松夜", scheme: "dark" },
  { id: "dusk", name: "暮紫", scheme: "dark" },
  { id: "ember", name: "余烬", scheme: "dark" },
  { id: "slate", name: "岩蓝", scheme: "dark" },
  { id: "contrast-light", name: "高对比浅色", scheme: "light" },
  { id: "contrast-dark", name: "高对比深色", scheme: "dark" },
  { id: "zenburn", name: "Zenburn", scheme: "dark" },
];

export const demoBuiltinTools: { name: string; on: boolean }[] = [
  { name: "read", on: true },
  { name: "write", on: true },
  { name: "edit", on: true },
  { name: "bash", on: true },
  { name: "grep", on: true },
  { name: "glob", on: true },
  { name: "web_search", on: true },
  { name: "web_fetch", on: true },
  { name: "subagent", on: true },
  { name: "todo_write", on: true },
  { name: "ask_user", on: false },
  { name: "skill", on: false },
];

export const demoModels: DemoModel[] = [
  {
    id: "minimax-m4-max",
    name: "MiniMax-M4-Max",
    provider: "minimax",
    enabled: true,
    contextWindow: 1000000,
    baseUrl: "https://api.minimaxi.com/v1",
    capabilities: ["工具调用", "视觉", "思考"],
    cost: { input: "0.60", output: "2.40", cacheRead: "0.06", cacheWrite: "0.375" },
    thinking: "adaptive",
  },
  {
    id: "claude-sonnet-4",
    name: "Claude Sonnet 4",
    provider: "anthropic",
    enabled: true,
    contextWindow: 200000,
    baseUrl: "https://api.anthropic.com/v1",
    capabilities: ["工具调用", "视觉", "思考"],
    cost: { input: "3.00", output: "15.00", cacheRead: "0.30", cacheWrite: "3.75" },
    thinking: "on",
  },
  {
    id: "gpt-5",
    name: "GPT-5",
    provider: "openai",
    enabled: true,
    contextWindow: 400000,
    baseUrl: "https://api.openai.com/v1",
    capabilities: ["工具调用", "视觉"],
    cost: { input: "1.25", output: "10.00", cacheRead: "0.125", cacheWrite: "0.00" },
    thinking: "off",
  },
  {
    id: "deepseek-v3",
    name: "DeepSeek V3",
    provider: "deepseek",
    enabled: false,
    contextWindow: 128000,
    baseUrl: "https://api.deepseek.com/v1",
    capabilities: ["工具调用"],
    cost: { input: "0.27", output: "1.10", cacheRead: "0.07", cacheWrite: "0.00" },
    thinking: "off",
  },
];

export const demoAgents: DemoAgent[] = [
  {
    id: "researcher",
    name: "researcher",
    desc: "并行采集资料，只返回结构化结论",
    enabled: true,
    model: "MiniMax-M4-Max",
    prompt:
      "你是资料研究员。针对给定主题，从多个角度并行检索，输出带来源的结构化结论。\n\n- 每条结论必须能追溯到来源\n- 存疑的信息单独列出，不要混入结论\n- 不要写代码，只做调研",
  },
  {
    id: "designer",
    name: "designer",
    desc: "产出 HTML 草稿与视觉方案",
    enabled: true,
    model: "Claude Sonnet 4",
    prompt:
      "你是视觉设计师。根据创作简报产出可预览的 HTML 草稿。\n\n- 单文件、无外部依赖\n- 首屏必须承载核心信息与主要操作\n- 同时给出桌面与移动端的处理",
  },
  {
    id: "reviewer",
    name: "reviewer",
    desc: "逐帧检查成片并提出修改意见",
    enabled: false,
    model: "GPT-5",
    prompt: "你是成片审校。逐帧检查导出的视频，列出需要修改的具体帧与问题。",
  },
];

export const demoPlugins: DemoPlugin[] = [
  {
    id: "tts",
    name: "tts",
    desc: "视频朗读：把旁白合成为语音并混入成片",
    enabled: true,
    version: "1.2.0",
    source: "内置",
    config: '{\n  "voice": "female-chengshu",\n  "speed": 1.0,\n  "format": "mp3"\n}',
  },
  {
    id: "web-search",
    name: "web-search",
    desc: "联网搜索：资料采集阶段可用的检索工具",
    enabled: true,
    version: "1.0.4",
    source: "内置",
    config: '{\n  "maxResults": 8,\n  "timeout": 15000\n}',
  },
  {
    id: "screenshot",
    name: "screenshot",
    desc: "截帧：把页面按帧导出为图片序列",
    enabled: false,
    version: "0.9.1",
    source: "本地",
    config: '{\n  "deviceScaleFactor": 2,\n  "waitForFonts": true\n}',
  },
];

export const demoKeys: Record<"tts" | "search", DemoKey> = {
  tts: {
    title: "TTS（视频朗读）",
    set: true,
    hint: "3f9a",
    url: "https://api.minimax.cn/v1/t2a_v2",
    urlPlaceholder: "例如 https://api.minimax.cn/v1/t2a_v2",
    providersLabel: "常用 TTS 服务",
    providersHint: "点击地址可填入上方「地址」框，程序按地址域名自动识别厂商与协议。密钥格式见各项标注。",
    providers: [
      { name: "MiniMax（国内）", url: "https://api.minimax.cn/v1/t2a_v2", fmt: "API Key" },
      {
        name: "阿里云 CosyVoice（百炼）",
        url: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
        fmt: "DashScope API Key",
      },
      { name: "火山引擎（豆包）", url: "https://openspeech.bytedance.com/api/v1/tts", fmt: "appid:token" },
      { name: "腾讯云", url: "https://tts.tencentcloudapi.com", fmt: "SecretId:SecretKey" },
    ],
  },
  search: {
    title: "联网搜索",
    set: false,
    hint: "",
    url: "",
    urlPlaceholder: "例如 https://api.bocha.cn/v1/web-search",
    providersLabel: "常用联网搜索服务",
    providersHint: "点击地址可填入上方「地址」框，程序按地址域名自动识别服务商。密钥格式见各项标注。",
    providers: [
      { name: "博查 Bocha（国内）", url: "https://api.bocha.cn/v1/web-search", fmt: "API Key" },
      { name: "Tavily", url: "https://api.tavily.com/search", fmt: "API Key" },
      { name: "Serper（Google）", url: "https://google.serper.dev/search", fmt: "API Key" },
    ],
  },
};

/** 原型里的建议 chip（首屏）。 */
export const demoSuggestions: { icon: "spark" | "image" | "play" | "code"; title: string; text: string; prompt: string }[] = [
  {
    icon: "spark",
    title: "新品上市落地页",
    text: "首屏可见价格与上市日期，带预约按钮",
    prompt: "做一页咖啡新品上市落地页：首屏要有价格、上市日期和预约试饮按钮，整体温暖克制。",
  },
  {
    icon: "image",
    title: "产品介绍长图页",
    text: "分屏叙事 + 卖点卡片，适合发布会",
    prompt: "做一个产品介绍长图页：分屏叙事，卖点用卡片呈现，结尾有报名入口。",
  },
  {
    icon: "play",
    title: "数据故事短片",
    text: "把年报数据做成 6 秒可导出的成片",
    prompt: "把这份年度报告的关键数据做成一个 6 秒的数据故事短片，可以导出 mp4。",
  },
  {
    icon: "code",
    title: "交互原型 / 小工具",
    text: "可拖拽、可计算的单页小应用",
    prompt: "做一个可以拖拽调整预算的交互小工具，单页，不需要后端。",
  },
];

/** 成片模式：用一个深色画面模拟播放器画面（原型没有真实 mp4）。 */
export const videoFrameHtml = (): string =>
  '<!doctype html><html><head><meta charset="utf-8"><style>' +
  "*{margin:0;padding:0;box-sizing:border-box}body{background:#0b0b0c;height:100vh;display:grid;place-items:center;font-family:-apple-system,'PingFang SC',sans-serif}" +
  ".stage{position:relative;width:100%;height:100%;background:linear-gradient(150deg,#3a2a1c,#6b4526);display:grid;place-items:center}" +
  ".cup{width:26%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle at 35% 30%,#f3d9b4,#b97c3f 62%,#6b3f1c)}" +
  ".cap{position:absolute;left:6%;bottom:7%;color:#fff;font-size:26px;font-weight:600;letter-spacing:.02em}" +
  ".rec{position:absolute;right:5%;top:5%;font-size:18px;color:#fff;background:rgba(0,0,0,.45);padding:6px 14px;border-radius:99px}" +
  "</style></head><body><div class='stage'><div class='cup'></div>" +
  "<div class='cap'>桂花燕麦拿铁 · 3.20 上市</div><div class='rec'>index.mp4 · 30fps</div></div></body></html>";

/** 导出进度演示：进度百分比 → 阶段文案。 */
export const exportPhases: { at: number; label: string; step: number }[] = [
  { at: 0, label: "正在截帧 0 / 180", step: 0 },
  { at: 40, label: "正在截帧 72 / 180", step: 0 },
  { at: 55, label: "正在合成画面", step: 1 },
  { at: 78, label: "正在编码 H.264", step: 2 },
  { at: 96, label: "正在写入文件", step: 3 },
];
