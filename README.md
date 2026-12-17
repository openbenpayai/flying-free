# flying-free

**用自然语言，把知识、数据和想法变成可交互、可演示、可传播的可视化作品——需要时再导出成视频，全程在本地完成。**

你描述需求，agent 查资料、给方向、出页面；你在右侧工作台里看资料、比方向、预览画布、提修改意见，最后一键导出成片。模型完全由你自己配（任何 OpenAI 兼容端点），密钥只存在你的机器上。

![创作台主界面](docs/screenshots/01-studio.jpg)

> 截图里的项目是为 README 准备的演示数据（虚构的「周末市集」落地页），不是真实用户项目。

## 60 秒项目介绍视频

https://github.com/user-attachments/assets/05f40359-abe0-48ea-929c-a66bea774869

60 秒上手演示（1920×1080，H.264，带中文字幕提示）：先看成品效果，再从首次配置 AI 模型、新建项目并选模板开始，走完需求 → 选稿 → 生成 → 在画布预览里提修改意见 → 选画幅导出成片的完整流程。在 GitHub 上直接点播放，无需下载。

---

## 它是怎么工作的

一个项目走完五个阶段，阶段条在对话上方实时显示进度：

| 阶段 | 做什么 | 产出 |
| --- | --- | --- |
| 1 需求 `brief` | 问清需求缺口，联网查资料 | `research.json` |
| 2 选稿 `directions` | 给 2–3 个方向草稿，你选一个（或再来一批） | `drafts.json` + `drafts/*.html` |
| 3 生成 `generate` | 把选中的方向做成第一版页面 | `page.html` |
| 4 预览 `revise` | 按你的反馈逐轮修改 | `page.html` |
| 5 导出 `deliver` | 导出成片（16:9 / 9:16 / 1:1 / 4:5） | 按需求提炼的成片名命名的 mp4（`brief.json` 的 `title`，如 `年度报告.mp4`） |

阶段不是靠「读模型说了什么」推进的，而是由一个**确定性的状态机**驱动：只有工具真的跑完、你真的选了方向、导出真的成功，阶段才会往前走；当前阶段用不上的工具（比如还在聊需求就想出页）会被直接拦下并告诉模型「现在该做什么」。所以你随时能停、随时能回头改，不会出现「模型自己宣布完成了」的假进度。

界面是三栏：

- **左**：项目列表（一个项目 = 工作目录下的一个文件夹）
- **中**：对话流 + 阶段条 + 输入台（工具调用、选择卡、子任务条都在这里）
- **右**：工作台，四个页签 —— 画布（页面 / 成片预览 + 导出）、资料、选稿、文件

---

## 截图

| 资料 | 选稿 |
| --- | --- |
| ![资料面板](docs/screenshots/02-research.jpg) | ![选稿面板](docs/screenshots/03-drafts.jpg) |

| 文件 | 工作目录 |
| --- | --- |
| ![文件面板](docs/screenshots/04-files.jpg) | ![工作目录选择器](docs/screenshots/05-workdir.jpg) |

| 设置 › 常规（14 套主题） | 设置 › 模型（自配 LLM 端点） |
| --- | --- |
| ![设置 · 常规](docs/screenshots/06-settings-general.jpg) | ![设置 · 模型](docs/screenshots/07-settings-model.jpg) |

深色主题：

![深色主题](docs/screenshots/08-dark.jpg)

---

## 快速开始

### npx 直接运行（无需克隆仓库）

需要 Node ≥ 22.19。一条命令启动：从 npm 下载包、起本地服务，并自动在浏览器打开带访问令牌的地址（令牌每次启动随机生成；前端读到后存进 localStorage，再从地址栏抹掉）。

```bash
npx flying-free
# 或者装成全局命令，之后直接 flying-free
npm i -g flying-free
```

常用选项：

