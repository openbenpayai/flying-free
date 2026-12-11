# flying-free 阶段状态机设计（实现版）

> 状态：**§12 的第 1–5 步已实现**（`src/studio/workflow.ts` + `binding.ts` + `server/app.ts` + 前端阶段条 / 选稿面板）；第 6–8 步（`research` / `brief` 汇总、快照与回退、导出）未实现，见 §14。
> 实现时的取舍记在各节的"实现说明"里；与本文初稿不一致的地方以代码为准。
> 依赖：[agent-design.md](agent-design.md)（Session / 事件 / 存储）、[front-design.md](front-design.md)（阶段条 §5.2、事件 §7）。

## 0. 一句话

**阶段由状态机说了算，状态机只听确定性信号。** 信号只有四类：特定工具的 `tool_end`、UI 动作、版本回退、导出完成。**绝不解析模型的自然语言**来判断"用户是不是确认了"。阶段的作用有两个：迁移时换一段 system 指令（软），并硬拦少数昂贵或不可逆的工具（硬）。

## 1. 现状与问题

| 项 | 现状 | 问题 |
| --- | --- | --- |
| 阶段名 | `src/server/project.ts:26` 的 `PROJECT_STAGES = brief · research · directions · revise · deliver`；前端 `web/src/store/protocol.ts:338` 的 `STAGES` 与之一一对应 | 与 v0 的 `generate` 不一致（见 §2、D1） |
| 状态文件 | 项目根目录 `workflow-state.json`，`{stage, completed, artifacts, updatedAt}`，由 **agent 用 `write_file` 自己改** | 模型能读写，会写坏；"agent 忘了改"靠 `readWorkflowEffective` 按磁盘产物**推断**来兜底 |
| 谁推进阶段 | agent 自觉 + 对账推断 | 没有"用户确认"这个概念，阶段可被模型单方面跳过 |
| 硬拦 | `kernel.ts:38` 的 `ToolGuard.canCall` 已接进 `beforeToolCall`，**但 `createSession` 没传 `guard`** | 等于没有拦 |
| `<project_state>` | `projectStateOf(projectDir)`（`project.ts:569`）每轮读磁盘 | 阶段来自推断，不是权威状态 |
| 阶段指令 | `Session.setStageSection(text, stage)` 已能按名替换并发 `stage_changed`；`POST /actions {type:"set_stage"}` 可手动调 | 没有任何地方在迁移时自动调用，也没有指令正文 |
| 审计 | `NoteMessage.meta?: unknown` 已在 `types.ts`；`store.ts` 已定义 `snapshot` / `revert` 记录 | `meta` 没人写，`snapshot` / `revert` 没有写入方 |
| 工具 | 只有 fs 四个 + `ask_choice` + `read_skill` | `build_page` `save_drafts` `render_video` 等都还没有，**信号源不全** |

## 2. 阶段

五个阶段，阶段条仍是五格：

| 阶段 | 目标 | 硬拦（禁止调用） | 产出 | 退出信号 |
| --- | --- | --- | --- | --- |
| `brief` 简报 | 问清缺口、采集资料 | `build_page` `preview_sheet` `synth_voice` `synth_music` `render_video` `save_drafts` | `brief.json` `research.json` | 动作 `confirm_brief` / `skip_brief`（选择卡） |
| `directions` 方向 | 2–3 个方向草稿 | `build_page` `preview_sheet` `synth_voice` `synth_music` `render_video` | `drafts.json` | 动作 `select_draft`（选择卡或选稿面板） |
| `generate` 生成 | 把选定方向做成第一版可预览页面 | `render_video` | `page.json` `index.html` | `build_page` 成功且 `ok`（自动） |
| `revise` 修改 | 逐轮修改（稳态） | `render_video` | 同上 + 每轮快照 | 动作 `start_export`（选择卡或导出条） |
| `deliver` 交付 | 出片并核对规格 | — | `mp4` | 导出成功（工具或 UI） |

要点：

