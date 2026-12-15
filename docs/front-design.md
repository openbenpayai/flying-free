# flying-free 创作台前端设计（实现版）

> v0（`../flying-free-new/front-design-v0.md`）是草案；本文只写**已经落地的**，并在每节末尾标出**与 v0 的差异**和**还没做的**。
> 依据：[agent-design.md](agent-design.md)（事件协议、会话语义）、`../flying-free-new/front-design-v0.md`、`../flying-free-new/studio-prototype`（静态原型，DOM / class 的事实来源）。
> 范围：创作台 Web 界面——目录、布局、视觉系统、组件、状态与数据流、测试。不涉及生成页面本身的设计。

## 0. 一句话

前端是**原型的骨架 + 真实会话的接线**：三栏布局、视觉系统、四个演示状态全部沿用静态原型（`class` 一字不改），
会话链路（发消息 → SSE → reducer → 对话流）换成真实后端。**事件是唯一事实来源**：界面不轮询、不猜文件，服务端推什么就渲染什么。

## 1. 目录与职责

| 路径 | 职责 | 行数 |
| --- | --- | --- |
| `web/src/main.tsx` | 挂载 `<App />`，引入三份 CSS | 15 |
| `web/src/app/App.tsx` | 启动 `boot()`；装配骨架 + 浮层 + Toast | 39 |
| `web/src/shell/AppShell.tsx` | 三栏骨架（`.app`），hero / 对话流的条件渲染 | 37 |
| `web/src/shell/TopBar.tsx` | 顶栏：项目栏折叠 · 演示状态切换 · 工作目录 · 设置 · 主题 | 78 |
| `web/src/studio/sidebar/ProjectSidebar.tsx` | 项目栏：新建（dispose + boot）、列表、归档 | 101 |
| `web/src/studio/stage/StageBar.tsx` | 项目名 · 运行状态 · 阶段条 | 122 |
| `web/src/studio/chat/Transcript.tsx` | 对话流：真实 item + 演示内容 + 尾部状态行 | 382 |
| `web/src/studio/chat/MessageItem.tsx` | 用户气泡 / 助手正文（markdown + thinking）/ 提示行 | 111 |
| `web/src/studio/chat/Composer.tsx` | 输入台：发送 / 停止、两种发送按键、附件、模型选择、模板条 | 186 |
| `web/src/studio/chat/ToolCard.tsx` | 工具卡片：状态 · 参数摘要 · 耗时 · 结果摘要 · 可展开 diff | 120 |
| `web/src/studio/chat/cards/ChoiceCard.tsx` | `ask_choice` 选择卡：单选 / 多选 / 确定 / 跳过 | 80 |
| `web/src/studio/chat/Hero.tsx` | 首屏空态：问候 + 流程 + 模板库（卡片来自 `/api/bootstrap` 的 `templates`） | 53 |
| `web/src/studio/bench/Workbench.tsx` | 右侧工作台：四页签 + 原始数据抽屉 | 98 |
| `web/src/studio/bench/PreviewPane.tsx` | 预览舞台：iframe 等比缩放、页面 / 成片、逐帧、播放、「改这帧」 | 149 |
| `web/src/studio/bench/DraftsPane.tsx` | 选稿面板：方向卡、选稿、混搭输入 | 130 |
| `web/src/studio/bench/FilesPane.tsx` | 文件面板：分类筛选 + 树形列表 | 127 |
| `web/src/studio/bench/ResearchPane.tsx` | 资料面板：三路采集 + 注意事项 | 54 |
| `web/src/studio/bench/ExportBar.tsx` | 导出卡：按钮 → 进度 + 阶段 → 完成 | 90 |
| `web/src/studio/bench/ZoomModal.tsx` | 放大预览浮层（同一套舞台 + 播放器） | 139 |
| `web/src/settings/SettingsDialog.tsx` | 设置：常规 / 模型 / 子代理 / 密钥 | 647 |
| `web/src/settings/CwdPicker.tsx` | 工作目录选择器 + 首次进入引导 | 215 |
| `web/src/store/protocol.ts` | 前端侧协议类型（与服务端一一对应）+ `STAGES` | 192 |
| `web/src/store/eventReducer.ts` | 事件 → 视图状态（纯函数） | 578 |
| `web/src/store/sessionStore.ts` | 会话 store：boot / reconcile / send / abort / 选择 / compact | 290 |
| `web/src/store/sse.ts` | 一条 SSE：连接状态、帧解析、连接代数 | 114 |
| `web/src/store/api.ts` | REST 客户端，`ApiError(status)`，401 统一拦截口 | 95 |
| `web/src/store/uiStore.ts` | 界面演示状态（后端还没接口的部分） | 343 |
| `web/src/common/` | `Markdown` · `Spinner` · `icons`（265 行自绘 SVG）· `useTheme` | 347 |
| `web/src/data/demo.ts` | 原型演示数据（三份草稿 HTML、资料、文件、主题、设置） | 629 |
| `web/src/styles/` | `tokens.css`（14 套主题）· `studio.css` · `panels.css` | 4279 |

