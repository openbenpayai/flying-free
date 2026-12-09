# flying-free agent 内核 + 创作台前端

`src/agent/`：在 [`@earendil-works/pi-agent-core`](https://github.com/earendil-works/pi) + `pi-ai` 1.6.0（精确锁）之上的一层薄装配。
设计依据：`../flying-free-new/agent-design-v1.md`（及 tool / skill / workflow 设计 v0）。

pi 拿走"循环 + provider"；这里自己写的是**会话、压缩、提示词、工具、回合级重试与溢出恢复**。

`web/`：创作台前端（React 19 + Vite + zustand），由 `flying-free-new/studio-prototype` 的静态原型装配而来，
设计依据 `../flying-free-new/front-design-v0.md`；**实现版设计文档：[docs/front-design.md](docs/front-design.md)**（内核那篇是 [docs/agent-design.md](docs/agent-design.md)）。

## 跑起来

```bash
npm install
npm run typecheck              # 服务端 + 前端两套 tsconfig
npm test                       # test:agent（node:test，58 个）+ test:web（vitest + jsdom，234 个）；都无网络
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

key 放 `~/.flying-free/keys.json`（0600，`{"anthropic":{"type":"api_key","key":"sk-…"}}`），
或用环境变量 / `--base-url` 走自定义 OpenAI 兼容端点。

## 前端接了多少后端

| 模块 | 状态 |
| --- | --- |
| 对话流（发消息 / SSE / 停止 / `ask_choice` 选择卡 / 工具卡片 / thinking / 压缩提示 / 重试与错误行） | **真实**：`sessionStore` + `sse.ts` + `eventReducer.ts` |
| 运行状态、阶段条、模型名 | **真实**：`run_start` / `run_end` / `stage_changed` |
| 资料 / 选稿 / 文件 / 原始数据 / 导出进度 / 设置 / 工作目录选择器 / 项目列表 | 仍是原型演示数据（`web/src/data/demo.ts`），顶栏「演示」可切四个状态 |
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

SSE 约定：先发 `event: open`；heartbeat 30s（`event: ping`）；`tool_update` 服务端合并 150ms、
积压时丢中间态；没有订阅者且空闲 30 分钟的会话自动回收。

## 模块

| 文件 | 职责 |
| --- | --- |
| `src/agent/types.ts` | pi 类型的再导出 + 三种自定义消息（`note` / `summary` / `projectState`）+ `convertToLlm` |
| `src/agent/kernel.ts` | `createKernel(deps)`：`new Agent()` + 全部 hook（压缩视图、`<project_state>`、阶段硬拦、技能兜底、输出截断脱敏、回合上限） |
| `src/agent/session.ts` | Session：run 生命周期、订阅者屏障（先落盘再推 UI）、send / steer / followUp / abort、回合级重试、溢出恢复、阶段 section、手动 compact |
| `src/agent/store.ts` | JSONL 只追加 + 崩溃恢复（半截末行截断、缺 toolResult 补 `isError`、尾部失败消息只在内存弹出） |
| `src/agent/compaction.ts` | `buildView` 纯函数 + 切点选择 + 摘要调用（`retryAssistantCall`） |
| `src/agent/prompt.ts` | 稳定前缀、`sections.stage`、`<project_state>` 渲染 |
| `src/agent/stream.ts` | 唯一 provider 侧代码：包一层 `streamFn`（temperature / maxTokens / cacheRetention / timeout / retries / fetch），失败编码进流 |
| `src/agent/models.ts` | `createModelRegistry`（Anthropic + OpenAI）、`keys.json` 的 `CredentialStore`、自定义 OpenAI 兼容端点 |
| `src/agent/retry.ts` | 回合级重试 / 溢出 / 不可重试的判定与退避 |
| `src/agent/events.ts` | pi 的 10 种事件 → 我们的 SSE 协议；`SessionBus`（单调 id、2000 条缓冲、`Last-Event-ID` 续传） |
| `src/agent/tools/` | 路径守卫、并发闸门、fs 四个、`ask_choice`（挂起等用户）、`read_skill` |
| `src/agent/skills/` | 扫描 `SKILL.md`、frontmatter、内容 hash、技能索引 |
| `src/server/` | Hono 壳：REST 路由、SSE（合并 / 背压 / 心跳 / 续传）、会话注册表与空闲回收、托管 `web/dist` |
| `web/src/store/` | 前端会话层：`protocol.ts`（协议类型）· `api.ts` · `sse.ts` · `eventReducer.ts`（seq 幂等 / toolCallId 聚合 / transcript 重建）· `sessionStore.ts` · `uiStore.ts` |
| `web/src/studio/` | 三栏：`sidebar` 项目栏 · `stage` 阶段条 · `chat` 对话流与输入台 · `bench` 工作台（预览 / 资料 / 选稿 / 文件 / 导出 / 放大预览） |
| `web/src/settings/` | `SettingsDialog`（常规 / 模型 / 子代理 / 插件 / 密钥）· `CwdPicker`（工作目录选择器 + 首次引导） |
| `web/src/styles/` | 原型的 `tokens.css` / `studio.css` / `panels.css` 原样搬入，末尾追加会话接线新增的样式 |
| `web/src/test/` | 前端测试环境：`setup.ts`（jsdom 补丁 + store 复位）· `helpers.ts`（构造器、假 `EventSource` / `fetch`） |

## 测试

| 命令 | 框架 | 用例 |
| --- | --- | --- |
| `npm run test:agent` | Node 自带 test runner（`src/**/*.test.ts`） | 58 |
| `npm run test:web` | Vitest + jsdom + Testing Library（`web/src/**/*.test.{ts,tsx}`） | 234 |
| `npm test` | 上面两段依次跑 | 292 |

前端测试覆盖：整棵树冒烟与发消息端到端、输入台 / 选择卡 / 工具卡片 / 对话流 / 阶段条 / 工作台各面板 / 设置 / 目录选择器的渲染与交互，
以及 `sessionStore` / `sse` / `api` / `uiStore` / `eventReducer` 的边界（幂等、乱序、乐观发送不自动重发、对账单飞、断线判定）。
清单与测试暴露出的实现问题见 [docs/front-design.md §9](docs/front-design.md)。

## 与 agent-design-v1 的两处补全

1. **`SummaryMessage.keepTail`**（§5.2 / §11.1）。摘要永远追加在 transcript 尾部，视图要保留"切点之后的最近消息"就必须知道保留几条；只靠 `covers` 的 seq，视图函数拿不到位置。切点规则：候选是索引 ≥ 1 的 `user` 消息，取"保留区 ≤ 0.5 窗口"里最早的那个；全都超预算就只留最后一个 user 回合——保证压缩一定有产出，且 `toolCall` / `toolResult` 永不跨切点。
2. **leading system message 落盘**（§10.3）。pi 的循环不为构造时的 leading system message 发事件，所以新会话在 `restore()` 里自己落盘一次；盘上缺它时在内存里补（幂等，不改写历史）。

## 本轮没做

- 真实厂商请求的验证（第 7 步只跑到本地假端点；两条适配器路径、鉴权、usage / cost、429 重试都已验证，缺一次真 key 的端到端）。
- studio / web 工具、`spawn_subagents`、阶段状态机（`guard` 与 `projectState` 已经是它的注入点）。
- 前端的资料 / 选稿 / 文件 / 导出 / 设置 / 工作目录 / 项目列表还吃演示数据，等后端补上对应接口与事件（`research_updated`、`file_changed`、`export_*`）。
- front-design-v0 里与原型冲突的几处按原型保留：页签是 画布 / 资料 / 选稿 / 文件（不是 预览 / 文件 / 版本），阶段条可点，14 套主题，设置五分区；登录与 i18n 没做。
- 前端只有 jsdom 行为测试，**没有截图 / 视觉回归**；待补清单见 [docs/front-design.md §9.5](docs/front-design.md)。
