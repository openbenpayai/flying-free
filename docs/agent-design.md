# flying-free agent 内核设计（实现版）

> v1 是草案；本文只写**已经落地的**，并在每节末尾标出**与 v1 的差异**和**还没做的**。
> 依赖：`@earendil-works/pi-agent-core` / `pi-ai` / `pi-schema`，精确锁 `1.6.0`。

## 0. 一句话

pi 拿走"循环 + provider"这两块最没有产品差异的部分；**会话、压缩、提示词、工具、事件桥**这些属于创作台的部分自己写。内核只做一件事：接收用户消息 → 调模型 → 执行工具 → 回填结果 → 直到模型不再调工具。对外只暴露两样东西：**事件流**（给 UI）和 **transcript**（给持久化）。

## 1. 模块与职责

| 文件 | 职责 | 行数 |
| --- | --- | --- |
| `types.ts` | pi 类型再导出 + 三种自定义消息 + `convertToLlm` + usage 汇总 | 234 |
| `kernel.ts` | `createKernel(deps)`：`new Agent()` + 全部 hook | 225 |
| `session.ts` | run 生命周期、订阅者屏障、send/steer/followUp/abort、回合级重试、溢出恢复、手动 compact | 457 |
| `store.ts` | JSONL 只追加 + 崩溃恢复 | 194 |
| `compaction.ts` | `buildView` 纯函数 + 切点选择 + 摘要调用 | 206 |
| `prompt.ts` | 稳定前缀、`sections.stage`、`<project_state>` 渲染 | 88 |
| `stream.ts` | 唯一 provider 侧代码：包一层 `streamFn` | 83 |
| `models.ts` | 模型注册表、`keys.json` 凭据存储、自定义端点 | 149 |
| `retry.ts` | 回合级重试 / 溢出 / 不可重试的判定与退避 | 48 |
| `events.ts` | pi 事件 → SSE 协议；`SessionBus`（缓冲 + 续传） | 164 |
| `tools/` | 路径守卫、并发闸门、fs 四个、`ask_choice`、`read_skill` | 587 |
| `skills/` | 扫描 `SKILL.md`、frontmatter、内容 hash、技能索引 | 87 |
| `server/` | Hono 壳：REST 路由、SSE、会话注册表与空闲回收 | 474 |

## 2. 数据流

```text
REST 消息 → Session.send(text, policy)
  ├─ 运行中 → agent.steer() / agent.followUp()   （prompt() 运行中会抛错）
  └─ 空闲   → agent.prompt([userMessage])
        │
        ├─ transformContext   我们：压缩视图 + 清旧 projectState + 追加新的
        ├─ convertToLlm       我们：丢弃 note，summary / projectState → user
        ├─ streamFn           我们：补 temperature / maxTokens / cacheRetention / timeout / retries
        │      └─ pi-ai: models.streamSimple → provider → SSE
        ├─ message_update     我们：转 text_delta / thinking_delta / tool_call_delta
        ├─ message_end        我们：**先落盘 JSONL，再推 SSE**（屏障）
        ├─ 工具批次            pi：校验 → beforeToolCall（我们：硬拦 + 技能兜底）
        │                          → execute（我们：闸门 + 路径守卫）
        │                          → afterToolCall（我们：截断 + 脱敏）
        ├─ finishTurn         我们：回合上限（默认 60，设置 › 常规可改）
        ├─ prepareNextTurnWithContext   我们：超阈值则摘要，返回 { messages: [summary] }
        └─ agent_end          我们：汇总 usage / cost，发 run_end
              └─ run 落定后：回合级重试 / 溢出恢复 / 补一次压缩检查
```

**时序铁律**：重试、溢出恢复、压缩、弹失败消息，都必须在 run **落定之后**（`await agent.waitForIdle()`）做。运行中调 `prompt()` / `continue()` 会抛 "Agent is already processing"；运行中改 `state.messages` 会和循环持有的 context 副本不一致。

## 3. 类型层（`types.ts`）

整个系统的契约就是 pi 的类型。我们通过**声明合并**加三种自定义消息：

| 角色 | 落盘 | 进模型 | 用途 |
| --- | --- | --- | --- |
| `note` | ✅ | ❌ 丢弃 | 只给 UI / 审计（UI 动作、阶段迁移、溢出提示） |
| `summary` | ✅ | ✅ 映射成 `user`，包 `<conversation_summary>` | 压缩摘要 |
| `projectState` | ❌ **永不落盘** | ✅ 映射成 `user` | 每轮注入的易变状态 |

```ts
declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages {
    note: NoteMessage;
    summary: SummaryMessage;
    projectState: ProjectStateMessage;
  }
}
```

**`convertToLlm` 契约：不得抛错**，失败返回 `messages.filter(isLlmMessage)` 兜底。抛错会中断低层循环、事件序列不完整。

`projectState` 为什么单独一个角色：它由 `transformContext` 每轮注入到**视图**里，不进 `agent.state.messages`、不落盘。给它一个角色，`transformContext` 就能靠 `role` 把上一轮注入的旧副本清掉，不需要额外标记。

### 与 v1 的差异：`SummaryMessage.keepTail`

v1 §5.2 的 `SummaryMessage` 只有 `covers`。但摘要**永远追加在 transcript 尾部**，视图要保留"切点之后的最近消息"就必须知道保留几条——只靠 `covers` 的 seq，视图函数拿不到位置。所以加了 `keepTail: number`（视图里保留在摘要之前的最近消息条数，`0` = 只留 system + 摘要本身）。详见 §6。

## 4. 内核装配与 hook（`kernel.ts`）

`createKernel(deps)` 建 `new Agent()` 并接上 6 个 hook。**每个 hook 只放一件事**。

| hook | 我们的实现 | 契约 |
| --- | --- | --- |
| `transformContext` | `buildView(messages, renderProjectState(state))` | 不得抛错，失败返回原数组 |
| `convertToLlm` | 见 §3 | 不得抛错 |
| `beforeToolCall` | 阶段硬拦（`deps.guard`）+ 技能未读兜底 | 收到 `signal` 要自觉遵守 |
| `afterToolCall` | 截断（默认 30k 字符）+ 脱敏 | 覆盖是**字段级整体替换，无深合并** |
| `finishTurn` | 回合上限计数，超了发 `error` 事件并 `{action:"end"}` | `error` / `aborted` 是硬退出，决策被忽略 |
| `prepareNextTurnWithContext` | 超阈值则摘要，返回 `{ messages: [summary] }` | 慢（要调一次模型）；pi 会在它之后重新轮询 steer 队列 |

**`prepareNextTurnWithContext` 而不是 `prepareNextTurn`**：后者拿不到 turn 上下文（用不上 `usage`、也拿不到消息）。压缩需要"下一轮开始前"这个时机，所以不能放 `finishTurn`。

**`afterToolCall` 的坑**：`content` 一旦替换，`structuredContent` 会被 pi 丢弃——除非一起返回。实现里显式带上了。

**`identity` 必须显式设置**：pi 的默认身份是 `DEFAULT_AGENT_IDENTITY = { attribution: PI_ATTRIBUTION }`，也就是默认会向 provider 发"归因于 pi"的 header。默认传 `{ attribution: null }` 完全不发。