源码约 5.6k 行 TS/TSX + 4.3k 行 CSS；单文件最大 647 行（`SettingsDialog.tsx`）。

**两个 store 的分工**：`sessionStore` 是**真实会话链路**（SSE → reducer → 组件）；`uiStore` 只放**后端还没有接口**的界面状态
（演示状态、右侧页签、画布、导出进度、浮层、项目列表、目录选择器）。两者不互相 import，靠组件组合。

## 2. 布局

```text
┌──────────┬───────────────────────────────────┬──────────────────────────┐
│ 项目栏    │  项目名 · 运行状态 · 阶段条          │  画布 │ 资料 │ 选稿 │ 文件  │
│ 268px    │                                   │  404px                   │
│          │  对话流（消息 + 决策卡片）            │                          │
│ 新建      │                                   │  ┌ 预览舞台 ──────────┐   │
│          │                                   │  └────────────────────┘   │
│ 最近项目   │  ┌ 输入框 ───────────────────┐    │  ▶ ▫▫▫▫▫▫ 帧 1 / 6  改这帧 │
│          │  └────────────────────────────┘    │  导出 ▸ 进度 ▸ 取消        │
│          │                                   │  ▸ 原始数据（抽屉）         │
└──────────┴───────────────────────────────────┴──────────────────────────┘
```

| 区域 | 尺寸 | 说明 |
| --- | --- | --- |
| 顶栏 | 52px | 项目栏折叠 · 品牌 · 面包屑 · 演示状态 · 工作目录 · 设置 · 主题 |
| 项目栏 | 268px，可折叠为 0（`.is-rail-collapsed`） | 新建 + 最近项目 + 提示 |
| 中栏 | `minmax(0, 1fr)` | 阶段条 + 对话流 / hero + 输入台 |
| 工作台 | 404px（≤1240px → 360px，≤1040px → 340px） | 四页签 + 原始数据抽屉 |
| 窗口 | `100dvh`，无整页滚动 | 中栏与工作台各自内部滚动 |

响应式（`studio.css` 末尾）：

| 宽度 | 行为 |
| --- | --- |
| > 1240px | 三栏 268 / 1fr / 404 |
| ≤ 1240px | 236 / 1fr / 360；顶栏隐藏工作目录路径与面包屑 |
| ≤ 1040px | 项目栏收成 0（`visibility: hidden`）；阶段条只显示当前阶段的名字 |
| ≤ 780px | 纵向堆叠，工作台整块隐藏（`display: none`） |

### 与 v0 的差异

- 页签是 **画布 / 资料 / 选稿 / 文件**，不是 v0 §2 的 预览 / 文件 / 版本（按原型）。
- 工作台**固定宽度**，没有 v0 §11 Q1 的"可拖拽调宽、记住上次宽度"。
- ≤ 780px 直接隐藏工作台，没有 v0 §2.2 的"中栏 / 工作台两个 tab 切换"。
- 项目栏没有 v0 §4.2 的"按 今天 / 本周 / 更早 分组"和"悬停出重命名 / 删除菜单"（只有归档）。

## 3. 视觉系统

### 3.1 色彩

`web/src/styles/tokens.css` 定义 14 套主题（`auto` + 6 浅 + 7 深），全部走 CSS 变量；组件里不出现硬编码颜色
（唯二的例外是设置页 `auto` 主题色块的两处 `#ffffff` / `#1a1a1a`，用来画"跟随系统"的两个色条）。

| token | 用途 |
| --- | --- |
| `--bg` / `--bg-panel` / `--bg-hover` / `--bg-selected` | 应用底色 / 面板 / 悬停 / 选中 |
| `--border` / `--border-soft` / `--border-strong` | 常规 / 弱 / 强调描边 |
| `--text` / `--text-muted` / `--text-dim` | 主文字 / 次要 / 元信息 |
| `--accent` / `--accent-hover` / `--accent-contrast` / `--stage-tint` | 强调色（当前阶段、推荐、链接、焦点环） |
| `--user-bg` / `--assistant-bg` / `--tool-bg` | 气泡 / 助手底 / 工具卡底 |
| `--success` / `--warn` / `--danger` | 语义色（只出现在徽标、图标、进度、行内错误文字） |