```bash
npx flying-free --port 30141            # 换端口（默认 30140，同环境变量 PORT）
npx flying-free --no-open               # 只起服务，不自动开浏览器
npx flying-free --project-dir ~/projects # 预设默认工作目录（同 FLYING_FREE_PROJECT_DIR）
```

`--help` 查看全部选项与环境变量。导出成片仍依赖本机工具：`ffmpeg`（含 `ffprobe`）与 Chrome / Chromium / Edge 之一（桌面版同样如此）。npx 版跑的是同一个本地服务，与桌面版共用设置和密钥（`~/.flying-free/`）。

### 桌面版（macOS，Apple Silicon）

打好的安装包是 `release/flying-free-arm64.dmg`（约 120 MB，arm64）。CI 在打 `v*` tag 时自动构建并挂到 GitHub Release；本机也可以直接打：

```bash
npm install
npm run dist:mac -- --publish never -c.mac.identity=null
```

安装：打开 dmg → 把 flying-free 拖进「应用程序」→ **首次运行前执行一次**（包是 ad-hoc 签名、未公证）：

```bash
xattr -dr com.apple.quarantine /Applications/flying-free.app
```

之后双击即可启动（应用每次启动会自动清掉自身的隔离标记）。桌面版自带 Node 运行时，不需要另装 Node。

### 本地开发

需要 Node ≥ 22.19。

```bash
npm install
npm run build && npm run server      # 单端口：http://127.0.0.1:30140
```

`npm run server` 启动时会生成访问令牌并打印带 `?token=` 的地址，**打开那个地址**（前端读到后存进 localStorage，再从地址栏抹掉）。
想固定令牌就 `FLYING_FREE_TOKEN=xxx npm run server`；`FLYING_FREE_TOKEN=`（空）关掉令牌。

或者开发时双起（前端热更新）：

```bash
npm run dev:server                    # Hono，127.0.0.1:30140
npm run dev:web                       # Vite，127.0.0.1:5173（/api 代理到 30140，SSE 不缓冲）
```

双起时同样打开终端里打印的带 `?token=` 的地址（把端口换成 5173）。要让 Electron 挂到已经在跑的服务上（`npm run electron:attach`），
两边用同一个令牌：`FLYING_FREE_TOKEN=xxx npm run dev:server` 与 `FLYING_FREE_TOKEN=xxx npm run electron:attach`。

### 第一次使用

1. **设置 › 模型 → 添加端点**：填接口地址 + 模型 id + 密钥（任何 OpenAI 兼容接口都行）。应用不预置任何厂商，模型只来自你自己配的端点。
2. **右上角「工作目录」**：选一个文件夹，所有项目的产物都生成在它下面。
3. **新建项目**，在输入台里描述你想要的页面，例如「做一页咖啡新品上市落地页，首屏要有价格和预约按钮」；或者在首屏点一个**模板**（见下）。

要带素材时点输入台左下角的「附件」：文件上传到项目的 `assets/` 目录，发送时把路径一起写进消息（对话里显示成附件卡片），agent 直接用 `read_file` 读（图片作为图片返回、文本按 UTF-8 读取；单个 ≤ 20 MB，一次最多 10 个；同名不会覆盖）。PDF 目前按文本读取，复杂排版论文的解析还在完善中。刚点「新建项目」还没发第一条消息时，附件会先留在本地，发送时随新项目一起上传。

### 模板

首屏空态（全新启动或刚点「新建项目」）显示模板库。点一张模板卡 = 把示例需求填进输入框 + **绑定**这个模板：首次生成时模板 id 与画幅写进项目的 `.project.json`，模型先读模板正文再按它的版式与画幅出页；预览、放大、选稿缩略图和导出都跟着这个画幅走。输入框上方那条模板可以随时取消；项目建好之后不能换模板（要换就新建项目）。带模板发出的那条消息，气泡上方会显示「模板 · 名称 · 画幅」标签。