**`transformContext` 里为什么要清旧 `projectState`**：pi 每次请求前都会调它，如果不清，上一轮注入的状态块会堆在视图里。

### 我们补的三件事（pi 没有的）

1. **回合上限**：`finishTurn` 里计数，默认 `DEFAULT_MAX_TURNS = 60`；上限存在设置里（`settings.json` 的 `maxTurns`，1–500），设置改完通过 `Session.setMaxTurns` 立刻推到已开会话，提示文案里的轮数取当前值。
2. **工具并发闸门**：pi 的 parallel 模式对整批 `Promise.all`，**没有上限**。在工具工厂里统一套一层信号量（默认 4），abort 时 `acquire` 直接 reject。
3. **回合级重试与溢出恢复**：见 §7。

### 工具集固定

pi 每次请求前会 diff "transcript 声明的工具集"与"`state.tools` 可执行工具集"，不同就自动插一条 system 消息声明增删。**我们保持会话内工具集固定**，所以这条路径永远不触发、也不会有额外 system 消息——这是 prompt 缓存前缀稳定的前提之一。

## 5. 会话与持久化（`session.ts` / `store.ts`）

### 5.1 记录格式

```ts
type SessionRecord =
  | { type: "meta"; version: 1; sessionId; projectId; createdAt }
  | { type: "message"; seq; ts; message: AgentMessage }   // system/user/assistant/toolResult/note/summary
```

路径：`~/.flying-free/projects/<projectId>/sessions/<sessionId>.jsonl`。

- **不再有独立的 `summary` 记录**：摘要是一条 `role: "summary"` 的消息，`covers` 就在消息里。
- `projectState` **永远不落盘**（`appendMessage` 直接返回 `undefined`）。
- `revision`：任何落盘变化 +1。
- 写完 `datasync()`，保证"UI 看到的已经落盘"。

### 5.2 屏障：一个订阅者

`Agent.subscribe` 的监听器**按注册顺序被 await**，且计入 run 的落定。所以只有一个订阅者，在里面串行做：

```ts
case "message_end": {
  const seq = await this.persist(message);   // ① 先落盘并 flush
  if (assistant && stopReason === "error") this.recovery = planRecovery(...);  // 只做标记
  this.publishMessageEnd(message, seq);      // ② 再推 UI
}
```

**"UI 看到的"一定"已经落盘"**。把落盘和推 UI 拆成两个监听器会引入不必要的耦合；一个监听器里串行做，行为最可预测。

`message_end` 和 `agent_end` 由 Session 自己发（前者要先落盘再推且要带 `seq`，后者要汇总 usage/cost），所以 `toSessionEvent` 对这两种返回 `undefined`。

### 5.3 加载与崩溃恢复

`Session.open()` → `restore()`：

1. 读 JSONL；**最后一行不完整（崩溃）就丢弃并 `truncate` 文件**。
2. `repairTranscript`：assistant 里有 `toolCall` 但缺 `toolResult` → 给每个缺失的 id 补一条 `{content:"运行被中断，未执行", isError:true}` 并**落盘，不重跑**。补完后尾部是 `toolResult`，可以直接 `continue()` 续跑。
3. `dropFailedTail`：尾部是 `stopReason: "error" | "aborted"` 的 assistant → **只在内存里弹出**，磁盘保留（排障要用）。向前找的时候跳过尾部噪声（`note` / `system` / `projectState`）：阶段迁移会在 run 内往尾部追加 `stage_changed` note 和阶段 section，只盯"最后一条"会漏弹；遇到 `toolResult` / `user` / `summary` / 正常 assistant 就停（弹掉已有结果的 assistant 会留下孤儿 toolResult）。
4. **leading system message 落盘**（与 v1 的差异）：pi 的循环不为构造时的 leading system message 发事件，所以新会话在 `restore()` 里自己落盘一次；盘上缺它时在内存里补（幂等，不改写历史）。

### 5.4 run 生命周期

```ts
private async run(start) {
  this.busy = true; this.recovery = undefined; this.retryAttempt = 0; this.overflowRetried = false;
  const controller = new AbortController(); this.postRunAbort = controller;
  try {
    this.kernel.beginRun();          // 重置回合计数
    await start();                   // agent.prompt(...)
    await this.agent.waitForIdle();
    for (;;) {                       // 重试 / 溢出恢复循环
      const plan = this.recovery; this.recovery = undefined;
      if (!plan || controller.signal.aborted) break;
      if (!(await this.recover(plan, controller.signal))) break;
      await this.agent.waitForIdle();
    }
    if (!controller.signal.aborted) await this.compactAfterRun(controller.signal);
  } finally { this.busy = false; this.postRunAbort = undefined; }
}
```

`send()` 的排队语义：`busy` 时走 `agent.steer()`（`policy: "steer"`）或 `agent.followUp()`（默认 `followUp`），空闲时才 `agent.prompt()`。

`abort()` = `agent.abort()` + `postRunAbort.abort()` + `choices.cancelAll()`（打断挂起的 `ask_choice`）。

## 6. 压缩（`compaction.ts`）

**压缩只改"发给模型的视图"，不改 transcript。** 摘要是**一条消息**（自定义角色），视图是纯函数；磁盘仍然只追加。

### 6.1 视图（纯函数）

```ts
buildView(messages, projectState?) => [...systems, ...latestSummary, ...keepTail区, ...after, projectState?]
```

- **切点 = 最新 `summary` 消息的位置**；旧 `summary` 自动失效（只认最新一条）。
- **system 消息必须全留**：pi 的 prompt 与工具声明是从**所有** system 消息重放出来的（`getCurrentSystemMessage`），丢掉早期 system 消息等于丢掉工具声明和阶段 section。
- 旧的 `projectState` 清掉，新的追加在最后。

### 6.2 切点规则（`chooseKeepTail`）

切点必须落在一条 `user` 消息上，这样 `toolCall` 与它的 `toolResult` **永远在切点同一侧**，不会出现孤立配对。

- 候选切点：摘要位置之前、**索引 ≥ 1** 的 `user` 消息（索引 0 之后必须留点东西给摘要，否则压缩没有产出）。
- 取"保留区不超预算（`0.5 × contextWindow`）"里**最早**的那个。
- 全都超预算 → 只保留最后一个 user 回合（保证压缩一定有产出）。
- 没有候选（对话里只有一条 user 消息）→ 返回 `0`，全部进摘要。

### 6.3 触发

- 阈值 `COMPACT_THRESHOLD = 0.8`，保留区 `KEEP_RATIO = 0.5`。
- `shouldCompact`：优先用上一轮 `usage.input + usage.cacheRead`；`used <= 0` 时按 `chars / 4` 估算。
- 自动触发在 `prepareNextTurnWithContext`（拿得到上一轮 usage）。
- **run 结束时超阈值**不会触发（最后一轮没有"下一轮"）→ `compactAfterRun` 在 run 落定后补一次检查。
- 手动 `compact`（UI 动作）走同一条 `summarize` 路径。

### 6.4 摘要调用