### 3.2 字体、间距、圆角

- 字体：`--font-ui`（系统中文栈）、`--font-mono`（路径 / 代码 / 参数 / diff）。
- 基础 13px / 1.5；对话正文 15px / 1.7。
- 4px 基准；圆角 8 / 10 / 12 / 14；边框统一 `1px solid var(--border)`；阴影只给浮层和舞台。
- 时长、帧序号、百分比用 `font-variant-numeric: tabular-nums`。

### 3.3 动效

悬停 / 按下 120–140ms；卡片展开、抽屉、弹窗 180–240ms；播放与导出进度用定时器（900ms / 140ms）。
`prefers-reduced-motion: reduce` 时全部过渡与动画降到 0.01ms（`studio.css` 末尾）。

### 3.4 主题

`useTheme`：偏好存 `localStorage["studio:theme"]`；`auto` 按 `matchMedia("(prefers-color-scheme: dark)")` 解析；
应用时写 `html[data-theme]` 并给 `html` 加 / 去 `.dark` 类。顶栏按钮只在 **浅色 ⇄ 深色** 之间切；14 套在「设置 › 常规 › 外观」里选。

### 与 v0 的差异

- v0 §3.1 的气质是"界面中性、产物当主角"，原型实际是**带强调色的工作台**（`--accent` 默认 `#2f6bff`，
  主按钮、当前阶段、推荐徽标都用它），按原型保留。
- v0 §3.7 要 Lucide；实现是 `common/icons.tsx` 里自绘的一套线性 SVG（265 行），无图标库依赖。
- v0 §3.2 要求"组件里不允许出现 `#xxxxxx`（lint 检查）"——没有 lint，只有上面说的两处例外。

## 4. 数据流

```text
GET  /api/sessions/:id/events        唯一 server→client 流（一条 SSE）
POST /api/sessions/:id/messages      发消息（202）
POST /api/sessions/:id/abort
POST /api/sessions/:id/choices/:toolCallId
POST /api/sessions/:id/actions       compact / set_stage
GET  /api/sessions/:id               全量 transcript + revision + pendingChoices（首屏 / reset / 对账）
```

### 4.1 启动（`boot`）

```text
读 localStorage["studio:session"]
  ├─ 有 → GET /api/sessions/:id
  │        ├─ 200 → fromTranscript 建视图 → connect(SSE)                 （续上次的会话）
  │        └─ 404 → 清记录 → 走"没有"分支                                 （服务端回收了）
  └─ 没有 → POST /api/sessions → 记 localStorage → connect(SSE) → GET 快照
            └─ 快照回来：fromTranscript 重建，lastSeq 取 max(事件, 快照)
```

**先接流再拉快照**：快照负责历史，流负责增量；`seq` 幂等保证不重复。

### 4.2 事件 → 视图（`eventReducer.ts`，纯函数）

| 事件 | 视图变化 |
| --- | --- |
| `run_start` / `run_end` | `running` / `runStartedAt` / `model` / `stopReason` / `usage`；`run_end` 收尾没结束的卡片与挂起的选择 |
| `message_start` | 新建一条流式 assistant item（`streamingKey`） |
| `text_delta` / `thinking_delta` | 按 `contentIndex` 累加到 `streamingBlocks`，再按索引排序刷进 item |
| `tool_call_delta` | 只累加长度（不显示半截 JSON） |
| `message_end` | **权威内容**：就地封口流式 item；`toolCall` 登记成 `queued` 卡片；`toolResult` 覆盖 `tool_end`；`user` 替换乐观消息 |
| `tool_start` / `tool_update` / `tool_end` | 工具卡片按 `toolCallId` 聚合：running / partial / done·error |
| `choice_requested` / `choice_resolved` | 选择卡（`choices[toolCallId]`） |
| `summary` / `stage_changed` | 压缩提示 / 阶段条 |
| `skill_loaded` | 已加载技能列表（去重） |
| `retry_scheduled` / `retry_started` | 重试行 / 清除 |
| `error` | `lastError` → 内联错误行 |

**三条硬约束**：

1. **按 `seq`（信封 id）幂等**：`envelope.id <= lastSeq` 直接返回**同一个 state 引用**（不产生新对象）。
2. **`message_end` 是权威**，delta 只是流式预览——封口时整条替换，不会"正文 + 正文"重复上屏。
3. **工具事件按 `toolCallId` 聚合**，`tool_end` 先于 `tool_start` 到达也能建卡。

### 4.3 对账（`reconcile`）