模板**就是技能**，随包 12 个场景模板，在 `src/agent/skills/<id>/SKILL.md`。首屏按场景（教学 / 科研 / 数据 / 商业 / 营销 / 创意 / 生活）筛选发现，不再按长短视频分栏；场景只是帮助发现能力，不选模板也可以直接描述需求。加一个模板只要加一个目录，frontmatter 里写：

```yaml
template: true            # 出不出现在首屏模板库
length: short             # 篇幅：short 短视频（单屏 5–10 秒）/ long 长视频（多幕 30–60 秒）；不写时 ≥ 15 秒算 long，其余算 short
title: 论文解读            # 卡片标题
summary: 一句话说明         # 卡片副标题（不写就用 title）
category: 科研             # 创作场景（首屏按它筛选）
domain: research          # 领域技能 id（education / research / business …）——专业规范层，可与表现形式自由组合
format: explainer         # 表现形式（explainer / interactive / dataviz / presentation / poster / story / landing）
tags: 论文, 学术, 组会      # 标签（可选，逗号分隔）
icon: play                # spark / image / play / code
canvas: 16:9              # 默认画幅：16:9 / 9:16 / 1:1 / 4:5（写错会被滤掉，不进模板库）
duration-ms: 90000        # 建议时长（可选），显示成「90 秒」
prompt: 根据我上传的论文……  # 点卡片时预填进输入框的示例需求
```

正文照常写给模型看（版式、必备模块、节奏、常见坑、页面契约）；长视频模板额外写清分幕时间表（每幕时刻、内容、转场）并在正文里提醒用 `preview_sheet` 多截几帧（`frames: 10–12`）自检。当前模板库：

- 教学：「知识点微课」「数学动态演示」「互动练习」（新增）+「知识讲解长片」
- 科研：「论文解读」「研究数据对比」「学术成果汇报」（新增）
- 数据 / 营销 / 创意 / 生活：「数据故事短片」「新品上市首屏」「产品发布长片」「竖屏故事长片」「活动邀请卡」

技能分两层：**领域技能**（`education` / `research` / `business`，非模板，写在 `src/agent/skills/<id>/SKILL.md`）负责教学目标、证据溯源、商业结论等专业规范，Agent 在简报阶段就会按题材先读；**模板 / 表现技能**负责版式与页面契约。两层可自由组合（如「科研 + 数据可视化」「教学 + 交互演示」）。交互小工具、产品介绍分屏、社媒竖版海报仍是普通技能（模型按需读取），只是不出现在首屏模板库。

### 导出视频

导出成片需要本机装有 `ffmpeg`（含 `ffprobe`）和 Chrome / Chromium / Edge 之一，安装包不自带：

```bash
brew install ffmpeg
```

也可以用环境变量指定路径：`FF_FFMPEG_PATH`、`FF_FFPROBE_PATH`、`FF_CHROME_PATH`。

---

## 配置与数据

所有状态都在本机，接口对密钥**只写不读**（回给前端的永远是「已设置 + 末四位」）。

```text
~/.flying-free/settings.json          全局设置：工作目录 / 当前项目 / 默认模型 / 端点列表 / 停用工具 / 最大回合数
~/.flying-free/keys.json              LLM 端点密钥（0600，按端点 id 一份）
~/.flying-free/app-keys.json          TTS / 联网搜索的密钥与地址
~/.flying-free/projects/<projectId>/sessions/*.jsonl   会话记录（不放进项目目录，agent 看不到）

<工作目录>/<projectId>/               产物：page.html · research.json · drafts.json · assets/ …
<工作目录>/<projectId>/.ff/state/     阶段状态机状态（权威；模型不读不写）
<工作目录>/<projectId>/.project.json  项目元信息（标题、归档）
```

设置里的其它分区：**常规**（主题、发送按键、单次运行最大回合数、内置工具开关）、**子代理**（`spawn_subagents` 开关）、**密钥**（TTS / 联网搜索）。