pi-ai 的非流式接口 + `retryAssistantCall`（`{ enabled: true, maxRetries: 2, baseDelayMs: 1000 }`）。`SUMMARY_PROMPT` 固定五段：任务目标 / 已完成 / 关键决策与约束 / 产出物 / 当前状态与待办；不编造、路径与标识符原样保留、≤ 1500 字。空摘要抛错。

摘要模型：`options.summaryModel ?? options.model`，建议给便宜的。

## 7. 回合级重试与溢出恢复（`retry.ts` + `session.ts`）

### 7.1 判定（纯函数）

```ts
planRecovery(message, contextWindow):
  stopReason !== "error"        → undefined
  isContextOverflow(...)        → { kind: "overflow" }
  isRetryableAssistantError(...)→ { kind: "retry", errorMessage }
  否则                           → { kind: "fatal", errorMessage }
```

预算 `DEFAULT_TURN_RETRY`：`maxRetries: 3`、`baseDelayMs: 1000`、`maxAgentDelayMs: 60_000`。SDK 层 `maxRetries` 另设（Session 默认 `providerRetries: 1`），**不要两层都设很大**。

### 7.2 时序

订阅者在 `message_end` 且 `stopReason === "error"` 时**只做标记**（`this.recovery = planRecovery(...)`），run 照常硬退出。真正的恢复在 run **落定之后**：

**retry**：预算耗尽 → 发 `error{code:"retry_exhausted"}` 结束；否则发 `retry_scheduled{attempt, delayMs}` → `sleep(delayMs, signal)`（abort 立即返回 false）→ `dropFailedAssistant()`（内存弹出，磁盘保留；向前跳过尾部 note / system 噪声）→ 发 `retry_started` → `continueRun(signal, plan.errorMessage)`。

**overflow**：已重试过 → 发 `error{code:"context_overflow"}`；否则 `dropFailedAssistant()` → **强制压缩一次**（无视 0.8 阈值）→ 追加 `note("上一次请求因上下文溢出失败，已压缩")` → `continueRun()`。**只重试一次**。

**fatal**：发 `error{code:"provider_error"}` 结束。

`continueRun()` 的前置条件：`canContinue()` —— **与 pi 的实际约束对齐**（`pi-agent-core` 的 `Agent.continue()` / `runAgentLoopContinue`）：只拒绝两种 transcript——"没有可续的消息"（空 / 全是 system）与"尾部是 assistant"，否则发 `error{code:"cannot_continue"}`（文案带上尾部角色与原始 `errorMessage`）。

> 尾部是 `system`（阶段 section 在 run 内 steer 进来）/ `note` / `summary` / `projectState` **可以续**：发给模型的视图由 `transformContext`（`buildView`：system 全部提到最前 + 尾部追加 `<project_state>` → user）决定，请求尾部不会停在 system 上；不支持中途 system 的 provider 还会 `collapseSystemMessages` 再折一次。早期版本这里要求 `convertToLlm(messages).at(-1)` 必须是 `user` / `toolResult`，比 pi 严一档，会把"阶段迁移后立刻遇到瞬时故障"的自动重试误判成不可恢复。

**不在 `streamFn` 里做重试**：流一旦开始往外推增量，失败那次尝试的增量就收不回来了；流内重试会让 UI 看到"半截文本 + 重来一遍"。

## 8. Provider 层（`stream.ts` / `models.ts`）

### 8.1 唯一 provider 侧代码：包一层 `streamFn`

pi 的 `Agent` 只把 `sessionId` / `onPayload` / `onResponse` / `onProviderStreamEvent` / `transport` / `thinkingBudgets` / `maxRetryDelayMs` / `identity` / `apiKey` / `signal` / `reasoning` 传给 `streamFn`。**`temperature` / `maxTokens` / `cacheRetention` / `headers` / `metadata` / `timeoutMs` / `maxRetries` / `fetch` 都没有入口**，所以包一层：

```ts
createStreamFn(models, defaults): StreamFn => async (model, context, options) => {
  try { return await models.streamSimple(model, context, { ...options, /* defaults 补齐 */ }); }
  catch (error) { return errorStream(model, error); }   // 失败编码进流
}
```

**`StreamFn` 契约：不得抛错、不得 reject**。失败必须编码进返回的流（最终 `AssistantMessage.stopReason` 为 `"error"` / `"aborted"` 且带 `errorMessage`）。`errorStream()` 手工造一条这样的消息 + `createAssistantMessageEventStream()`。

### 8.2 模型注册表与凭据

```ts
createModelRegistry({ keysFile?, identity? })  // 凭据存储由 keys.json 提供
registerEndpointProvider(models, config)       // 设置页的端点：一个 provider（协议 + baseUrl + 密钥）挂多个模型
registerCustomEndpoint(models, config)         // 启动时注入的端点（同样支持 openai-completions / openai-responses / anthropic-messages）
```

`FileCredentialStore` 实现 pi-ai 的 `CredentialStore`（`read` / `list` / `modify` / `delete`）：`~/.flying-free/keys.json`（0600），按 providerId 一份凭据，`modify` 是唯一写路径且按 provider 串行化，写用临时文件 + `rename`。

只走子路径 import（`pi-ai/providers/anthropic` 等），避免把全部 provider 目录拉进 bundle。

## 9. 工具（`tools/`）

### 9.1 装配

```ts
createTools(deps: ToolDeps): StudioTool[]   // fs 四个 + ask_choice + read_skill，统一套闸门
```

`ToolDeps` 是**装配期闭包**，不是接口：pi 的 `execute` 只收 4 个参数（`toolCallId` / `params` / `signal` / `onUpdate`），没有 `ToolContext`。工具本身是无状态对象，测试时直接换 `deps`。

```ts
interface ToolDeps {
  projectDir: string;
  session: SessionView;   // { projectDir, markRead(abs), hasRead(abs) } —— 先读后写的依据
  bus: SessionBus;        // 发自定义事件
  choices: ChoiceRegistry;
  skills: SkillIndex;
  gate?: Semaphore; concurrency?: number;   // 默认 4
}
```

`StudioTool` = pi 的 `AgentTool` + 可选 `skill?: string`（使用前必须读的技能名）。

### 9.2 已实现的 6 个

| 工具 | `executionMode` | 关键约束 |
| --- | --- | --- |
| `read_file` | parallel（默认） | 带行号（`padStart(6)` + tab）；`offset`/`limit`；截断时提示"共 N 行，只显示到第 M 行"；图片（png/jpg/webp ≤ 5MB）返回 `ImageContent`；目录报错"用 list_dir" |
| `list_dir` | parallel | 可递归；**不跟随符号链接**（既不列内容也不递归）；上限 500 条 |
| `write_file` | **sequential** | **覆盖前必须先 `read_file`**；新建可以；自动建目录；原子写（临时文件 + rename）；`details.diff` 留痕 |
| `edit_file` | **sequential** | 先读后改；`oldString` 必须**恰好匹配一次**（除非 `replaceAll`）；空串/找不到/文件不存在都抛错 |
| `ask_choice` | **sequential** | 挂起等用户；取消时 `isError + terminate` |
| `read_skill` | parallel | 正文带 `<skill name hash>` 标记；找不到时列出可用技能 |

**统一规则**：