`reset` 帧 / `visibilitychange` 可见 / `online` 触发；**单飞**（并发只发一次）。
`revision` 没变且已有内容 → 只同步 `running`；变了 → `fromTranscript` 整体重建，`lastSeq` 取较大者。

### 4.4 乐观发送

`send` 先 `appendOptimisticUser`（pending 上屏），POST 成功后等 SSE 的 `message_end(user)` 替换（不重复上屏）。

| POST 结果 | 处理 |
| --- | --- |
| 2xx | 等 `message_end` 替换 |
| 4xx / 5xx（明确被拒） | 丢弃乐观消息 + Toast |
| 网络层失败（`ApiError.status === 0`） | 标 `failed`（"发送结果未确认"）+ Toast，**只给手动重试，绝不自动重发** |

### 4.5 SSE（`sse.ts`）

- 首连 `?after=0` 省略；重连带 `?after=<lastEventId>`。`EventSource` 自身也会带 `Last-Event-ID`。
- 服务端首帧 `event: open`（带 `revision`）与原生 `open` 同名：靠 `data` 是否有值区分。
- **连接代数**：每次 `reconnect()` / `close()` 把 `generation++`，旧流的迟到回调一律丢弃。
- 断线：`readyState === CLOSED` → `closed` + 提示；否则 `reconnecting`（`EventSource` 自己会重连）。

### 与 v0 的差异

- v0 §6 的 `drafts_saved` / `research_updated` / `file_changed` / `export_*` 事件**服务端都还没发**，对应的选稿 / 资料 / 文件 / 导出面板仍吃演示数据（`data/demo.ts`）。
- v0 §6 的"每个会话一个 zustand store"简化成**全局一个** `sessionStore`（当前产品只有一个会话窗口）。
- v0 §9 的"15s 定时对账"只留了 `visibilitychange` / `online` / `reset` 三个触发点，没有定时器。
- v0 §9 的"mount 快照快路（localStorage）"删了（只留 session id）；"lease 续期 / 隐藏页释放流"没做。

## 5. 组件与交互

### 5.1 对话流（`Transcript`）

- **用户消息**：右对齐气泡；`pending` 变淡 + "发送中…"；`failed` 标"发送结果未确认"+「重试」。
- **助手消息**：无气泡，markdown 渲染；thinking 折叠成一行"思考过程"，默认收起；流式开始且还没有任何内容时显示"正在思考…"。
- **工具卡片**：一行 `图标 · 工具名 · 参数摘要 · 状态 · 耗时`；有 diff 预览或结果文本时可展开。
- **选择卡**：题干 + 选项（单选 radio / 多选 checkbox）+「确定」/「跳过」；已解决后收成一行"已提交：B" / "已取消"。
- **提示行**：`note` 直接显示；`summary` 显示"此处已摘要 · 前 40 字…"。
- **尾部状态行**：重试（warn）/ 错误（danger）/ 未连接后端 / 已停止 / 运行中。
- 贴底才自动滚；用户往上翻（距底 > 60px）就不打扰。

### 5.2 阶段条（`StageBar`）

五个阶段：需求 → 资料 → 选稿 → 预览 → 导出。**可点**（按原型），点了切右侧页签；点到还没开始的阶段额外提示"这一阶段还没开始"。

状态优先级（从高到低）：`running`（"正在生成"，不计时）→ 有挂起的选择（"等待选择"）→ `bootError`（"未连接后端"）→ `reconnecting`（"重连中…"）→ 演示状态。
阶段来源：真实 `stage` 优先（`stage_changed`），否则退回演示状态。

### 5.3 输入台（`Composer`）

- Enter 发送、Shift + Enter 换行；「设置 › 发送按键」切到 Ctrl/Cmd + Enter 后裸 Enter 只换行；**输入法组字中的 Enter 不发送**。
- 运行中按钮变「停止」（`POST /abort`），否则「生成」。
- `sessionId === null`（后端没连上）时「生成」禁用。
- 附件、模型选择仍是原型占位：附件只把文件名带进消息，模型按钮只切名字 + Toast。
- 外部填入文案（建议 chip / 「改这帧」/ 混搭）追加到已有内容前面并聚焦。
- 模板卡填入的示例需求走另一条通道（`uiStore.templatePrompt`）：输入框是空的、或装的还是上一个模板的文案时**替换**，用户自己写的描述不动。
- 输入框上方有一条模板：只在**还没发送**时出现（草稿态选中的那个，可取消）。发出去之后它就消失——模板已落盘到项目、对话气泡里也有标签，输入台不用重复。首次生成失败时模板选择会还回去，重试仍按模板建项目。

### 5.3.1 首屏模板库（`Hero`）