单次运行最大回合数默认 60（可设 1–500）：一次运行里模型连续执行的轮数超限就停下并提示「超过 N 轮，本次运行结束（可在 设置 › 常规 › 运行 中调整「单次运行最大回合数」）」，下一条消息重新计数；在设置 › 常规 › 运行 里改，对当前会话也立刻生效。

agent 能用的工具：`read_file` · `list_dir` · `write_file` · `edit_file`（路径守卫在项目目录内）· `ask_choice`（停下来等你选）· `read_skill` · `web_search` / `web_fetch`（内网地址拦截）· `synth_voice`（MiniMax）· `spawn_subagents` · `render_video`。

---

## 架构

```text
web/  React 19 + Vite + zustand          三栏界面、阶段条、工作台、设置
  │  REST（一次性快照）+ 一条 SSE（会话事件，Last-Event-ID 续传）
src/server/  Hono                        路由 / SSE 合并与背压 / 静态托管 web/dist
  ├── src/agent/   会话、压缩、提示词、工具、回合级重试与溢出恢复（pi-agent-core + pi-ai 之上的一层装配）
  ├── src/studio/  五阶段状态机 + 与会话的绑定（阶段硬拦、迁移落审计、UI 动作）
  └── src/render/  HTML → MP4（无头 Chrome 截帧 + ffmpeg 合成）
electron/  桌面外壳：spawn 同一个 server，开窗口指过去（不重写应用）
```

几个设计要点：

- **一条 SSE**：先发 `open`，heartbeat 30s；`tool_update` 服务端合并 150ms、积压时丢中间态；断线用 `Last-Event-ID` 续传，缓冲有缺口就发 `reset` 让前端从 JSONL 重建。
- **会话只追加**：transcript 落 JSONL，崩溃后半截末行截断、缺 `toolResult` 自动补一条 `isError`（不重跑）；失败 / 被中断的 assistant 消息只在内存里弹出。
- **阶段以状态机为准**：状态文件丢了就依次回退 —— transcript 里的审计 note → 磁盘产物对账。
- **密钥请求时才读**：改密钥不用重启，也不用重新注册端点。

设计文档：[agent 内核](docs/agent-design.md) · [创作台前端](docs/front-design.md) · [阶段状态机](docs/workflow-design.md)

---

## 开发

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | 服务端 + 前端两套 tsconfig |
| `npm test` | `test:agent`（node:test，243 个）+ `test:web`（vitest + jsdom，308 个）；都不联网 |
| `npm run cli -- --faux` | 端到端冒烟：发消息 → 流式 → 调工具 → 回填（本地假模型） |
| `npm run build` | Vite 构建前端到 `web/dist` |
| `npm run server` | 起服务（没构建过前端时照常提供 API，只是不托管页面） |
| `npm run desktop:check` | 校验 Electron 自带 Node 满足 `engines.node` 且能跑 TypeScript 源码 |
| `npm run dist:mac` | 检查 → 构建前端 → 装生产依赖 → electron-builder 出 dmg |

服务端是 TypeScript 源码，直接用 `node --experimental-strip-types` 跑（仓库是 `erasableSyntaxOnly`，没有需要编译的语法）。桌面版把 `src/` 和生产依赖原样打进包里，用 Electron 自带的 Node 跑同一份代码。

CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）：`npm ci` → `typecheck` → `test` → `build`。
发布（[.github/workflows/release.yml](.github/workflows/release.yml)）：打 `v*` tag → macos-15 构建 arm64 dmg → 校验签名与打包后的 server 能应答 → 挂到 GitHub Release。配了 `MAC_CERTIFICATE_P12` 等 secrets 就走正式签名 + 公证，否则 ad-hoc 签名。

### HTTP 接口

服务只监听 127.0.0.1，三层守卫（[src/server/guard.ts](src/server/guard.ts)）：