- **`generate → revise` 自动迁移**：第一版通过 `build_page` 的检查就进入修改。`generate` 不是需要用户确认的停点。
- **`deliver` 可重入**：导出完成回到 `revise`；阶段条的"交付"显示最近一次导出时间，不是一次性终态。
- **`directions` 可原地重来**：`request_more_directions` 不迁移，只让 `runsInStage + 1`、`draftsReady = false`。
- **硬拦清单故意短**。`write_file` `edit_file` `read_file` `list_dir` `web_*` `ask_choice` `spawn_subagents` `read_skill` 在所有阶段放行——便宜、可逆、跨阶段通用。
- **硬拦按名字生效**：未实现的工具（`build_page` 等）现在就能写进拦截表，工具上线时自动受控。

### 与 v0 / 现状的差异：阶段名

现有代码的第二格是 `research`（资料），v0 把"资料采集"并进 `brief`，第三格改叫 `generate`。两者对不上，见 **D1**。本文正文按 v0 的 `generate` 写。

## 3. 指令（`stage` section）

迁移时整段替换一次（`setStageSection`），**阶段内不改**——阶段内每轮改写会反复击穿 system 缓存。

模板（≤ 15 行，只写五段）：

```text
当前阶段：生成（第 3 / 5 阶段）
目标：把已选方向做成第一版可预览的页面。
产出物：page.json、index.html。
可以做：write_file / edit_file / read_file / list_dir / build_page / preview_sheet / spawn_subagents。
不要做：不要导出视频——导出由用户在界面上点，或用户明确要求后才调 render_video。
停点：build_page 通过、你也看过拼图之后，停下来说明做了什么、还有哪些待确认，等用户反馈。不要自己推进到下一阶段。
```

规则：

- 只写"目标 / 产出物 / 可以做 / 不要做 / 停点"。**不写**设计规范（在稳定前缀）、工具参数（schema 生成）、状态文件格式。
- **不写"你已经完成了什么"**——那是 `<project_state>` 的事，每轮注入。
- 停点靠**指令 + 硬拦**实现：状态机**不主动中断 run**，模型在停点用 `ask_choice` 问用户下一步（选项带 `action`，见 §7.1），或自然停下等用户消息。

## 4. 状态

### 4.1 `WorkflowState`

```ts
export type Stage = "brief" | "directions" | "generate" | "revise" | "deliver";

export interface WorkflowState {
  version: 1;
  stage: Stage;
  enteredAt: number;
  runsInStage: number;          // 本阶段内的 run 次数
  draftsReady: boolean;
  selectedDraftId?: string;
  lastSnapshotId?: string;
  lastExport?: { at: number; mp4: string; durationMs: number };
  lastSeq: number;              // 已处理到的 transcript seq；observe 的幂等水位
  revision: number;             // 任何落盘变化 +1，前端对账用
}
```

### 4.2 文件位置
### 4.2 文件位置

**实现说明**：`brief.json` / `research.json` / `drafts.json` 留在项目根（前端已在读）；状态文件在 `.ff/state/workflow-state.json`。写入是 `临时文件 + rename`；`.ff` 以点开头，不进文件树，也不进 `<project_state>` 的文件列表。


```text
<项目目录>/.ff/state/workflow-state.json   阶段状态（权威；模型不读不写）
<项目目录>/.ff/objects/<hash>              快照对象（内容哈希去重）
<项目目录>/.ff/manifests/<id>.json         版本 manifest
```

- **`brief.json` / `research.json` / `drafts.json` 仍留在项目根**：它们是用户可见的产物，前端已经在读（`/api/projects/:id`），不动。
- `.ff/` 以点开头，沿用"点开头文件不在文件面板显示"的约定，也不进模型的文件列表。
- **状态文件不进快照**。快照只覆盖产物，否则回退会把刚选的方向一起退掉。
- 写入用**临时文件 + rename**，避免半截文件。

### 4.3 状态丢失时如何恢复

按优先级：

1. 读 `.ff/state/workflow-state.json`。
2. 缺失或损坏 → 扫 transcript 里 `note.meta.type = "stage_changed"` 的最后一条重建 `stage`，扫 `tool_end` 重建 `draftsReady` / `selectedDraftId`。**所以 `note` 必须落盘**（它走正常消息路径，已经落盘）。
3. transcript 也没有 → 旧项目：用现有的 `inferReachedStage`（按磁盘产物推断）给一个起点，迁移时写入新状态文件。这是**降级兜底**，不再是常规路径。

### 与现状的差异