- 模板**就是技能**：卡片由 `src/agent/skills/<id>/SKILL.md` 的 frontmatter 派生（`template: true` + `title` / `summary` / `category` / `icon` / `prompt` / `canvas` / `duration-ms` / `length`），界面上不写死；加模板只加一个 `SKILL.md`。
- 首屏模板库按 `length` 分两栏：左「短视频」（`short`，单屏 5–10 秒）、右「长视频」（`long`，多幕 30–60 秒），组标题带该组时长范围；缺省按 `duration-ms ≥ 15s` 兜底。两栏共用同一个 `radiogroup`，跨组仍是单选。
- 点一张卡 = 预填示例需求 + 绑定（`studioStore.pickedTemplate`）：首次生成时随 `POST /api/projects` 落盘成 `.project.json` 的 `template` / `canvas`，模型每轮从 `<project_state>` 读到就先 `read_skill` 再出页。
- 只在**草稿态**（没有会话）可选；已有项目不出模板卡（半路换版式会前后不一致），只留一句说明。
- 画幅跟着项目走：预览外框 / 放大浮层 / 草稿缩略图按 `project.canvas` 的设计稿尺寸缩放（`common/canvas.ts` 的 `frameVars`），导出卡默认选中项目画幅。

### 5.4 工作台

- **画布**：iframe 指向项目里真实的 `index.html`，按项目画幅的设计稿尺寸（没定画幅就是 1280×720）等比缩放（`ResizeObserver`）；页面 / 成片切换；「改这帧」把"关于这一帧："填进输入框。
- **自动切页签**：选稿阶段的草稿写好 / 换了一批（`drafts.json` 变了），或 agent 让用户选方向（选择卡带 `select_draft`）时，右侧自动切到「选稿」；每个时机只切一次，用户自己切走就不再拉回来。
- **资料 / 选稿 / 文件 / 原始数据 / 导出**：全部演示数据（见 §9）。
- **导出卡**：`idle` → `busy`（每次 +4%，阶段文案随进度）→ `done`（自动切到成片）；完成后点一下切回页面。

### 5.5 浮层

- **设置**（`SettingsDialog`）：常规 / 模型 / 子代理 / 密钥四分区；Esc 与点背景关闭；主题切换是真的（写 localStorage + `data-theme`），其余是演示数据；密钥只显示末四位。
- **目录选择器**（`CwdPicker`）：假文件系统导航、面包屑、路径输入（`~` 展开）、新建目录、选择；Esc 先关新建小框再关选择器。**首次进入引导**（`cwdGateOpen`）当前没有触发方。
- **放大预览**（`ZoomModal`）：与画布共用 `uiStore` 的帧 / 播放状态；Esc、点背景、关闭按钮三种关闭方式。

### 与 v0 的差异

- v0 §4.4 的**方向对比卡、子任务条、issues 列表**都还没做：选稿对比在右侧面板（`DraftsPane`），不在对话流里。
- v0 §4.6 的**帧条**在画布上（v0 在舞台下方），没有缩略图。
- v0 §4.7 的骨架屏、Toast 只有一条（`#toast`，`uiStore` 优先于 `sessionStore`）。
- v0 §4.8 的设置是"通用 / 模型 / 密钥 / 高级"四分组；实现是 **常规 / 模型 / 子代理 / 密钥** 四分区（原型里的「插件」占位已移除）。
- v0 §4.5 的"运行中发送按钮变插话 + 已排队 N 条"没做：运行中只有「停止」，追加消息走 `followUp` 队列但界面不显示排队数。

## 6. 状态

| store | 关键字段 |
| --- | --- |
| `sessionStore` | `sessionId` · `projectDir` · `revision` · `connection` · `loading` · `bootError` · `toast` + `SessionViewState`（`items` / `tools` / `choices` / `streamingKey` / `running` / `stage` / `retry` / `lastError` / `usage` / `lastSeq` / `summary`） |
| `uiStore` | `demoState` · `tab` · `canvasMode` · `picked` / `previewDraft` · `frameIndex` / `playing` · `railCollapsed` · `title` · `exportPhase` / `exportProgress` · `modalOpen` · `settingsOpen` / `settingsTab` · `pickerOpen` / `pickerPath` / `workCwd` / `fs` · `rawOpen` / `rawFile` · `fileFilter` · `enterSend` · 三个开关 · `locale` · `projects` · `toast` · `draftPrompt` · `templatePrompt` |

- 组件用 **selector 精确订阅**；流式状态放在 React 之外（reducer 直接改 store），只在渲染时读。
- `sessionId` 存 `localStorage["studio:session"]`：刷新页面接着同一个会话；被回收（404）自动新建。
- 主题存 `localStorage["studio:theme"]`。