- **Host 白名单**：挡 DNS rebinding（别的域名解析到 127.0.0.1 后就能读 GET 响应）。
- **非 GET 的 Origin 校验**：挡浏览器里任意网页的盲 CSRF。
- **访问令牌**：`/api/*` 每个请求都要带（请求头 `x-flying-free-token` 或 `?token=`），挡本机其他进程 / 其他用户。
  服务启动时随机生成一个并打印带 `?token=` 的地址；桌面版由主进程生成、经 preload 交给渲染进程（HTTP 上拿不到）。
  `FLYING_FREE_TOKEN=xxx` 固定令牌，`FLYING_FREE_TOKEN=` 关掉（只在完全信任本机时用）。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/api/sessions` | 新建 / 接回会话 `{ projectId?, provider?, model?, sessionId?, resume? }` |
| GET | `/api/sessions/:id` | transcript 快照 + revision + 待回答的选择 |
| POST | `/api/sessions/:id/messages` | 发消息 `{ text, policy?: "steer" \| "followUp" }`，202 立即返回 |
| POST | `/api/sessions/:id/abort` | 停止（含挂起的 `ask_choice`） |
| POST | `/api/sessions/:id/choices/:toolCallId` | 回答选择 `{ selectedIds }` 或 `{ cancel: true }` |
| POST | `/api/sessions/:id/actions` | `compact` / `set_stage` / `set_model` / `confirm_brief` / `skip_brief` / `request_more_directions` / `select_draft` / `start_export` / `cancel_export` |
| DELETE | `/api/sessions/:id` | 回收会话（flush JSONL） |
| GET | `/api/sessions/:id/events` | SSE：`data: {id, sessionId, ts, event}` |
| GET | `/api/bootstrap` | 首屏全量：设置 + 项目列表 + 当前项目快照 + 模型 + 端点（密钥掩码）+ 工具目录 + 模板库 + 当前会话 id |
| GET / PATCH | `/api/settings` | 全局设置 |
| GET / POST | `/api/fs/dirs` | 目录浏览与新建（工作目录选择器） |
| GET | `/api/projects` · `/api/projects/:id` | 项目列表（`?archived=1` 含归档）· 项目快照 |
| POST / PATCH | `/api/projects` · `/api/projects/:id` | 新建（可带 `template` / `canvas`，服务端校验后写进 `.project.json`）· 重命名 / 归档 |
| POST | `/api/projects/:id/drafts/select` | 选稿写回 `drafts.json` |
| GET | `/api/projects/:id/files/content?path=` | 项目内文本文件内容 |
| GET | `/api/projects/:id/raw/*` | 项目内静态资源（iframe 预览 / `<video>` / 下载），路径经守卫 |
| POST | `/api/studio/assets` | 上传附件（`multipart/form-data`，字段 `files`，可选 `projectId`）→ 存进项目 `assets/`，返回 `path` / `url` |
| GET / POST / PUT / DELETE | `/api/endpoints` · `/api/endpoints/:id` | 自配 LLM 端点的增删改查 |
| GET | `/api/models` | 可用模型 |
| GET / PUT | `/api/settings/keys` | TTS / 联网搜索的 key + 地址 |

没有订阅者且空闲 30 分钟的会话会被自动回收；前端记着会话 id，刷新页面会接回同一个会话。

---

## 现状与没做的

已经跑通：五阶段全流程、三栏界面、首屏模板库（点模板即绑定版式与画幅）、设置与密钥、工作目录选择、导出成片（需本机 ffmpeg + Chrome）、桌面打包。

还没做：

- `build_page` / `preview_sheet` / `save_drafts` 这类 studio 工具目前由 agent 直接写文件 + 状态机信号驱动，快照与版本回退依赖它们（见 [docs/workflow-design.md §8](docs/workflow-design.md)）。
- 配乐（`synth_music`）；`synth_voice` 只适配了 MiniMax，且没有用真实 key 验证过。
- 登录、多语言。
- 前端只有 jsdom 行为测试，没有视觉回归；待补清单见 [docs/front-design.md §9.5](docs/front-design.md)。