`readWorkflowEffective` 的"产物推断"从**每次读取都做**降级为**只在无状态可恢复时做一次**。
### 实现说明

`Workflow.load` 的恢复链：状态文件 → transcript 的 `note` / `toolResult` → 旧版根目录 `workflow-state.json` → `inferReachedStage`（磁盘产物）→ 默认 `brief`。后三者都会**立刻写回新路径**，所以旧项目只迁移一次。

`workflow-state.json` 不再让 agent 写——需要在 `brief` 阶段指令里删掉"更新 workflow-state.json"一类的话。

## 5. 迁移表（`observe`）

`observe(event, seq)` 只认下面这些信号，其余返回 `null`：

| 信号 | 条件 | 迁移 | 副作用 |
| --- | --- | --- | --- |
| `tool_end` | `save_drafts` 且 `!isError` | 不迁移 | `draftsReady = true` |
| `tool_end` | `build_page` 且 `!isError` 且 `ok` 且 `stage = generate` | `generate → revise` | 快照（"第一版"） |
| `tool_end` | `render_video` 且 `!isError` | `deliver → revise` | `lastExport`；快照 |
| `tool_end` | `web_search` / `web_fetch` 且 `!isError` | 不迁移 | 汇总进 `research.json` |
| `tool_end` | `ask_choice` 且 `!isError` | 不迁移 | 问答对并入 `brief.json` |
| `note` | `meta.action = confirm_brief` / `skip_brief` | `brief → directions` | `brief.json` 定稿 |
| `note` | `meta.action = select_draft` | `directions → generate` | `selectedDraftId`；快照（"选定方向 B"） |
| `note` | `meta.action = request_more_directions` | 不迁移 | `runsInStage++`，`draftsReady = false` |
| `note` | `meta.action = start_export` | `revise → deliver` | 启动导出 job |
| `export_done` | — | `deliver → revise` | `lastExport`；快照 |
| `export_error` | — | `deliver → revise` | 不快照；错误由导出条显示 |
| `revert` 记录 | — | `stage = manifest.stage` | 恢复产物目录；见 §8 |

**幂等**：先比 `seq <= state.lastSeq`，是就丢弃。SSE 重连补发、`reset` 之后的全量重放都不会造成重复迁移。
**实现说明**：`tool_end` 事件不带 transcript 的 `seq`（`message_end` 才有），所以幂等键不用 `lastSeq`，而是**每个信号一个键**：`tool:<sessionId>:<toolCallId>`、`action:<uuid>`。状态里保留最近 100 个键（`recent`），命中就丢弃。键随状态落盘，所以杀进程重启后重放也不会二次迁移。

**为什么不看模型文本**：模型说"好的，我们进入生成阶段"和用户真的确认了，是两件事。阶段推进必须是用户动作或工具结果。

## 6. 硬拦（`canCall`）
**实现说明**：`createSession` 现在传 `guard`（此前虽然有接口但没传，等于没拦）。会话先打开、状态机后加载（恢复链要读 transcript），所以 `guard` 是一个指向已加载 `Workflow` 的惰性代理。


接进现有的 `ToolGuard`（`kernel.ts:38`）：

```ts
canCall(tool: string): { block: boolean; reason?: string }
```

被拦时返回 `isError` 的 `tool_result`，内容形如：

```text
当前处于「简报」阶段，build_page 要到「生成」阶段才可用。
现在应该做的是：向用户问清需求缺口，收集资料，然后停下来等用户点"确认需求"。
```

- 和技能兜底一样是**一次往返**，不中断循环：模型读到后改走正确的路。
- `reason` 里的"现在应该做的"取自当前阶段的 `StageSpec.nextHint`，不是通用话术。
- 拦截表 = 各阶段的 `blockedTools`（§2 表格第三列）。不做全量白名单。

## 7. UI 动作入口

扩展现有 `POST /api/sessions/:id/actions`（`app.ts:755`，目前只有 `compact` / `set_stage` / `set_model`）：