## 7. 与服务端协议的对应

前端**不 import 服务端类型**（前端是独立 bundle，跨 tsconfig 引用会把 Node 类型带进来）：
`web/src/store/protocol.ts` 手写一份与 `src/agent/events.ts`、`src/agent/types.ts` 一一对应的类型，升级协议时两边一起改（服务端是权威）。

`STAGES` 五个 key（`brief` / `directions` / `generate` / `revise` / `deliver`）与状态机 `src/studio/workflow.ts` 的 `STAGES` 一致（`generate` 是 v0 的名字，原 `research` 阶段并入 `brief`，"资料"保留为页签）；每个阶段带一个 `tab`，阶段条点击时用。阶段条在 `brief` / `directions` 的停点上显示动作按钮（确认需求 / 直接给方向 / 再来一批），选稿面板在 `directions` 阶段走 `select_draft` 动作。
`spawn_subagents` 的工具卡片下渲染**子任务条**（`.subtasks` / `.subtask.is-running|is-done|is-error`）：由 `subagent_start` / `subagent_end` 事件驱动，数据在工具卡片的 `subtasks` 字段（按 index 幂等、乱序到达也能建行）。设置 › 子代理是说明 + 开关（写 `disabledTools`）。

## 8. 构建与运行

```bash
npm run dev:web                 # Vite，127.0.0.1:5173，/api 代理到 30140（SSE 不缓冲）
npm run build                   # → web/dist，由 Hono 托管（src/server/app.ts 的 serveStatic）
npm run typecheck               # 服务端 + 前端两套 tsconfig
npm test                        # test:agent（node:test） + test:web（vitest）
npm run test:web                # 只跑前端
npm run test:web:watch
```

## 9. 测试

### 9.1 框架与运行

- **Vitest + jsdom + Testing Library**（`@testing-library/react` + `user-event` + `jest-dom`）。
- 配置文件 `web/vitest.config.ts`（路径锚在 `web/`，与 `vite.config.ts` 一致）；环境补丁与清理在 `web/src/test/setup.ts`，
  构造器与假 `EventSource` / 假 `fetch` 在 `web/src/test/helpers.ts`。
- **不开 `globals`**：测试里显式 `import { test } from "vitest"`，`web/tsconfig.json` 不用注入全局类型。
- 纯逻辑测试（原 `eventReducer.test.ts`，node:test）已迁到 vitest；`npm test` = `test:agent`（node:test，167 个）+ `test:web`（vitest，277 个）。

### 9.2 测试辅助（写新测试时照抄）

```ts
// web/src/test/helpers.ts
connectSession("s1");                 // 把 sessionStore 摆成"已连接、可发消息"
setView({ items, tools, choices });    // 只改会话视图
envelope({ type: "run_start", … })     // 造一个 SSE 信封（id 自增）
userItem / assistantItem / toolItem / choiceItem / noteItem / toolCard   // 直接造 ChatItem / ToolCard
stubEventSource();                     // 假 EventSource：手动 open() / push() / reset() / ping() / fail()
stubFetch((url, init) => json({…}, 200));   // 按路径返回预设响应
json(body, status);
```

要点：

- 两个 store 都是模块级单例，`setup.ts` 的 `afterEach` 统一 `cleanup()` → 跑完残留定时器 → `resetSessionStore()` / `resetUiStore()`（`replace: true` 整体复原，含 action）。
- jsdom 缺 `ResizeObserver`、`matchMedia`，`setup.ts` 里有空实现；`fetch` 默认给一个 200 兜底。
- 组件的 `card` / `item` 多数是从 store 取的：测试里用一层 `Host` 组件订阅 store 再渲染，才能测到"服务端事件到达后界面变化"。
- **在 `act` 之外改 store**（`useSessionStore.setState(...)`）React 19 会警告并可能不重渲染——统一包一层 `act(() => …)`。
- 整棵树里设置 / 目录浮层也挂在 DOM 上（靠 CSS 显隐），`getByRole` 会撞到隐藏元素——按 `id` 取（`#prompt`、`#generateBtn`）。
- 文本被拆到多个元素里时用 `toHaveTextContent`（整体匹配），不要 `getByText` 精确匹配。

### 9.3 现有用例清单（343 个）

