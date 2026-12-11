import assert from "node:assert/strict";
import { test } from "node:test";
import { buildView, chooseKeepTail, planSummary, shouldCompact } from "./compaction.ts";
import { noteMessage, projectStateMessage, summaryMessage, type AgentMessage, type AssistantMessage } from "./types.ts";

const user = (text: string, timestamp = 0): AgentMessage => ({ role: "user", content: text, timestamp });
const system = (content: string): AgentMessage => ({ role: "system", content, timestamp: 0 });
const toolResult = (id: string): AgentMessage =>
  ({
    role: "toolResult",
    toolCallId: id,
    toolName: "read_file",
    content: [{ type: "text", text: "x".repeat(400) }],
    isError: false,
    timestamp: 0,
  }) as AgentMessage;
const assistantWithCall = (id: string): AgentMessage =>
  ({
    role: "assistant",
    content: [{ type: "toolCall", id, name: "read_file", arguments: {} }],
    api: "faux",
    provider: "faux",
    model: "m",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 0,
  }) as AgentMessage;

test("没有摘要时视图 = 全部消息（去掉旧 projectState）+ 新 projectState", () => {
  const view = buildView([system("前缀"), user("a"), projectStateMessage("旧状态"), user("b")], "新状态");
  assert.deepEqual(
    view.map((message) => message.role),
    ["system", "user", "user", "projectState"],
  );
  assert.equal(messageOf(view, 3).text, "新状态");
});

test("有摘要时：system 全留，摘要之前的消息只留保留区，旧摘要失效", () => {
  const messages: AgentMessage[] = [
    system("前缀"),
    system("阶段"),
    user("旧 1"),
    assistantWithCall("t1"),
    toolResult("t1"),
    user("旧 2"),
    summaryMessage("旧摘要", { fromSeq: 1, toSeq: 3 }, 0, 1),
    user("保留"),
    summaryMessage("新摘要", { fromSeq: 1, toSeq: 6 }, 1, 2),
    user("之后"),
  ];
  const view = buildView(messages);
  assert.deepEqual(
    view.map((message) => message.role),
    ["system", "system", "summary", "user", "user"],
  );
  assert.equal(messageOf(view, 2).text, "新摘要");
  assert.equal(messageOf(view, 3).content, "保留");
  assert.equal(messageOf(view, 4).content, "之后");
});

test("保留区的切点落在 user 消息上，toolCall 与 toolResult 不被拆开", () => {
  const conversation: AgentMessage[] = [
    user("u1"),
    assistantWithCall("t1"),
    toolResult("t1"),
    user("u2"),
    assistantWithCall("t2"),
    toolResult("t2"),
  ];
  for (const contextWindow of [1, 50, 400, 800, 1200, 5000, 100_000]) {
    const keepTail = chooseKeepTail(conversation, conversation.length, contextWindow);
    if (keepTail === 0) continue;
    const tail = conversation.slice(conversation.length - keepTail);
    assert.equal(tail[0]?.role, "user", `contextWindow=${contextWindow} 时切点不在 user 消息上`);
    const calls = tail.flatMap((message) =>
      message.role === "assistant" ? message.content.filter((block) => block.type === "toolCall") : [],
    );
    const results = tail.filter((message) => message.role === "toolResult");
    assert.equal(calls.length, results.length, `contextWindow=${contextWindow} 时配对被拆开`);
  }
  // 预算足够大：保留区从最后一个 user 边界开始（索引 0 之后必须留点东西给摘要）
  assert.equal(chooseKeepTail(conversation, conversation.length, 100_000), 3);
});

test("只有一条 user 消息时保留区为 0，全部进摘要", () => {
  const conversation: AgentMessage[] = [user("u1"), assistantWithCall("t1"), toolResult("t1")];
  assert.equal(chooseKeepTail(conversation, conversation.length, 100_000), 0);
});

test("找不到 user 边界时保留区为 0", () => {
  const conversation: AgentMessage[] = [assistantWithCall("t1"), toolResult("t1")];
  assert.equal(chooseKeepTail(conversation, conversation.length, 1_000_000), 0);
});

test("planSummary：没有可摘要的内容时返回 undefined", () => {
  assert.equal(planSummary([system("前缀")], 1000), undefined);
  const plan = planSummary([system("前缀"), user("u1"), user("u2")], 1);
  assert.ok(plan);
  assert.ok(plan.toSummarize.length > 0);
});

test("shouldCompact：优先用上一轮 usage，没有就按字符估算", () => {
  const assistant = {
    role: "assistant",
    usage: { input: 90, cacheRead: 10 },
  } as unknown as AssistantMessage;
  assert.equal(shouldCompact({ messages: [], contextWindow: 100, lastAssistant: assistant }), true);
  assert.equal(
    shouldCompact({
      messages: [],
      contextWindow: 100,
      lastAssistant: { role: "assistant", usage: { input: 10, cacheRead: 0 } } as unknown as AssistantMessage,
    }),
    false,
  );
  assert.equal(shouldCompact({ messages: [user("x".repeat(4000))], contextWindow: 100 }), true);
});

test("note 不参与视图里的保留区，但摘要之后的消息照常保留", () => {
  const view = buildView([user("u"), noteMessage("审计"), user("v")]);
  assert.deepEqual(
    view.map((message) => message.role),
    ["user", "note", "user"],
  );
});

const messageOf = (view: AgentMessage[], index: number): any => view[index];