| 动作 | 进 transcript 的内容 | 说明 |
| --- | --- | --- |
| `confirm_brief` / `skip_brief` | 一条 `user`（服务端模板生成，如"需求已确认，请给出方向"）+ 一条 `note`（`meta: {action}`） | 模型需要知道用户做了什么，所以要有 user 消息 |
| `select_draft { draftId }` | 一条 `user`（"我选方向 B"）+ 一条 `note` | 同时写 `drafts.json` 的选中项（沿用现有 `POST /projects/:id/drafts/select`） |
| `request_more_directions` | 一条 `user` + 一条 `note` | 不迁移 |
| `start_export { preset? }` | 只一条 `note` | **不过模型**：直接起导出 job，不消耗 token |
| `revert { manifestId }` | 只一条 `note` + 一条 `revert` 记录 | 见 §8 |
| `compact` | `summary` 记录 | 已有 |

约束：

- 动作只在**允许的阶段**有效
**实现说明**：校验分两步——`validate()` 只查不改，`apply()` 内部再调一次。选稿在两步之间先把 `drafts.json` 写回（没有草稿就 404，不迁移）。动作的 user 消息走 `session.send(text, "followUp")`，运行中排队不打断当前回合。

### 7.1 阶段停点走 `ask_choice`（阶段条不再放按钮）

阶段停点上的"下一步"由模型用 `ask_choice` 问，用户在对话流的选择卡里选；选项可以挂一个阶段动作，回答选择时由服务端执行（`POST /api/sessions/:id/choices/:toolCallId`）：

| 选项 `action` | 效果 |
| --- | --- |
| `confirm_brief` / `skip_brief` | `brief → directions` |
| `select_draft:<草稿 id>`（如 `select_draft:B`） | 写回 `drafts.json` 的 `selected`，`directions → generate`；`drafts.json` 里没有这个 id 返回 400 |
| `request_more_directions` | 不迁移，`runsInStage++`、`draftsReady = false` |
| `start_export` | 起导出 job（与导出条同一个 `ExportManager`），`generate / revise → deliver` |

规则：

- 白名单与解析在 `studio/workflow.ts` 的 `CHOICE_ACTIONS` / `parseChoiceAction`；未知名字、缺参数、多余参数一律 400。
- 一次回答只能执行一个阶段动作（选中多个带 action 的选项 → 400）。
- 动作在**回答之前**执行：校验不过（阶段不对 409、没有 `index.html` 404、正在导出 409……）就**不解决这张卡**，用户可以改选别的。
- 选择卡驱动的动作是 `silent` 的：工具结果已经告诉模型用户选了什么，不再补一条 user 消息（见 `binding.runAction` 的 `silent`）。
- 阶段条（`web/src/studio/stage/StageBar.tsx`）只显示阶段与运行状态，**不再渲染阶段动作按钮**；选稿面板与导出条仍是独立入口，走 `/actions`。

**实现说明（真实端点跑出来的坑）**：run 挂起在 `ask_choice` 上时，`steer` 队列里的消息要等选择卡被回答才会落盘，被中止就**直接丢掉**——第一次端到端验证时状态文件已到 `directions`，transcript 里却只有动作 note、没有迁移 note，阶段指令还停在"简报"。所以：

- `note` 走 `Session.appendNote`：**运行中也立刻 push + 落盘 + 推事件**，不进 steer 队列。note 不进模型（`convertToLlm` 过滤），pi 在 run 开始时对 `state.messages` 做了快照，直接追加不影响正在跑的循环。
- 阶段 section 仍走 steer（下一轮才进模型），但 `WorkflowBinding` 在 `run_end` 后用 `ensureSection()` 按当前状态补齐——中止、丢队列都不会让指令停在旧阶段。
- 动作的 user 消息走 followUp；被中止时它会丢，但下一轮 `<project_state>` 的 `stage` 与阶段指令已经是新的，模型看得到。

回归用例：`studio/binding.test.ts` 的"run 挂起时做动作"与"run 被中止"两条（对旧实现会失败）。

约束：

- 动作只在**允许的阶段**有效（如 `select_draft` 只在 `directions`），否则 `409` 加原因，**不改状态**。
- **运行中的动作**：`confirm_brief` 等会追加 user 消息的动作，在 run 进行中走 `followUp` 队列，不打断当前回合。
- `set_stage` 保留为**调试用**入口，不暴露给前端。

## 8. 快照与版本回退

> 依赖 `build_page` 等工具的产出，**建议在这些工具落地之后再做**；前 6 节可独立先上线。

### 8.1 什么时候拍