- **失败一律 throw**——pi 会把它变成 `isError: true` 的 `toolResult`，`error.message` 给模型。业务性失败（"页面还有 3 个 issue"）用正常返回。
- **必须响应 `signal`**：每个工具在 IO 前查 `signal.aborted`，抛 `abortError()`（`name = "AbortError"`）。
- **截断与脱敏不在工具里做**，统一在 `afterToolCall`（30k 字符 + `sk-*` / `Bearer` 遮蔽）。
- **`details` 是给 UI 的第二通道**，不进上下文。

### 9.3 路径守卫（`path-guard.ts`）

```ts
resolveInside(projectDir, relativePath):
  空串 → 抛错；绝对路径 → 抛错
  root = realpath(projectDir); target = resolve(root, relativePath)
  !isInside(root, target) → 抛错"路径越出项目目录"
  real = realpathOfNearestExisting(target)   // 目标不存在时向上找最近的已存在祖先
  !isInside(root, real) → 抛错"路径通过符号链接越出项目目录"
```

`realpathOfNearestExisting` 处理"要写的文件还不存在"的情况：向上找到最近的已存在祖先做 `realpath`，再把缺失的段拼回去——这样 `link/../../escape.txt`（`link` 是指向项目内的符号链接）仍能被拦住。

### 9.4 `ask_choice`：pi 没有挂起机制，我们自己搭

```ts
ChoiceRegistry.request(toolCallId, request, signal) → Promise<ChoiceAnswer>
  ① 登记 pending（toolCallId → { resolve, reject, cleanup }）
  ② bus.publish({ type: "choice_requested", toolCallId, question, allowMultiple, options })
  ③ await promise；signal abort 立即 reject(abortError())
```

`resolve(id, answer)` / `cancel(id)`（= `resolve(id, { selectedIds: [], cancelled: true })`）/ `cancelAll()` / `pendingIds()`。已结束的 id 再回答返回 `false`（REST 层转 409）。

取消时工具返回 `{ isError: true, terminate: true }`：**整批只有这一个调用时**，pi 会跳过下一轮模型调用、run 结束。同批还有别的工具时混合批次照常继续，可接受。

这是**模型问用户**，和权限无关——内核没有交互式权限确认。

### 9.5 还没做的 9 个

`build_page` `preview_sheet` `synth_voice` `synth_music` `render_video` `save_drafts` `web_search` `web_fetch` `spawn_subagents`（tool-design-v0 的 15 个清单里的剩余部分）。

## 10. 技能（`skills/`）

skill = **判断的载体**。按知识领域切、绑工具、按需加载。

```ts
loadSkills(dir): Promise<SkillIndex>   // 扫描 <dir>/<子目录>/SKILL.md；目录不存在返回空索引
parseSkill(source, fallbackName)       // frontmatter（name / description 必填）+ 正文 + sha256 前 8 位
skillTag(skill)                        // `<skill name="…" hash="…">\n正文\n</skill>`
viewHasSkill(messages, name, hash)     // 扫视图里的 toolResult 文本，找同名同 hash 标记
```

**三条加载路径**：

1. 模型主动 `read_skill` → toolResult 带标记。
2. `beforeToolCall` 兜底：工具声明了 `skill` 但视图里没有同名同 hash 标记 → **拦下**，发 `skill_loaded{via:"gate"}`，返回 `reason` = "该工具需要先读技能 X，内容如下：`<skill…>`，请按其要求重新调用"。一次往返，不中断循环。
3. 压缩把正文摘掉之后标记也没了 → 下次调用工具时**自动重新注入**。

**"读过"的判定以模型看得到的视图为准**（`safeView(context.messages)` 而不是 transcript），这样压缩后能自动重读；hash 变了也会强制重读。

**当前状态**：`src/agent/skills/` 下只有 `index.ts`，**没有任何 `SKILL.md`**——机制通了，内容是空的（skill-design-v0 要 4 个：`page-components` / `frame-markup` / `audio` / `video-export`）。

## 11. 提示词四层（`prompt.ts`）

| 层 | 内容 | 何时变 | 载体 |
| --- | --- | --- | --- |
| 稳定前缀 | 角色、创作台工作方式、设计规范、技能索引 | 整个 session | leading system message 的 `content` |
| 阶段 section | 当前阶段指令 | 阶段切换 | `{ role:"system", content:"", sections:{ stage: text } }` |
| skill 正文 | 领域判断 | 按需，读一次 | `read_skill` 的 toolResult |
| 易变状态 | 阶段、版本、文件、产物、资料摘要 | 每轮 | `projectState` 消息（视图层注入，不落盘） |

- **用 `sections` 不用 `content`**：`content` 是追加语义，阶段来回切换会把提示词撑爆；`sections` 按名替换。section 名 `STAGE_SECTION = "stage"`，**不要用整数型字符串**（JSON 对象会重排）。
- `setStageSection(text, stage?)`：运行中排进 steer 队列（带正常事件 → 自动落盘），空闲时直接 `append`。
- **`<project_state>` 放视图层而不是 system**：不进 transcript、不落盘、每轮刷新、**system 前缀完全不动 → 缓存前缀稳定**。
- 工具说明由 pi 从工具声明生成，`buildStablePrefix` 不重复；技能索引由 frontmatter 生成，避免手写漂移。

## 12. 事件与 SSE 协议（`events.ts` + `server/`）

### 12.1 映射

| pi 事件 | 我们的 SSE 事件 | 落盘 |
| --- | --- | --- |
| `agent_start` | `run_start { sessionId, model }` | 否 |
| `turn_start` / `turn_end` | `turn_start` / `turn_end { turn }` | 否 |
| `message_start` | `message_start { role }` | 否 |
| `message_update` | 按 `assistantMessageEvent.type` 拆：`text_delta` / `thinking_delta` / `tool_call_start` / `tool_call_delta` | 否 |
| `message_end` | `message_end { message, seq }` | **是**（先落盘再发） |
| `tool_execution_start` | `tool_start { toolCallId, toolName, args }` | 否 |
| `tool_execution_update` | `tool_update { toolCallId, partialResult }` | 否 |
| `tool_execution_end` | `tool_end { toolCallId, toolName, result, isError, durationMs }` | 否 |
| `agent_end` | `run_end { stopReason, usage }` | 否 |

**我们自己发的**（pi 不管，走同一个 `bus`）：`summary` `stage_changed` `choice_requested` `choice_resolved` `skill_loaded` `retry_scheduled` `retry_started` `error`。

**坑**：`message_update.message` 是**共享的"至今为止"对象**，不是事件时刻的快照（`partial` 会随后续 delta 继续变）。转发时只取 `assistantMessageEvent.delta` / `contentIndex`，**不要缓存 partial**。`start` / `*_end` 的权威内容在 `message_end` 里，所以 `toSessionEvent` 对它们返回 `undefined`。

### 12.2 `SessionBus`

- 单调 `id`（从 1 开始）+ 环形缓冲（默认 2000 条）。
- `replay(afterId)`：`afterId >= lastId` → 空、不 reset；`afterId < oldest.id - 1` → 空 + `reset: true`（调用方必须从 JSONL 重建）；否则补发 `id > afterId` 的事件。
- 订阅者抛错不影响 run（`try/catch` 吞掉）。