| 文件 | 数 | 覆盖 |
| --- | --- | --- |
| `store/uiStore.test.ts` | 27 | 演示状态切换、帧夹紧、播放到末帧停、导出到 100% 收尾、目录选择器、项目列表、Toast 定时器 |
| `store/sessionStore.test.ts` | 26 | boot（续会话 / 404 重建 / 失败）、先接流再拉快照、SSE 接线、`reset` 触发对账、对账单飞与 revision、send 乐观 / 明确被拒 / 网络不明不重发、`retryFailed`、abort / compact、选择提交与取消、dispose |
| `app/App.test.tsx` | 20 | 整棵树冒烟、boot、SSE → 界面、hero 与对话流切换、顶栏折叠 / 主题 / 设置、Toast 合并、发消息端到端、放大预览、401 拦截、全新状态草稿态、模板库点选到落盘、选完工作目录进草稿态 |
| `studio/chat/ToolCard.test.tsx` | 14 | 四种状态文案、参数摘要优先级、流式不显示半截 JSON、耗时格式、details 摘要（diff / 行数 / 字节 / 处数 / 项数）、80 字截断、展开收起、diff 染色 |
| `settings/SettingsDialog.test.tsx` | 13 | 开闭（Esc / 背景）、五分区切换、14 套主题、发送按键、开关、工具 chip、模型增删保存、密钥掩码与清除、服务商填地址 |
| `store/eventReducer.test.ts` | 13 | seq 幂等、message_end 封口、thinking 与正文分离、toolCallId 聚合、事件乱序、run_end 收尾、abort 收选择、乐观发送替换与失败标记、压缩提示与阶段、reset 重建 |
| `studio/chat/MessageItem.test.tsx` | 13 | pending / failed / 手动重试、markdown、thinking 折叠、流式占位、note / summary 提示行与「展开原文」 |
| `settings/CwdPicker.test.tsx` | 12 | 导航、面包屑、上级禁用、路径输入与 `~`、不存在的路径只提示、新建目录、选择、Esc 两级关闭、首次引导 |
| `store/sse.test.ts` | 11 | 首连 / open 帧带 revision、data 帧解析、坏 JSON、`reset`、`ping`、断线两态、`?after=` 续传、连接代数丢弃旧帧、close 后的行为 |
| `studio/stage/StageBar.test.tsx` | 14 | 五阶段与三种状态、真实阶段优先、未知阶段回退、已完成的勾、运行中状态与停止按钮（不计时）、状态优先级、重命名（prompt 取消 / 空白 / 确认）、阶段点击 |
| `studio/chat/Transcript.test.tsx` | 11 | 空态隐藏、真实 item 渲染、缺卡片不渲染、提示行、重试 / 错误 / 未连接 / 已停止 / 运行中尾部行、空转不显示"运行中…"、演示与真实共存顺序、贴底自动滚 |
| `studio/bench/FilesPane.test.tsx` | 10 | 全部 / 图片 / 文件夹 / 视频 / 页面筛选与子项规则、恢复全部、空态、点文件切画布模式、其他文件只提示、下载不冒泡 |
| `studio/bench/PreviewPane.test.tsx` | 20 | 首屏占位、页面 / 成片切换、草稿预览、版本戳换地址、「改这帧」、放大入口、无障碍名字、竖版项目的外框比例与缩放系数 |
| `store/api.test.ts` | 14 | 成功 / 空体 / 状态码 → `ApiError`、错误体 `error` 字段、非 JSON 兜底、网络层 `status 0`、401 拦截、各接口的路径与请求体、建项目带模板 / 画幅 |
| `studio/chat/Composer.test.tsx` | 27 | 未连接禁用、空文本不可发、Enter 发送并清空、Shift+Enter 换行、输入法组字、Ctrl+Enter 模式、运行中变停止、附件、草稿态首次生成、模板条与取消、带模板建项目、失败后模板还在、模型选择 |
| `studio/chat/Hero.test.tsx` | 7 | 模板卡渲染（标题 / 一句话 / 画幅 / 分类 / 时长）、点选绑定与换绑、按短视频 / 长视频分两栏并带组标题与时长范围、跨组单选、只有一类模板时只渲染一组、已有会话不出模板卡、后端没有模板时不渲染 |
| `studio/chat/cards/ChoiceCard.test.tsx` | 8 | 单选 / 多选、确定 POST 与提交中、跳过取消、提交失败回退、已解决回显与禁用、未连接不发请求 |
| `studio/bench/DraftsPane.test.tsx` | 11 | 方向卡与推荐徽标、对比维度、选稿（写回 / 阶段动作 / 失败）、「在画布预览」、混搭发送、空混搭不发、未连接提示、竖版项目的缩略图比例 |
| `studio/sidebar/ProjectSidebar.test.tsx` | 6 | 列表与当前项、切换激活、键盘操作、归档、刷新、新建项目（dispose + boot） |
| `studio/bench/ExportBar.test.tsx` | 13 | hidden、阶段与依赖校验、画幅单选（默认跟项目、手动选、换项目重置）、导出中进度与取消、完成规格与下载、失败可重试 |
| `studio/bench/Workbench.test.tsx` | 4 | 四页签显隐与 `aria-selected`、计数徽标、原始数据抽屉开合与切换文件 |