状态机是唯一触发者，agent 内核和 server 都不自己拍：

| 时机 | 条件 | `manifest.note` |
| --- | --- | --- |
| 选定方向 | `select_draft` 动作 | "选定方向 B" |
| 第一版出页 | `generate` 阶段 `build_page` 成功且 `ok` | "第一版" |
| 每轮修改 | `revise` 阶段的 `turn_end`，且本轮 `write_file` / `edit_file` 成功过 | "第 N 轮修改" |
| 导出完成 | 工具或 UI 导出成功 | "导出 vN" |

没有文件写入的轮次不拍；同一轮只拍一次。manifest：`{ id, at, seq, stage, note, entries: [{path, hash, size}] }`，范围 = 项目目录除 `.ff/` 之外的所有文件。写 `snapshot` 记录到 transcript（`store.ts` 已定义该类型）。

### 8.2 回退语义

```text
回退到 manifest m：
  1. 按 m.entries 恢复产物文件（新增的删掉、改动的写回）
  2. stage = m.stage
  3. m.stage 是 brief / directions → selectedDraftId 清空
  4. lastSnapshotId = m.id
  5. 追加 revert 记录 + 一条 note（meta: {action:"revert", manifestId, fromStage, toStage}）
  6. 发 reverted / file_changed 事件
  7. 替换 system section "stage"，发 stage_changed
```

- **不改写 transcript**：被回退掉的消息仍在历史里。
- 模型通过下一轮 `<project_state>` 的 `currentVersion` / `stage` / 文件列表感知，**不注入**"你之前做的 X 被撤销了"。
- **回退后不自动开 run**，等用户下一条消息。
- 运行中不允许回退（`409`），与 `set_model` 一致。

## 9. 与现有模块的衔接

| 模块 | 改动 |
| --- | --- |
| `src/studio/workflow.ts`（新） | `StageSpec` 表、`WorkflowState`、`load` / `save`、`observe`、`canCall`、`instruction`、`apply` |
| `src/server/app.ts` | 创建会话时 `new Workflow` 并传 `guard: workflow`、`projectState: () => workflow.projectState()`；订阅 session 事件 → `observe`；扩展 `/actions` |
| `src/server/project.ts` | `readWorkflowEffective` 降级为兜底；项目快照的 `workflow.stage` 改读状态机 |
| `src/agent/session.ts` | 新增 `appendNote(text, meta)`：运行中也立刻落盘（不进 steer 队列，见 §7 的实现说明）；`setStageSection` 沿用 |
| `src/agent/types.ts` | 无需改：`NoteMessage.meta` 已有。约定 `meta` 的 schema（§10） |
| `src/agent/store.ts` | 补 `snapshot` / `revert` 的写入方（§8，后做） |
| `web/` | 阶段条只显示阶段与运行状态（停点动作走 `ask_choice` 选择卡，见 §7.1）；`workflow.stage` 来自快照，字段不变 |

`<project_state>`（`prompt.ts` 的 `ProjectState`）字段保持：`stage` `currentVersion` `files` `artifacts` `selectedDraft` `audio` `research`；`research` 上限 20 条，标题 + 一句话。

## 10. `note.meta` 约定

```ts
type NoteMeta =
  | { type: "action"; action: "confirm_brief" | "skip_brief" | "request_more_directions" | "start_export" }
  | { type: "action"; action: "select_draft"; draftId: string }
  | { type: "action"; action: "revert"; manifestId: string; fromStage: Stage; toStage: Stage }
  | { type: "stage_changed"; from: Stage; to: Stage; reason: TransitionReason };

type TransitionReason =
  | "brief_confirmed" | "draft_selected" | "first_page_built"
  | "export_requested" | "export_done" | "reverted" | "recovered";
```

`note` 只给 UI 与审计，不进模型（`convertToLlm` 已过滤）；它同时是 §4.3 崩溃重建的数据源。

## 11. 事件

沿用 [agent-design.md](agent-design.md) 的 SSE 协议。新增或启用：

| 事件 | 触发 | 前端 |
| --- | --- | --- |
| `stage_changed` `{stage}` | 每次迁移（已有） | 阶段条 |
| `project_changed` | 状态文件或产物变化（已有） | 重拉项目快照 |
| `reverted` `{manifestId}` | 回退完成（§8，后做） | 版本列表、文件面板 |
| `export_progress` / `export_done` / `export_error` | 导出 job（依赖导出管线，后做） | 导出条 |