### 12.3 SSE 传输约定

- 先发 `event: open`（带 `revision`）；`id:` 行给 `Last-Event-ID`；断线重连从缓冲续传，缺口发 `event: reset { reason: "buffer_gap", after }`。
- heartbeat 30s（`event: ping`）。
- `tool_update` 服务端合并 150ms（同 `toolCallId` 只发最后一条）；队列积压 > 500 时丢中间态（保留最新 250 条里的非 `tool_update` + 最新 `tool_update`）。
- 只监听 `127.0.0.1`；局域网访问要另加密码，这里不做。
- **没有订阅者且空闲 30 分钟**的会话自动回收（回收前 `close()` flush JSONL）；有订阅者或 `isRunning` 时不回收。

### 12.4 REST 路由

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/health` | `{ ok, sessions: [...] }` |
| POST | `/api/sessions` | 新建 `{ projectId?, projectDir?, provider?, model? }` |
| GET | `/api/sessions/:id` | transcript 快照 + `revision` + `running` + `pendingChoices` |
| POST | `/api/sessions/:id/messages` | 发消息 `{ text, policy? }`，**202 立即返回**（不等 run 结束） |
| POST | `/api/sessions/:id/abort` | 停止（含挂起的 `ask_choice`） |
| POST | `/api/sessions/:id/choices/:toolCallId` | 回答 `{ selectedIds }` 或 `{ cancel: true }`；已结束 → 409 |
| POST | `/api/sessions/:id/actions` | `{ type: "compact" }` / `{ type: "set_stage", stage, instruction }` |
| DELETE | `/api/sessions/:id` | 回收会话（flush JSONL），之后 404 |
| GET | `/api/sessions/:id/events` | SSE |

错误：`HttpError(status, message)` → `{ error }`；其余异常 → 500。

## 13. 安全

- **路径**：`resolveInside` 做 `resolve` + `realpath`，所有 fs 工具共用，越界抛错。
- **网络**：服务只监听 `127.0.0.1`。
- **密钥**：`~/.flying-free/keys.json`（0600）；**不写进 transcript、不进日志、不进 `details`**。
- **身份**：显式传 `identity`，默认 `{ attribution: null }`，不发 pi 的归因 header。
- **bash**：**不给模型**。
- **留痕**：每次写文件在 `details.diff` 里记 diff 摘要（头尾公共部分裁掉，只数中间变化）。
- **`afterToolCall` 脱敏**：工具结果进模型前统一过一遍（截断 + `sk-*` / `Bearer` 遮蔽）。

## 14. 升级策略与耦合点

**策略**：`package.json` 精确锁版本，升级是显式 PR；**不 fork、不 patch**，行为差异一律用 hook / 包装 `streamFn` / 自定义消息表达；升级时先跑全部单测（faux provider 无网络可跑），再跑一次真实端到端。

**耦合点清单（升级时逐条检查）**：

| 耦合点 | 位置 | 看什么 |
| --- | --- | --- |
| `AgentEvent` 的 10 种事件与字段 | `events.ts` | 新增/改名事件；`assistantMessageEvent` 的形状 |
| `AgentTool` / `AgentToolResult` 字段 | `tools/*` | `execute` 签名；`details` / `structuredContent` / `terminate` 语义 |
| `CustomAgentMessages` 声明合并 | `types.ts` | 接口名与合并方式 |
| `SystemMessage.sections` 重放语义 | `prompt.ts` | `getCurrentSystemMessage` 是否仍按名替换 |
| 工具声明 diff | `kernel.ts` | 是否仍只在工具集变化时产生 system 消息 |
| `finishTurn` / `prepareNextTurn` 返回值 | `kernel.ts` / `compaction.ts` | `{action:"end"}`、`{ messages }` |
| `StreamFn` 契约 | `stream.ts` | "不得抛错、失败编码进流"是否仍成立 |
| transcript 磁盘格式 | `store.ts` | 消息角色/字段变化 → 旧 session 文件兼容 |
| `Usage` / `cost` 形状 | `types.ts` / `events.ts` | 字段名与"目录价 vs 实报"语义 |
| `identity` / `ClientIdentity` | `kernel.ts` | 默认归因行为 |

## 15. 测试

### 15.1 框架与运行

```bash
npm run typecheck     # tsc --noEmit
npm test              # node --experimental-strip-types --test "src/**/*.test.ts"   → 58 个用例
npm run cli -- --faux    # 无网络端到端：发消息 → 流式 → 调工具 → 回填
```

- **Node 自带 test runner** + `node:assert/strict`，无额外依赖。
- **faux provider 用 pi-ai 的**（`fauxProvider` / `setResponses` / `fauxAssistantMessage` / `fauxToolCall` / `tokensPerSecond` 模拟流式 / `state.callCount`），**不自己写**。
- **真 HTTP + 真 SSE**（`server.test.ts`）：会话用 faux provider（无网络），但 HTTP / SSE / 续传 / 背压都是真的。
- **真实 provider 路径**（`provider.test.ts`）：起本地 HTTP 端点，按 Anthropic Messages 与 OpenAI Chat Completions 两种 SSE 协议回放脚本化响应，把 pi-ai 适配器 → `streamFn` → `Agent` → `Session` 整条链路跑一遍。

### 15.2 测试辅助（写新测试时照抄）

**`session.test.ts` 的 `harness(options, fauxOptions)`** —— 返回 `{ session, faux, models, projectDir, sessionsDir, events, open, file }`：

```ts
const h = await harness(
  { maxTurns: 2, maxToolOutputChars: 200, tools: [...], skills: {...} },   // Partial<SessionOptions>
  { tokensPerSecond: 1 },                                                  // faux 流式速度
);
h.faux.setResponses([fauxAssistantMessage([fauxToolCall("read_file", { path: "a.txt" })]), fauxAssistantMessage("完成")]);
await h.session.send("…");
// h.events 是 SessionEvent[]（已订阅 bus）
// h.file 是 sessionsDir/s1.jsonl
// h.open() 重新打开同一个 session（测恢复）
```

要点：`retry` 默认 `{ baseDelayMs: 1, maxRetries: 2, maxAgentDelayMs: 10 }`（测试不能真等 1s）；`projectDir` / `sessionsDir` 都是 `mkdtemp` 的临时目录。

常用断言小工具：`textOf(message)`（取 assistant 文本块）、`lastAssistant(session)`、`toolEnds(events)`、`errorEvents(events)`、`runEnd(events)`。

**`tools.test.ts` 的 `makeDeps()`** —— 返回 `{ deps, projectDir, bus, choices }`，`session` 是内存里的 `Set` 实现的 `SessionView`，`skills` 是空索引。

**`server.test.ts` 的 `startTestServer(responses, fauxOptions)` / `openStream(base, id, headers)`**：

```ts
const server = await startTestServer([fauxAssistantMessage("你好")]);
const id = await createSession(server.base);
const stream = await openStream(server.base, id);         // 逐帧收集 SSE
await stream.waitFor((frame) => frame.event === "open");
await stream.waitFor((frame) => frame.data.includes('"run_end"'));
stream.envelopes();                                        // SessionEventEnvelope[]
await stream.stop();                                       // AbortController 断开
await server.close();                                      // closeAllConnections + registry.closeAll
```

**`provider.test.ts` 的 `startEndpoint(kind)`** —— 返回 `{ baseUrl, captured, failWith429, close }`：`captured` 记录每个请求的 url / headers / body；`failWith429 = n` 让前 n 个请求返回 429；`kind` 决定回放 Anthropic 还是 OpenAI 的 SSE 报文。

### 15.3 现有用例清单（58 个）

#### `session.test.ts`（22）—— 会话与循环

| 用例 | 断言要点 |
| --- | --- |
| 发消息 → 流式 → 落盘 → run_end；UI 看到 message_end 时已经落盘 | 订阅者里同步 `readFileSync` 检查 `"seq":N` 已存在；只有 1 条 system 消息 |
| 工具往返：写文件 → 读文件 → 文本 | 文件内容正确；2 个 `tool_end` 都 `!isError` |
| 工具不存在 / 校验失败 → isError 的 toolResult，循环不中断 | 2 个 `tool_end` 都 `isError`；`/not found/`；循环继续到"继续" |
| length 截断的工具调用整批不执行 | 文件不存在；`tool_end` 全 `isError`；`/output token limit/` |
| 回合上限：finishTurn 计数并结束 run | `maxTurns: 2` → 只有 2 条 assistant；`error.code === "max_turns"` |
| abort：硬退出，不重试 | `run_end.stopReason === "aborted"`；无 `retry_scheduled`；无 `error` |
| 回合级重试：失败消息留盘、内存弹出，重试后成功 | 有 `retry_scheduled{attempt:1}` + `retry_started`；内存里没有 error 的 assistant；**磁盘里有** `429 rate limit exceeded` |
| 重试预算耗尽 → error 事件 | 3 次 503 → `error.code === "retry_exhausted"` |
| 运行中阶段迁移后瞬时失败：跳过尾部阶段 section，照常重试成功 | 选择卡挂起时 `appendNote` + `setStageSection`（走 steer）→ 盘上 `toolResult → system → 失败 assistant`；仍有 `retry_started`、无 `error`、内存里没有失败 assistant |
| 失败 assistant 之后状态机又补了 note：照样弹掉并续跑 | 失败消息一落盘就往尾部补 note → 仍 `retry_started`、无 `error`、最终成功 |
| cannot_continue：尾部是 assistant 时带上原始错误 | 失败后追一条正常 assistant → `error.code === "cannot_continue"`；文案含 `assistant` 与原始 `429 rate limit exceeded` |
| 上下文溢出：强制压缩 + note + 重试一次 | 有 `summary` 消息、有含"上下文溢出"的 `note`、有 `summary` 事件；最终成功 |
| 不可重试的错误直接结束 | `invalid api key` → `error.code === "provider_error"`；无 `retry_scheduled` |
| 先读后写由工具层强制 | 覆盖未读过的文件 → 文件不变；`tool_end` 结果 `/必须先 read_file/` |
| 工具输出在 afterToolCall 里统一截断 | `maxToolOutputChars: 200` → 结果文本 < 400 且含"已截断" |
| 技能兜底：没读过就拦下并注入正文，读过之后放行 | 第 1 次 `isError` 且结果含技能正文；第 2 次放行；有 `skill_loaded{via:"gate"}` |
| 运行中追加消息走 followUp 队列 | 2 条 user；`faux.state.callCount === 2` |
| 手动 compact：追加一条 summary 消息并落盘 | `summary.text` 正确；`messages.at(-1).role === "summary"`；磁盘里有 |
| 重新打开：从 JSONL 恢复，leading system 不重复 | 消息数一致；只有 1 条 system；assistant 文本保留 |
| 崩溃恢复：缺 toolResult 时补一条 isError 并落盘，不重跑 | 手工抹掉文件里的 toolResult 行 → 重开后尾部是 `isError` 的 toolResult，含"运行被中断" |
| run_end 汇总 usage / cost | `stopReason === "stop"`；`usage.totalTokens > 0`；`costUsd` 是 number |
| ask_choice：用户取消时 isError + terminate，run 结束 | 有 `choice_requested`；`tool_end.isError` 且 `result.terminate`；`callCount === 1`；尾部是 toolResult |

#### `compaction.test.ts`（8）—— 纯函数

| 用例 | 断言要点 |
| --- | --- |
| 没有摘要时视图 = 全部消息（去掉旧 projectState）+ 新 projectState | roles = `[system, user, user, projectState]` |
| 有摘要时：system 全留，摘要之前的消息只留保留区，旧摘要失效 | 两条 system 都留；只认最新摘要；保留区 1 条 + 之后 1 条 |
| 保留区的切点落在 user 消息上，toolCall 与 toolResult 不被拆开 | **参数化**：7 个 `contextWindow`（1 / 50 / 400 / 800 / 1200 / 5000 / 100000）都满足"切点首条是 user"且"toolCall 数 == toolResult 数" |
| 只有一条 user 消息时保留区为 0，全部进摘要 | `chooseKeepTail === 0` |
| 找不到 user 边界时保留区为 0 | 同上 |
| planSummary：没有可摘要的内容时返回 undefined | 只有 system → `undefined`；有 user → `toSummarize.length > 0` |
| shouldCompact：优先用上一轮 usage，没有就按字符估算 | `usage.input + cacheRead` 决定；无 usage 时按 `chars/4` |
| note 不参与视图里的保留区，但摘要之后的消息照常保留 | roles = `[user, note, user]` |

#### `store.test.ts`（10）—— 持久化与恢复

| 用例 | 断言要点 |
| --- | --- |
| 追加与重新打开：记录、seq、revision | `records[0].type === "meta"`；seq 从 1 递增；`revision === 3`；重开后 `nextSeq === 3` |
| projectState 永远不落盘 | `appendMessage` 返回 `undefined`；文件里不含 `projectState` |
| 崩溃留下的半截最后一行：丢弃并截断文件 | 追加半截 JSON → 重开后消息数不变，**文件字节与之前完全一致** |
| 并发追加串行化，seq 不重复 | 20 个并发 `appendMessage` → seq 恰好是 1..20 |
| repairTranscript：缺 toolResult 的 toolCall 补一条 isError，不重跑 | 2 个 toolCall 只有 1 个 toolResult → 补 1 条，`toolCallId === "t2"`、`isError`、尾部是 toolResult |
| dropFailedTail：只弹出尾部失败 / 被中断的 assistant | `error` / `aborted` 弹出；`stop` 保留 |
| dropFailedTail：尾部噪声（note / system / projectState）不挡住失败 assistant | `[user, failed, note, system]` → 弹出 failed、噪声保留 |
| dropFailedTail：连续失败的 assistant 一并弹出，遇到 toolResult / user 就停 | 多条失败（中间夹 note）全弹；后面跟着 toolResult 的失败 assistant **不弹**（否则孤儿 toolResult） |
| dropFailedTail：输入数组不被改写 | 调用后原数组长度不变 |
| 文件不存在时创建并写入 meta | 空文件 → `records.length === 1` |

#### `types.test.ts`（3）—— 消息映射

| 用例 | 断言要点 |
| --- | --- |
| note 不进模型，summary / projectState 映射成 user 消息 | 6 条 → 5 条；`summary` 包 `<conversation_summary>`；`projectState` 原样成 user |
| 自定义消息判定 | `isCustomMessage(note)` true；user false |
| messageText 覆盖四种角色 | user / system / toolResult |

#### `tools/tools.test.ts`（8）—— 工具层

| 用例 | 断言要点 |
| --- | --- |
| 路径守卫：越界、绝对路径、符号链接越界都抛错 | `../outside.txt` / `/etc/passwd` / 空串 / `link/../../escape.txt`（软链）都抛错；正常路径解析成绝对路径 |
| read_file：带行号、offset / limit、目录报错 | 行号格式 `"     1\tone"`；`offset:2, limit:1` → 截断提示 + `details.truncated`；目录报"是目录"；缺文件抛错；`hasRead` 置位 |
| read_file：图片返回 ImageContent，超过 5MB 报错 | `content[0].type === "image"`、`mimeType === "image/png"`；5MB+1 抛错 |
| write_file：覆盖前必须先读；新建可以；自动建目录 | 新建 `nested/dir/a.txt` → `created: true`；未读过的已有文件抛错；读过后可覆盖、`created: false`、`diff` 精确 |
| edit_file：先读后改、唯一匹配、replaceAll、找不到 | 未读 / 匹配 2 处 / 找不到 / 空 oldString / 文件不存在 都抛错；单次 `replacements: 1`；`replaceAll` → `replacements: 2` 且文件内容正确 |
| list_dir：递归、不跟随符号链接 | 平铺只列 `sub`（不含 `link`）；递归列 `["sub", "sub/a.txt"]` |
| 并发闸门：上限生效，abort 时 acquire 直接 reject | `createSemaphore(2)` + 6 个并发 → `peak === 2`；已 abort 的 signal → `AbortError` |
| ChoiceRegistry：发事件 → resolve / cancel / abort | `choice_requested` 事件；resolve 返回 true / 重复 resolve 返回 false；cancel → `{cancelled: true}`；abort → `AbortError`；`pendingIds()` 清空 |

#### `provider.test.ts`（6）—— 真实 provider 链路

| 用例 | 断言要点 |
| --- | --- |
| `anthropic` 适配器：鉴权、工具声明、流式解析、usage / cost、工具执行 | `x-api-key: test-key`；无 `http-referer` / `x-openrouter-title`；`body.stream === true`；声明的 6 个工具名精确匹配；`max_tokens > 0`；system 含"创作台"；第二轮请求带工具结果；`usage.output === 3`；`cost.total > 0` |
| `openai` 适配器：同上 | `authorization: Bearer test-key`；其余同上 |
| 429：SDK 层不重试，我们的回合级重试接手 | `providerRetries: 0` → 只有 2 个请求；有 `retry_scheduled` + `retry_started`；2 个 `run_end`（`error` → `stop`） |
| 没有 key：streamFn 不抛错，失败编码进流，run 以 error 事件结束 | 1 个 `error{code:"provider_error"}`；**`captured.length === 0`**（没 key 就不发请求） |
| identity：默认归因于 pi，我们传 attribution: null 之后不再发 | `getAttributionHeaders(target, piDefault)["HTTP-Referer"]` 存在；传 `{attribution: null}` 后为空对象 |
| keys.json：读写、串行化、0600 | `read` / `modify` / `list` / `delete`；`modify` 返回 `undefined` = 不改；文件权限 `& 0o777 === 0o600` |

#### `server/server.test.ts`（7）—— HTTP + SSE 集成

| 用例 | 断言要点 |
| --- | --- |
| 建会话 → SSE 收事件 → 发消息 → run_end | 200 + `text/event-stream`；先收 `open` 帧；发消息返回 202；有 `text_delta` + `run_end`；**id 单调递增且不重复** |
| Last-Event-ID 续传：只补发断开之后的事件 | 断开 → 再跑一轮 → 带 `last-event-id` 重连：无 `reset` 帧；有补发；补发的 id 全部 `> lastId` |
| 未知会话 404；空消息 400；未知动作 400 | 三个状态码 |
| actions：set_stage 换阶段指令，compact 追加摘要 | 两个动作都 200；`compacted === true`；快照里有 `summary` 和 `system` |
| ask_choice：SSE 收到 choice_requested，REST 回答后工具继续；重复回答 409 | 从 SSE 事件里取 `toolCallId` → POST 回答 200 → 重复回答 409 → `run_end`；快照含"你选了 B" |
| abort：打断挂起的 ask_choice，run 以 aborted 结束 | abort 200；收尾 `run_end`；`tool_end.isError === true`；`callCount === 1`；`running === false`；`pendingChoices === []` |
| DELETE 回收会话，之后 404 | 200 → 404 |

### 15.4 待补的测试（按优先级）

**A. 阶段状态机（现在完全没有，因为状态机还没做）**

- `beforeToolCall` 阶段硬拦：每个阶段 × 每个被拦工具一条用例（workflow-design §2 的硬拦清单）。
- 硬拦返回的 `tool_result` 能让模型在**一次往返内**改对（用 faux provider 跑一遍）。
- 迁移表 `observe` 每条信号一条用例；**重复投递不重复迁移**（seq 幂等）。
- 杀掉进程后重启，阶段 / `selectedDraftId` / `draftsReady` 与崩溃前一致（正常恢复 + `note` 重建两条路径都测）。

**B. 技能（机制有，内容空）**

- 压缩后标记消失 → 下次调用工具**自动重新注入**。
- hash 变了 → 强制重读。
- 4 篇 `SKILL.md` 正文的 CI 结构检查（skill-design §11 第一条）。

**C. 回放 fixture（`--record` 能力有，`src/` 下没有任何 fixture 目录）**

- 用 `onPayload` / `onResponse` / `onProviderStreamEvent` 录真实厂商的原始流，回放覆盖：**断流**、**429**、**工具参数截断**、**thinking 与工具交错**、**usage 与缓存计费**。

**D. 真实 key 端到端（README 已标为未做）**

- 第 7 步只验证到本地假端点；两条适配器路径、鉴权、usage/cost、429 重试都已验证，缺一次真 key 的请求。
- 抓一次真实请求，确认 header 里没有 pi 的归因（`identity` 生效）。

**E. 压缩与提示词的边界**

- 压缩配对：`buildView` 之后再 `convertToLlm`，不能出现孤立 `toolCall`。
- 阶段 section 来回切换多次，提示词不膨胀（`sections` 按名替换）。
- `transformContext` 抛错时返回原数组（契约：不得抛错）。

**F. 工具（每加一个工具照 `tools.test.ts` 的模式配）**

- 参数校验、路径越界、先读后写、截断、abort——每个工具至少这五条。
- `build_page` 的 `page.json` 校验失败时返回**结构化错误**，模型一次往返能改对。
- 缺 ffmpeg / Chrome 时给出可执行的安装建议，不抛裸异常。

**G. 端到端**

- `cli.ts` 跑通一次完整生成（简报 → 方向 → 生成）——现在 faux 只跑到"列目录 + 写 hello.txt"。
- 同一事件序列重放两次，状态与文件完全一致。

### 15.5 验收标准对照

| 标准（agent-design-v1 §20） | 状态 |
| --- | --- |
| `cli.ts` 不开界面跑通一次完整生成（简报 → 方向 → 生成） | ❌ 只跑到"列目录 + 写 hello.txt" |
| §7.3 对照表里"我们要补的"每一项都有单测 | ✅ 回合上限、闸门、重试、溢出、abort 都有 |
| 两个真实 provider 各有回放 fixture | ⚠️ 有本地假端点的实时回放，**没有录制的 fixture 文件** |
| lockfile 有 pi-agent-core / pi-ai / pi-schema（精确 1.6.0），没有 pi-coding-agent / pi-tui / pi-mcp / pi-codemode | ✅ |
| 单文件不超过 800 行 | ✅ 最大 457（`session.ts`） |
| `src/agent/` 自研代码 ≤ 2k 行 | ❌ **2648 行** |
| 抓一次真实请求，确认 header 里没有 pi 的归因 | ⚠️ 只在本地假端点上验证过 |
| 保留 `THIRD_PARTY_NOTICES`（pi 三个包均为 MIT） | ❌ 缺失 |

## 16. 本轮没做

- **工具**：`build_page` `synth_music` `save_drafts`（`web_search` / `web_fetch` / `synth_voice` / `spawn_subagents` 见 §17，`preview_sheet` 见 §18，`render_video` 已落地）。
- **render 管线整块**（render-design-v0 的 14 步）：`schema.ts` / `catalog()` / `__ff` 运行时 / 10 个组件 / Chrome 逐帧截图 / ffmpeg 编码 / TTS / 配乐 / 数值检查。
- **技能正文 0 篇**：`src/agent/skills/` 下只有 `index.ts`。
- **前端整块**（front-design-v0 的 12 步）：`src/` 下只有 `agent/` 和 `server/`，SSE 协议已就绪但没有消费方。
- **`THIRD_PARTY_NOTICES`**。

## 17. 联网工具、配音与子代理（v1 §13 / tool-design §3 的落地）

| 文件 | 职责 |
| --- | --- |
| `tools/web.ts` | `web_search`（Bocha / Tavily / Serper，按设置里的地址域名识别）、`web_fetch`（HTML → 文本）。`details.results` 一律是 `{ title, url, snippet }[]` |
| `tools/voice.ts` | `synth_voice`：MiniMax `t2a_v2`，十六进制音频写进项目目录（原子写 + 路径守卫） |
| `tools/subagent.ts` | `spawn_subagents`：并发闸门（默认 3，上限 5，最多 8 个任务）、参数校验、汇总每个子任务的结论 |
| `subagent.ts` | `runSubagent`：独立 `Agent`、受限工具集、`sub/<toolCallId>-<index>.jsonl`、父 abort → 子 abort |

密钥每次调用时现读（`ToolDeps.appKeys`，由 server 传 `readAppKeys`），设置里改了立刻生效；工具结果里不带密钥。

**与 v1 §13 的差异**：

- **子代理的流式事件不转发进主 SSE 流**。只发 `subagent_start` / `subagent_end`（带 `parentToolCallId`、index、label、ok、durationMs），前端据此在父工具卡片下画"子任务条"。完整 transcript 落 `sub/`。理由：把子代理的 token 流混进主对话流会淹没对话，前端要的也只是进度。
- **子代理复用 `createKernel`**（`projectState` 改为可选），所以回合上限（20）、输出截断脱敏、`identity` 与父一致；子代理自己的 `SessionBus` 只把 `project_changed` 与 `error` 转给父。
- **工具集** = `read_file` `list_dir` `web_search` `web_fetch`，`canWrite` 的任务再加 `write_file` `edit_file`；永远没有 `spawn_subagents`（禁止递归）、`ask_choice`（不能提问）、`synth_voice`。父会话停用的工具子代理同样不可用。
- **返回**：每个子任务的最后一条 assistant 文本（截断到 4000 字符）+ 是否出错；一个失败不影响其它，工具本身不报错，`details.failed` 标出失败数。
- **`web_fetch` 的安全边界**（v1 没写）：只许 http(s)、不许带账号密码、localhost / `.local` / `.internal` 直接拒绝、域名解析出的**每个** IP 都必须是公网地址（挡内网与 `169.254.169.254`）、重定向逐跳复查、上限 3 跳 / 2MB / 15 秒、非文本 `content-type` 拒绝。

**已验证**：faux 模型下 9 条用例（并行、并发上限、只读 / 可写、失败隔离、父 abort、参数校验、工具集）；真实端点跑通一次并行双子任务（各约 3.7 秒，摘要与子 transcript 都在）。**没验证**：TTS 没有真实 key；搜索三家只有假响应。

## 18. 页面契约与自检（`preview_sheet`）

手写单文件 HTML 是当前唯一的出页路径（没有 `build_page`），所以"页面长什么样、能不能正确出片"靠两件事兜住。

**契约写进稳定前缀**（`prompt.ts` 的「页面契约」，整个 session 不变、不占阶段指令的行数）：固定 16:9 画幅（预览 1280×720 等比缩放不滚动、导出 1920×1080）、尺寸用 vw / vh、`<html data-duration-ms>`、不引外网（导出拦截一切 http(s) / ws(s)）、声音用 `window.__ff.meta` 声明。阶段指令只在「生成 / 修改」各加一行"写完用 `preview_sheet` 自检"。

**自检工具** `preview_sheet`（`tools/sheet.ts` → `render/sheet.ts`）：

| 步骤 | 做法 |
| --- | --- |
| 打开页面 | 复用 `ChromePage`：同一条虚拟时间 + 拦截外网 + 画幅预设；页面声明了 `__ff.meta` 画幅就按页面的来 |
| 定时长 | 复用 `planDuration`，所以拼图覆盖的就是成片时长 |
| 截帧 | 在虚拟时间上等间隔取 N 帧（1–12，默认 6，含首帧与末帧） |
| 拼图 | 第二个页面把 N 帧排成网格（列数 √N 向上取整，每格保持画幅比例，带时刻标签），截一张 JPEG |
| 返回 | 一段文字（画幅、时长来源、被拦截的外网请求、页面报错）+ 一张 `ImageContent` 拼图 |

- **只读**：截图与拼图都在系统临时目录，用完删掉；项目目录不变，不发 `project_changed`。
- **只依赖 Chrome**（`deps.ts` 的 `findChrome`），不需要 ffmpeg / ffprobe。
- **阶段硬拦**：简报 / 方向阶段不可用（`workflow.ts` 的 `EXPENSIVE`），有页面之后才放行；不产生任何阶段迁移。
- **成本**：拼图 1600 像素宽、JPEG q72（实测 6 帧约 50KB）；帧数越多越贵，所以默认 6 帧。

**已验证**：单测覆盖取样时刻、网格布局、拼图 HTML、画幅重开、越界 / 缺页 / 取消；真实 Chrome 跑通一次 4 帧拼图（约 1.7 秒，带出 `console.error`，项目目录不变）。**没验证**：不同 provider 对 toolResult 里图片的支持（`read_file` 读图已经是同一条路径）。