### 9.4 测试暴露出的实现问题（已记下，未修）

| # | 位置 | 现象 |
| --- | --- | --- |
| 1 | `sessionStore.boot()` | `connect()` 与快照返回之间到达的事件：`lastSeq` 保住了（不会当旧事件丢），但**那条 item 已被 `fromTranscript` 重建覆盖**，要等下一次 `reset` / 对账才补回来。用例：`快照之前到的事件：lastSeq 保住了…` |
| 2 | `sse.ts` `close()` / `connect()` | `close()` 把 `generation++` 并置 `closed`；`connect()` 固定传 `open(0)`——代数不匹配，**静默什么都不做**（连 `onStateChange` 都不调）。`sessionStore` 每次都 `new` 新实例所以现在走不到；同一实例要重连只能 `close() → connect() → reconnect()`。用例：`close 之后 connect() 开不出新连接…` |
| 3 | `StageBar` | 状态优先级里 `bootError`（"未连接后端"）压过 `reconnecting`，重连提示在启动失败后看不到。 |
| 4 | `StageBar` 阶段点击 | `setTab(item.tab)` 对五个阶段都会执行，注释只说"点还没产出的阶段用提示说明"；行为与 v0 §1.1"阶段条只读"相反（按原型保留，但真实阶段状态机接上后需要重新决定）。 |
| 5 | `CwdPicker` 假文件系统 | `demoFs` 只到 `flying-free-projects` 这一层，再往下点只提示"找不到"；目录浏览接口接上后整块替换。 |
| 6 | `Composer` / `ToolCard` | `TOOL` 名与 `MODELS` 列表是写死的占位（`MiniMax-M4-Max` / `Claude Sonnet 4` / `GPT-5` / `DeepSeek V3`），与 `run_start.model` 不联动。 |

### 9.5 待补的测试（按优先级）

**A. 接上真实后端后要补的**

- `research_updated` / `drafts_saved` / `file_changed` / `export_*` 事件进 reducer 的用例（事件类型已在 `protocol.ts` 里留好）。
- 阶段状态机接上后：阶段迁移、硬拦提示。
- 预览 iframe 换真实 URL（`/projects/:id/files/index.html?v=`）后的 postMessage 控制与 `?v=` 去重。

**B. 视觉回归**

- 现在只有 jsdom 的行为测试，**没有任何截图 / 像素回归**。14 套主题 × 三档宽度的关键屏（首屏 / 生成中 / 草稿对比 / 预览导出）建议用 Playwright 跑一遍截图对比。
- jsdom 不做布局：`ResizeObserver` 是空实现，等比缩放（`transform: scale(...)`）没有被验证。

**C. 交互细节**

- 贴底自动滚的真实布局（jsdom 尺寸都是 0，只验证了"贴底时会把 `scrollTop` 推到 `scrollHeight`"）。
- `prefers-reduced-motion` 下的行为。
- 输入框自动增高（52–200px）。

**D. 端到端**

- 真后端 + 真 SSE 的浏览器端到端（Playwright）：建会话 → 发消息 → 流式 → 工具卡片 → `ask_choice` → abort → 刷新续会话。
- 断网重连、`reset` 对账、`revision` 不一致的浏览器验证。

## 10. 本轮没做

- **方向对比卡 / 子任务条 / issues 列表**（v0 §4.4）——选稿对比暂时在右侧面板。
- 帧条缩略图（v0 §4.6）。
- **资料 / 选稿 / 文件 / 原始数据 / 导出进度 / 设置（除主题外）/ 工作目录 / 项目列表**仍是原型演示数据，等后端补 `research_updated` / `drafts_saved` / `file_changed` / `export_*` 事件与 projects / files / settings 接口。
- **工作台拖拽调宽**、**移动端 tab 切换**（≤780px 直接隐藏工作台）。
- **登录 / 401 跳转**（`setUnauthorizedHandler` 的口子留好了，`App` 里没注册）、**i18n**（`locale` 只在设置里切，界面文案没跟着变）。
- **附件上传**（`/api/studio/assets`）、**模型列表**（写死四个）、**斜杠命令**、**手动 compact 的 UI 入口**（`sessionStore.compact` 有，界面没接）。
- **截图 / 视觉回归测试**（见 §9.5 B）。
