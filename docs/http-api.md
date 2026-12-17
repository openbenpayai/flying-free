# HTTP 接口

服务只监听 127.0.0.1，三层守卫（[src/server/guard.ts](../src/server/guard.ts)）：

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
| GET / POST / PUT / DELETE | `/api/endpoints` · `/api/endpoints/:id` | 自配 LLM 端点（协议 + 地址 + 密钥 + 多个模型）的增删改查 |
| POST | `/api/endpoints/probe` | 探测上游 `/models`：`{ baseUrl, protocol?, apiKey?, endpointId? }`，只读不写、密钥不回传 |
| GET | `/api/models` | 可用模型 |
| GET / PUT | `/api/settings/keys` | TTS / 联网搜索的 key + 地址 |

没有订阅者且空闲 30 分钟的会话会被自动回收；前端记着会话 id，刷新页面会接回同一个会话。
