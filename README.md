# flying-free agent 内核 + 创作台前端

`src/agent/`：在 [`@earendil-works/pi-agent-core`](https://github.com/earendil-works/pi) + `pi-ai` 1.6.0（精确锁）之上的一层薄装配。
设计依据：`../flying-free-new/agent-design-v1.md`（及 tool / skill / workflow 设计 v0）。

`src/studio/`：**阶段状态机**（五阶段、迁移表、阶段硬拦、UI 动作入口），实现版设计见 [docs/workflow-design.md](docs/workflow-design.md)。

pi 拿走"循环 + provider"；这里自己写的是**会话、压缩、提示词、工具、回合级重试与溢出恢复**。

`web/`：创作台前端（React 19 + Vite + zustand），由 `flying-free-new/studio-prototype` 的静态原型装配而来，
设计依据 `../flying-free-new/front-design-v0.md`；**实现版设计文档：[docs/front-design.md](docs/front-design.md)**（内核那篇是 [docs/agent-design.md](docs/agent-design.md)；阶段状态机的设计稿见 [docs/workflow-design.md](docs/workflow-design.md)，尚未实现）。

## 跑起来

```bash
npm install
npm run typecheck              # 服务端 + 前端两套 tsconfig
npm test                       # test:agent（node:test，167 个）+ test:web（vitest + jsdom，277 个）；都无网络
npm run cli -- --faux          # 端到端：发消息 → 流式 → 调工具 → 回填
npm run cli -- --provider anthropic --model <id> --prompt "…"
npm run server                 # REST + SSE，127.0.0.1:30140
```

### 前端

```bash
npm run build && npm run server   # 单端口：http://127.0.0.1:30140 （Hono 托管 web/dist）
# 或开发时双起：
npm run dev:server                # Hono，127.0.0.1:30140
npm run dev:web                   # Vite，127.0.0.1:5173（/api 代理到 30140，SSE 不缓冲）

npm run test:web                  # 只跑前端测试（vitest + jsdom + Testing Library）
npm run test:web:watch            # 监听模式
```

没构建过（`web/dist` 不存在）时 `npm run server` 照常提供 API，只是不托管页面。

key 跟着端点走：LLM 端点写在 `~/.flying-free/keys.json`（0600，`{"deepseek":{"type":"api_key","key":"sk-…"}}`，
按端点 id 一份），TTS / 联网搜索写在 `~/.flying-free/app-keys.json`。
模型完全由「设置 › 模型」里自己配的端点提供（地址 + 模型 id + 密钥），不预置任何厂商。

## 前端接了多少后端

| 模块 | 状态 |
| --- | --- |
| 对话流（发消息 / SSE / 停止 / `ask_choice` 选择卡 / 工具卡片 / thinking / 压缩提示 / 重试与错误行） | **真实**：`sessionStore` + `sse.ts` + `eventReducer.ts` |
| 运行状态、阶段条、模型名 | **真实**：`run_start` / `run_end` / `stage_changed` |
| 项目列表 / 资料 / 选稿 / 文件树 / 原始数据 / 画布预览（页面 + 成片）/ 阶段条 | **真实**：读项目目录里的 `research.json` · `drafts.json` · 状态机的 `.ff/state/workflow-state.json` · 文件树（`/api/projects/*`） |
| 阶段动作：确认需求 / 跳过 / 选定方向 / 再来一批 / 导出 | **真实**：阶段停点由 agent 的 `ask_choice` 选择卡给出（选项带 `action`，回答 `POST /api/sessions/:id/choices/:toolCallId` 时服务端执行并校验阶段，不对 409）；选稿面板与导出条仍走 `POST /api/sessions/:id/actions`。阶段条下面不再放动作按钮 |
| 设置 › 模型（自配 LLM 端点：增 / 改 / 删，就地管理）· 密钥（TTS / 联网搜索）· 常规 › 内置工具 | **真实**：写 `~/.flying-free/settings.json` / `keys.json` / `app-keys.json` |
| 工作目录选择器 / 首次引导 | **真实**：`/api/fs/dirs` 浏览本机目录 |
| 设置 › 子代理（说明 + 开关） | **真实**：开关就是内置工具里的 `spawn_subagents`；对话里显示子任务条 |
| 设置 › 插件、导出进度 | 未接入（入口保留并明确标注；导出只提供 mp4 下载或把需求发给 agent） |
| 主题（14 套）、发送按键 | **真实**：写 localStorage，即时生效 |

会话 id 记在 localStorage，刷新页面接着同一个会话；服务端回收（404）后自动新建。

## HTTP 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/api/sessions` | 新建会话 `{ projectId?, projectDir?, provider?, model? }` |
| GET | `/api/sessions/:id` | transcript 快照 + revision + pendingChoices |
| POST | `/api/sessions/:id/messages` | 发消息 `{ text, policy?: "steer" \| "followUp" }`，202 立即返回 |
| POST | `/api/sessions/:id/abort` | 停止（含挂起的 `ask_choice`） |
| POST | `/api/sessions/:id/choices/:toolCallId` | 回答选择 `{ selectedIds }` 或 `{ cancel: true }` |
| POST | `/api/sessions/:id/actions` | `{ type: "compact" }` / `{ type: "set_stage", stage, instruction }` |
| DELETE | `/api/sessions/:id` | 回收会话（flush JSONL） |
| GET | `/api/sessions/:id/events` | SSE：`data: {id, sessionId, ts, event}`，`Last-Event-ID` 续传，缺口发 `reset` |
| POST | `/api/sessions/:id/actions` | 另有 `{ type: "set_model", provider, model }`（运行中 409） |
| GET | `/api/bootstrap` | 首屏全量：设置 + 项目列表 + 当前项目快照 + 可用模型 + 端点（含密钥掩码）+ TTS / 搜索密钥掩码 + 工具目录 + 当前会话 id |
| GET / PATCH | `/api/settings` | 读写全局设置（工作目录 / 当前项目 / 默认模型 / 停用工具） |
| GET / POST | `/api/fs/dirs` | 目录浏览与新建（工作目录选择器） |
| GET | `/api/projects` · `/api/projects/:id` | 项目列表（`?archived=1` 含归档）· 项目快照 |
| POST | `/api/projects` | 新建项目（只建目录 + 元信息，会话在第一次发消息时才建） |
| PATCH | `/api/projects/:id` | 重命名 / 归档 |
| POST | `/api/projects/:id/drafts/select` | 选稿写回 `drafts.json`（agent 下一轮读它） |
| GET | `/api/projects/:id/files/content?path=` | 项目内文本文件内容（原始数据抽屉） |
| GET | `/api/projects/:id/raw/*` | 项目内静态资源（iframe 预览 / `<video>` / 下载），路径经守卫 |
| GET / POST | `/api/endpoints` | LLM 端点列表（带 `set` + 末四位）· 新增（`id` 由名字生成，冲突加后缀） |
| PUT / DELETE | `/api/endpoints/:id` | 改端点（`apiKey` 省略 = 保留，给空串 = 清除）· 删端点（连密钥一起清） |
| GET | `/api/models` | 可用模型（每个端点一个模型） |
| GET / PUT | `/api/settings/keys` | TTS / 联网搜索的 key + 地址（同样只回末四位） |

SSE 约定：先发 `event: open`；heartbeat 30s（`event: ping`）；`tool_update` 服务端合并 150ms、
积压时丢中间态；没有订阅者且空闲 30 分钟的会话自动回收。

项目目录约定（一个项目 = 工作目录下一个文件夹）：

```text
<workCwd>/<projectId>/              产物：index.html · research.json · drafts.json · assets/ …
<workCwd>/<projectId>/.ff/state/    阶段状态机状态（权威；模型不读不写；点开头不进文件面板）
<workCwd>/<projectId>/.project.json 项目元信息（标题、归档）；点开头，文件面板不显示
~/.flying-free/projects/<projectId>/sessions/*.jsonl   会话记录（不放进项目目录，agent 看不到）
~/.flying-free/projects/<projectId>/sessions/sub/<sessionId>/<toolCallId>-<index>.jsonl   子代理记录
```

agent 用 `write_file` / `edit_file` 直接维护这些文件，写完推 `project_changed`，前端据此重拉快照（不轮询）。
阶段以状态机为准：**只由确定性信号推进**（特定工具的 `tool_end`、UI 动作、导出结果），不解析模型的自然语言，agent 也碰不到状态文件。
状态文件丢失时依次回退：transcript 里的 `note`（`stage_changed` / 动作）→ 旧版根目录 `workflow-state.json` 与磁盘产物对账（旧项目一次性迁移，`research` 并入 `brief`）。
密钥只写不读：接口回给前端的永远是 `set` + 末四位。

## 模块

| 文件 | 职责 |
| --- | --- |
| `src/agent/types.ts` | pi 类型的再导出 + 三种自定义消息（`note` / `summary` / `projectState`）+ `convertToLlm` |
| `src/agent/kernel.ts` | `createKernel(deps)`：`new Agent()` + 全部 hook（压缩视图、`<project_state>`、阶段硬拦、技能兜底、输出截断脱敏、回合上限） |
| `src/agent/session.ts` | Session：run 生命周期、订阅者屏障（先落盘再推 UI）、send / steer / followUp / abort、回合级重试、溢出恢复、阶段 section、`appendNote`（运行中也立刻落盘）、手动 compact |
| `src/agent/store.ts` | JSONL 只追加 + 崩溃恢复（半截末行截断、缺 toolResult 补 `isError`、尾部失败消息只在内存弹出——向前找时跳过尾部 `note` / `system` 噪声） |
| `src/agent/compaction.ts` | `buildView` 纯函数 + 切点选择 + 摘要调用（`retryAssistantCall`） |
| `src/agent/prompt.ts` | 稳定前缀、`sections.stage`、`<project_state>` 渲染 |
| `src/agent/stream.ts` | 唯一 provider 侧代码：包一层 `streamFn`（temperature / maxTokens / cacheRetention / timeout / retries / fetch），失败编码进流 |
| `src/agent/models.ts` | `keys.json` 的 `CredentialStore`、用户自配 LLM 端点的注册（密钥请求时从凭据存储读）、内置 provider 的懒注册（**只给 CLI 用**） |
| `src/agent/retry.ts` | 回合级重试 / 溢出 / 不可重试的判定与退避 |
| `src/agent/events.ts` | pi 的 10 种事件 → 我们的 SSE 协议；`SessionBus`（单调 id、2000 条缓冲、`Last-Event-ID` 续传） |
| `src/agent/tools/` | 路径守卫、并发闸门、fs 四个、`ask_choice`（挂起等用户）、`read_skill`、`web_search` / `web_fetch`（Bocha / Tavily / Serper；内网地址拦截）、`synth_voice`（MiniMax）、`spawn_subagents` |
| `src/agent/subagent.ts` | 子代理运行器：独立 Agent + 受限工具集（只读 fs + web，出帧任务可写）+ `sub/<toolCallId>-<index>.jsonl` |
| `src/agent/skills/` | 扫描 `SKILL.md`、frontmatter、内容 hash、技能索引 |
| `src/studio/workflow.ts` | 阶段状态机：`StageSpec` 表、`WorkflowState` 原子落盘、`observe` 迁移表（幂等键去重）、`canCall` 阶段硬拦、`apply` 动作入口、`load` 恢复链 |
| `src/studio/binding.ts` | 把状态机接到 Session：订阅 `tool_end`、迁移时落 note + 换 `stage` section + 发 `project_changed`、动作 → user 消息 |
| `src/server/` | Hono 壳：`app.ts`（REST 路由 / SSE 合并 / 背压 / 心跳 / 续传 / 托管 `web/dist`）· `registry.ts`（会话注册表与空闲回收）· `project.ts`（项目目录读取、阶段对账、文件树）· `settings.ts`（全局设置 + 密钥掩码）· `dirs.ts`（目录浏览） |
| `web/src/store/` | 三个 store：`sessionStore`（会话链路）· `studioStore`（项目 / 设置 / 模型 / 密钥，接 `/api/bootstrap`）· `uiStore`（纯界面状态 + 本机偏好）· `protocol.ts` · `api.ts` · `sse.ts` · `eventReducer.ts` |
| `web/src/studio/` | 三栏：`sidebar` 项目栏 · `stage` 阶段条 · `chat` 对话流与输入台 · `bench` 工作台（预览 / 资料 / 选稿 / 文件 / 导出 / 放大预览） |
| `web/src/settings/` | `SettingsDialog`（常规 / 模型 / 子代理（说明 + 开关）/ 插件（未接入）/ 密钥）· `CwdPicker`（真实目录浏览 + 首次引导） |

设置 › 模型只有用户自己配的端点（不列内置厂商）；密钥分区只有 TTS / 联网搜索。
| `web/src/styles/` | 原型的 `tokens.css` / `studio.css` / `panels.css` 原样搬入，末尾追加会话接线新增的样式 |
| `web/src/test/` | 前端测试环境：`setup.ts`（jsdom 补丁 + store 复位）· `helpers.ts`（构造器、假 `EventSource` / `fetch`） |

## 测试

| 命令 | 框架 | 用例 |
| --- | --- | --- |
| `npm run test:agent` | Node 自带 test runner（`src/**/*.test.ts`） | 167 |
| `npm run test:web` | Vitest + jsdom + Testing Library（`web/src/**/*.test.{ts,tsx}`） | 277 |
| `npm test` | 上面两段依次跑 | 444 |

前端测试覆盖：整棵树冒烟与发消息端到端、输入台 / 选择卡 / 工具卡片 / 对话流 / 阶段条 / 工作台各面板 / 设置 / 目录选择器的渲染与交互，
以及 `sessionStore` / `studioStore` / `sse` / `api` / `uiStore` / `eventReducer` 的边界（幂等、乱序、乐观发送不自动重发、对账单飞、断线判定、快照刷新单飞）。
服务端新增 `project.test.ts`（产物解析 / 阶段对账 / 文件树 / 项目列表）、`settings.test.ts`、`dirs.test.ts`、`api.test.ts`（真起 HTTP 跑数据面）。
状态机新增 `studio/workflow.test.ts`（迁移表每条信号、幂等与重放、恢复链、动作校验、硬拦矩阵）与 `studio/binding.test.ts`（真 Session + faux 模型 + 桩工具：硬拦一次往返改对、全流程自动迁移、崩溃重建、run 挂起 / 中止时动作仍一致）。
清单与测试暴露出的实现问题见 [docs/front-design.md §9](docs/front-design.md)。

> 跑前端测试需要 Node 能加载 rolldown 的原生 binding（macOS 上签名不匹配时换用本机 Node 22 即可）。

## 与 agent-design-v1 的两处补全

1. **`SummaryMessage.keepTail`**（§5.2 / §11.1）。摘要永远追加在 transcript 尾部，视图要保留"切点之后的最近消息"就必须知道保留几条；只靠 `covers` 的 seq，视图函数拿不到位置。切点规则：候选是索引 ≥ 1 的 `user` 消息，取"保留区 ≤ 0.5 窗口"里最早的那个；全都超预算就只留最后一个 user 回合——保证压缩一定有产出，且 `toolCall` / `toolResult` 永不跨切点。
2. **leading system message 落盘**（§10.3）。pi 的循环不为构造时的 leading system message 发事件，所以新会话在 `restore()` 里自己落盘一次；盘上缺它时在内存里补（幂等，不改写历史）。

## 本轮没做

- 真实厂商请求的验证（第 7 步只跑到本地假端点；两条适配器路径、鉴权、usage / cost、429 重试都已验证，缺一次真 key 的端到端）。
- `build_page` / `preview_sheet` / `save_drafts` / `render_video` 等 studio 工具（快照 / 版本回退与导出入口依赖它们，见 [docs/workflow-design.md §8](docs/workflow-design.md)）。
- `synth_music`（配乐）；`synth_voice` 只适配了 MiniMax，且没有用真实 key 验证过。
- HTML→MP4 的**导出**没有接：内核没有无头浏览器 / ffmpeg，导出卡只提供 mp4 下载，或把需求发给 agent。
- 设置里的「插件」分区保留但未接入（内核没有插件机制）。
- 联网搜索（Bocha / Tavily / Serper）已接入；TTS 只适配 MiniMax。
- 附件上传（`/api/studio/assets`）与登录 / i18n 没做。
- front-design-v0 里与原型冲突的几处按原型保留：页签是 画布 / 资料 / 选稿 / 文件（不是 预览 / 文件 / 版本），阶段条可点，14 套主题，设置五分区；登录与 i18n 没做。
- 前端只有 jsdom 行为测试，**没有截图 / 视觉回归**；待补清单见 [docs/front-design.md §9.5](docs/front-design.md)。