## 12. 实施顺序与验收

每步独立可测、可提交：

1. `StageSpec` 表（五份指令）+ `WorkflowState` 落盘 + `load`（含 note 重建与旧项目降级）。
2. `observe` 迁移表 + seq 幂等。
3. `canCall` 硬拦，接进 `createSession` 的 `guard`。
4. `apply` + `/actions` 扩展 + `note.meta`；迁移时自动 `setStageSection`。
5. 前端阶段条动作按钮与阶段对账。
6. `research` / `brief` 汇总（依赖 `web_*`、`ask_choice` 的 `details` 结构化）。
7. 快照 + manifest + `revert`（依赖 `build_page` 等工具）。
8. 导出双入口收敛（依赖渲染管线）。

**第 1–5 步不依赖任何未实现的工具**（硬拦按名字生效，`build_page` / `save_drafts` 的信号先用测试里的假 `tool_end` 驱动），可以先做完。

### 验收

- 迁移表**每条信号一条用例**；同一事件序列**重放两次**，状态与文件完全一致（幂等）。
- **杀进程重启**后阶段、`selectedDraftId`、`draftsReady` 不变；正常恢复和"状态文件被删后从 note 重建"两条路径都测。
- 硬拦：**每个阶段 × 每个被拦工具**一条用例；用 faux provider 验证模型被拦后**一次往返内**改对。
- 动作在错误阶段返回 `409` 且**不改状态**。
- 五份阶段指令各 ≤ 15 行，不含工具参数、状态文件格式、设计规范（可写一条结构检查）。
- （第 7 步）回退到任意 manifest 后，项目目录与当时逐字节一致，`stage` 正确。

## 13. 待定
## 13. 待定

> D1 / D2 已按建议落地（阶段名 `generate`、状态文件迁 `.ff/state/` 并兼容旧项目）。

| # | 问题 | 建议 |
| --- | --- | --- |
| D1 ✅ | 阶段名：保留现有 `research`，还是按 v0 把资料并入 `brief` 并新增 `generate`？ | **已按 v0**：资料采集本就发生在简报阶段，且 `generate` 是 `build_page` 硬拦的边界。代价：前端 `STAGES` 第二格要改（"资料"变成"生成"），"资料"保留为**页签**而非阶段，页签 `research` 不受影响 |
| D2 ✅ | 状态文件迁到 `.ff/state/`？旧项目怎么办？ | **已迁**。读取时若新路径不存在，回退读根目录旧文件并**一次性写入新路径**；之后不再读旧文件 |
| D3 | `skip_brief` 要不要给？ | 给，作为次按钮。不自动跳过——"够不够明确"让模型在对话里问一次，不让状态机猜 |
| D4 | 一个项目能有多个 session 吗？ | **一个项目一个 session**。阶段状态按项目存、产物目录也是项目级，多 session 会互相踩 |
| D5 | 动作在 run 进行中怎么处理？ | 追加 user 消息的动作走 `followUp`；`revert` 与 `start_export` 在运行中返回 `409` |
| D6 | 硬拦会不会误伤？ | 只拦 6 个昂贵或不可逆工具；`build_page` 在 `brief` / `directions` 被拦是**刻意的**，提前出页会让方向对比失去意义。先上线，观察模型被拦的频率再调 |

## 14. 本轮没做

已实现：§12 的第 1–5 步——五份阶段指令、状态落盘与恢复链、迁移表与幂等、阶段硬拦、动作入口与 `note.meta`、前端阶段条与选稿面板的动作。

未实现：

- 第 6 步：`research` / `brief` 的机械汇总（依赖 `web_*` 的结构化 `details`，工具还不存在）。
- 第 7 步：快照、manifest、`revert` 写入方与恢复（依赖 `build_page` 等工具的产出）。
- 第 8 步：导出 job、项目级互斥、导出双入口。
- 迁移 `start_export` / `revert` 两个动作：接口返回 `501`。
- `export_done` / `export_error` 信号在状态机里已实现，但没有生产者。
- 五份指令正文是初稿，没有用真实模型跑过"被拦后一次往返改对"之外的质量评估。
