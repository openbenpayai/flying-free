import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dropFailedTail, repairTranscript, SessionStore } from "./store.ts";
import { projectStateMessage, type AgentMessage } from "./types.ts";

const tempFile = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), "ff-store-")), "s.jsonl");

const user = (text: string): AgentMessage => ({ role: "user", content: text, timestamp: 1 });

test("追加与重新打开：记录、seq、revision", async () => {
  const file = await tempFile();
  const store = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(store.records[0]?.type, "meta");
  const first = await store.appendMessage(user("a"));
  const second = await store.appendMessage(user("b"));
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(store.revision, 3);
  await store.close();

  const reopened = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(reopened.messages().length, 2);
  assert.equal(reopened.nextSeq, 3);
  await reopened.close();
});

test("projectState 永远不落盘", async () => {
  const file = await tempFile();
  const store = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(await store.appendMessage(projectStateMessage("<project_state/>")), undefined);
  assert.equal(store.messages().length, 0);
  await store.close();
  assert.equal((await readFile(file, "utf8")).includes("projectState"), false);
});

test("崩溃留下的半截最后一行：丢弃并截断文件", async () => {
  const file = await tempFile();
  const store = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  await store.appendMessage(user("a"));
  await store.close();
  const before = await readFile(file, "utf8");
  await appendFile(file, '{"type":"message","seq":99,"ts":1,"mess');

  const reopened = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(reopened.messages().length, 1);
  assert.equal(reopened.nextSeq, 2);
  await reopened.close();
  assert.equal(await readFile(file, "utf8"), before);
});

test("并发追加串行化，seq 不重复", async () => {
  const file = await tempFile();
  const store = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  const seqs = await Promise.all(Array.from({ length: 20 }, (_, index) => store.appendMessage(user(`m${index}`))));
  assert.deepEqual([...seqs].sort((a, b) => (a ?? 0) - (b ?? 0)), Array.from({ length: 20 }, (_, i) => i + 1));
  await store.close();
  const reopened = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(reopened.messages().length, 20);
  await reopened.close();
});

test("repairTranscript：缺 toolResult 的 toolCall 补一条 isError，不重跑", () => {
  const messages: AgentMessage[] = [
    user("做一下"),
    {
      role: "assistant",
      content: [
        { type: "toolCall", id: "t1", name: "read_file", arguments: {} },
        { type: "toolCall", id: "t2", name: "list_dir", arguments: {} },
      ],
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
      timestamp: 1,
    } as AgentMessage,
    {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "read_file",
      content: [{ type: "text", text: "内容" }],
      isError: false,
      timestamp: 2,
    } as AgentMessage,
  ];
  const { messages: repaired, synthesized } = repairTranscript(messages);
  assert.equal(synthesized.length, 1);
  assert.equal(synthesized[0]?.toolCallId, "t2");
  assert.equal(synthesized[0]?.isError, true);
  assert.equal(repaired.at(-1)?.role, "toolResult");
});

test("dropFailedTail：只弹出尾部失败 / 被中断的 assistant", () => {
  const failed = {
    role: "assistant",
    content: [],
    stopReason: "error",
    errorMessage: "boom",
  } as unknown as AgentMessage;
  assert.equal(dropFailedTail([user("a"), failed]).length, 1);
  assert.equal(dropFailedTail([user("a")]).length, 1);
  const done = { role: "assistant", content: [], stopReason: "stop" } as unknown as AgentMessage;
  assert.equal(dropFailedTail([user("a"), done]).length, 2);
});

test("dropFailedTail：尾部噪声（note / system / projectState）不挡住失败 assistant", () => {
  const failed = {
    role: "assistant",
    content: [],
    stopReason: "error",
    errorMessage: "boom",
  } as unknown as AgentMessage;
  const note = { role: "note", text: "阶段：简报 → 方向", timestamp: 2 } as unknown as AgentMessage;
  const stage = { role: "system", content: "", sections: { stage: "方向" }, timestamp: 3 } as unknown as AgentMessage;
  const projectState = { role: "projectState", text: "<project_state/>", timestamp: 4 } as unknown as AgentMessage;

  // 阶段迁移在 run 内往尾部追加 note + 阶段 section：失败的 assistant 仍然要弹掉
  assert.deepEqual(dropFailedTail([user("a"), failed, note, stage]), [user("a"), note, stage]);
  assert.deepEqual(dropFailedTail([user("a"), failed, note, stage, projectState]), [
    user("a"),
    note,
    stage,
    projectState,
  ]);
});

test("dropFailedTail：连续失败的 assistant 一并弹出，遇到 toolResult / user 就停", () => {
  const failed = (errorMessage: string): AgentMessage =>
    ({ role: "assistant", content: [], stopReason: "error", errorMessage }) as unknown as AgentMessage;
  const aborted = { role: "assistant", content: [], stopReason: "aborted" } as unknown as AgentMessage;
  const note = { role: "note", text: "n", timestamp: 2 } as unknown as AgentMessage;
  const toolResult = {
    role: "toolResult",
    toolCallId: "t1",
    toolName: "read_file",
    content: [{ type: "text", text: "内容" }],
    isError: false,
    timestamp: 3,
  } as unknown as AgentMessage;

  assert.deepEqual(dropFailedTail([user("a"), failed("1"), note, aborted, note]), [user("a"), note, note]);
  // 已有 toolResult 的失败 assistant 不弹：弹了会留下孤儿 toolResult
  assert.deepEqual(dropFailedTail([user("a"), failed("1"), toolResult]), [user("a"), failed("1"), toolResult]);
});

test("dropFailedTail：输入数组不被改写", () => {
  const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" } as unknown as AgentMessage;
  const messages = [user("a"), failed];
  dropFailedTail(messages);
  assert.equal(messages.length, 2);
});

test("文件不存在时创建并写入 meta", async () => {
  const file = await tempFile();
  await writeFile(file, "");
  const store = await SessionStore.open(file, { sessionId: "s", projectId: "p" });
  assert.equal(store.records.length, 1);
  await store.close();
});
