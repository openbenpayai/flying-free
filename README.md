# flying-free agent 内核

`src/agent/`：在 [`@earendil-works/pi-agent-core`](https://github.com/earendil-works/pi) + `pi-ai` 1.6.0（精确锁）之上的一层薄装配。
设计依据：`../flying-free-new/agent-design-v1.md`（及 tool / skill / workflow 设计 v0）。

pi 拿走"循环 + provider"；这里自己写的是**会话、压缩、提示词、工具、回合级重试与溢出恢复**。

## 跑起来

```bash
npm install
npm run typecheck
npm test                       # faux provider，无网络
npm run cli -- --faux          # 端到端：发消息 → 流式 → 调工具 → 回填
npm run cli -- --provider anthropic --model <id> --prompt "…"   # 真实 provider（key 放 ~/.flying-free/keys.json）
```

## 模块

| 文件 | 职责 |
| --- | --- |
| `types.ts` | pi 类型的再导出 + 三种自定义消息（`note` / `summary` / `projectState`）+ `convertToLlm` |
| `kernel.ts` | `createKernel(deps)`：`new Agent()` + 全部 hook（压缩视图、`<project_state>`、阶段硬拦、技能兜底、输出截断脱敏、回合上限） |
| `session.ts` | Session：run 生命周期、订阅者屏障（先落盘再推 UI）、send / steer / followUp / abort、回合级重试、溢出恢复、阶段 section、手动 compact |
| `store.ts` | JSONL 只追加 + 崩溃恢复（半截末行截断、缺 toolResult 补 `isError`、尾部失败消息只在内存弹出） |
| `compaction.ts` | `buildView` 纯函数 + 切点选择 + 摘要调用（`retryAssistantCall`） |
| `prompt.ts` | 稳定前缀、`sections.stage`、`<project_state>` 渲染 |
| `stream.ts` | 唯一 provider 侧代码：包一层 `streamFn`（temperature / maxTokens / cacheRetention / timeout / retries），失败编码进流 |
| `models.ts` | `createModelRegistry`（Anthropic + OpenAI）、`keys.json` 的 `CredentialStore`、自定义 OpenAI 兼容端点 |
| `retry.ts` | 回合级重试 / 溢出 / 不可重试的判定与退避 |
| `events.ts` | pi 的 10 种事件 → 我们的 SSE 协议；`SessionBus`（单调 id、2000 条缓冲、`Last-Event-ID` 续传） |
| `tools/` | 路径守卫、并发闸门、fs 四个、`ask_choice`（挂起等用户）、`read_skill` |
| `skills/` | 扫描 `SKILL.md`、frontmatter、内容 hash、技能索引 |

## 与 agent-design-v1 的两处补全

1. **`SummaryMessage.keepTail`**（§5.2 / §11.1）。摘要永远追加在 transcript 尾部，视图要保留"切点之后的最近消息"就必须知道保留几条；只靠 `covers` 的 seq，视图函数拿不到位置。切点规则：候选是索引 ≥ 1 的 `user` 消息，取"保留区 ≤ 0.5 窗口"里最早的那个；全都超预算就只留最后一个 user 回合——保证压缩一定有产出，且 `toolCall` / `toolResult` 永不跨切点。
2. **leading system message 落盘**（§10.3）。pi 的循环不为构造时的 leading system message 发事件，所以新会话在 `restore()` 里自己落盘一次；盘上缺它时在内存里补（幂等，不改写历史）。

## 本轮没做（§20 第 7–11 步）

真实 provider 的回放 fixture、studio / web 工具、`spawn_subagents`、SSE server、阶段状态机（`guard` 与 `projectState` 已经是它的注入点）。
