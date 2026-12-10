/**
 * 事件 reducer 的边界情况（front-design-v0 §6 / §9）：
 * seq 幂等、toolCallId 聚合、message_end 封口、reset 后从 transcript 重建、乐观发送不自动重发。
 */
import { expect, test } from "vitest";
import {
  applyEvent,
  appendOptimisticUser,
  fromTranscript,
  initialViewState,
  markChoiceSubmitting,
  markOptimisticFailed,
  mergeChoiceCards,
  type SessionViewState,
} from "./eventReducer.ts";
import type { AgentMessage, AssistantBlock, SessionEvent, SessionEventEnvelope } from "./protocol.ts";

let nextId = 1;
const envelope = (event: SessionEvent, ts = Date.now()): SessionEventEnvelope => ({
  id: nextId++,
  sessionId: "s1",
  ts,
  event,
});

const feed = (state: SessionViewState, ...events: SessionEvent[]): SessionViewState =>
  events.reduce((current, event) => applyEvent(current, envelope(event)), state);

const assistant = (content: AssistantBlock[]): AgentMessage =>
  ({
    role: "assistant",
    content,
    model: "m",
    stopReason: "stop",
    timestamp: Date.now(),
  }) as AgentMessage;

test("seq 幂等：重复 / 乱序的旧事件直接丢弃", () => {
  const first = envelope({ type: "text_delta", contentIndex: 0, delta: "你好" });
  let state = applyEvent(initialViewState(), envelope({ type: "message_start", role: "assistant" }));
  state = applyEvent(state, first);
  const before = state.items.length;
  const textBefore = state.items.at(-1)?.blocks?.[0]?.text;

  // 同一条再来一次
  const again = applyEvent(state, first);
  expect(again).toBe(state);
  expect(again.items.length).toBe(before);
  expect(again.items.at(-1)?.blocks?.[0]?.text).toBe(textBefore);
});

test("流式正文 → message_end 封口（不重复上屏）", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "run_start", sessionId: "s1", model: "m" },
    { type: "message_start", role: "assistant" },
    { type: "text_delta", contentIndex: 0, delta: "你" },
    { type: "text_delta", contentIndex: 0, delta: "好" },
    { type: "message_end", message: assistant([{ type: "text", text: "你好" }]), seq: 1 },
    { type: "run_end", stopReason: "stop", usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, costUsd: 0 } },
  );

  const assistantItems = state.items.filter((item) => item.kind === "assistant");
  expect(assistantItems.length).toBe(1);
  expect(assistantItems[0]?.blocks?.[0]?.text).toBe("你好");
  expect(assistantItems[0]?.message?.role).toBe("assistant");
  expect(state.running).toBe(false);
  expect(state.streamingKey).toBe(null);
});

test("thinking 块与正文分开渲染", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "message_start", role: "assistant" },
    { type: "thinking_delta", contentIndex: 0, delta: "先想" },
    { type: "text_delta", contentIndex: 1, delta: "答案" },
    { type: "message_end", message: assistant([{ type: "thinking", thinking: "先想" }, { type: "text", text: "答案" }]), seq: 1 },
  );
  const blocks = state.items.at(-1)?.blocks ?? [];
  expect(blocks.map((block) => block.kind)).toEqual(["thinking", "text"]);
});

test("工具事件按 toolCallId 聚合成一张卡片", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "tool_start", toolCallId: "t1", toolName: "write_file", args: { path: "a.html" } },
    { type: "tool_update", toolCallId: "t1", partialResult: { progress: 0.5 } },
    { type: "tool_end", toolCallId: "t1", toolName: "write_file", result: { content: [] }, isError: false, durationMs: 12 },
  );

  const toolItems = state.items.filter((item) => item.kind === "tool");
  expect(toolItems.length).toBe(1);
  const card = state.tools.t1;
  expect(card?.state).toBe("done");
  expect(card?.durationMs).toBe(12);
  expect(card?.args).toEqual({ path: "a.html" });
});

test("tool_start 之前到达的 tool_end 也能建卡（事件乱序）", () => {
  let state = initialViewState();
  state = feed(state, { type: "tool_end", toolCallId: "t9", toolName: "read_file", result: { content: [] }, isError: false });
  expect(state.tools.t9?.state).toBe("done");
  expect(state.items.filter((item) => item.kind === "tool").length).toBe(1);
});

test("assistant 里的 toolCall 先登记成 queued，tool_start 再转 running", () => {
  let state = initialViewState();
  state = feed(state, {
    type: "message_end",
    message: assistant([{ type: "toolCall", id: "t2", name: "read_file", arguments: { path: "b.md" } }]),
    seq: 1,
  });
  expect(state.tools.t2?.state).toBe("queued");
  state = feed(state, { type: "tool_start", toolCallId: "t2", toolName: "read_file", args: { path: "b.md" } });
  expect(state.tools.t2?.state).toBe("running");
});

test("run_end 把没有收尾的工具标成失败（abort 留下的卡片）", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "run_start", sessionId: "s1", model: "m" },
    { type: "tool_start", toolCallId: "t3", toolName: "read_file", args: {} },
    { type: "run_end", stopReason: "aborted", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 } },
  );
  expect(state.tools.t3?.state).toBe("error");
  expect(state.stopReason).toBe("aborted");
});

test("abort：挂起的选择一并收掉（服务端不发 choice_resolved）", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "run_start", sessionId: "s1", model: "m" },
    {
      type: "choice_requested",
      toolCallId: "c9",
      question: "选哪个？",
      allowMultiple: false,
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    },
    { type: "run_end", stopReason: "aborted", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 } },
  );
  expect(state.choices.c9?.resolved).toBe(true);
  expect(state.choices.c9?.cancelled).toBe(true);
});

test("ask_choice：请求 → 提交 → 解决", () => {
  let state = initialViewState();
  state = feed(state, {
    type: "choice_requested",
    toolCallId: "c1",
    question: "选哪个？",
    allowMultiple: false,
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
  });
  expect(state.items.filter((item) => item.kind === "choice").length).toBe(1);
  expect(state.choices.c1?.resolved).toBe(false);

  state = markChoiceSubmitting(state, "c1", ["b"]);
  expect(state.choices.c1?.submitting).toBe(true);
  expect(state.choices.c1?.selectedIds).toEqual(["b"]);

  state = feed(state, { type: "choice_resolved", toolCallId: "c1" });
  expect(state.choices.c1?.resolved).toBe(true);
  expect(state.choices.c1?.submitting).toBe(false);
});

test("乐观发送：pending 上屏 → message_end 替换为正式消息（不重复）", () => {
  let state = initialViewState();
  state = appendOptimisticUser(state, "做一页落地页");
  expect(state.items.length).toBe(1);
  expect(state.items[0]?.pending).toBe(true);

  state = feed(state, {
    type: "message_end",
    message: { role: "user", content: "做一页落地页", timestamp: Date.now() },
    seq: 1,
  });
  expect(state.items.length).toBe(1);
  expect(state.items[0]?.pending).toBe(undefined);
});

test("发送结果不明：标未确认，绝不自动重发", () => {
  let state = appendOptimisticUser(initialViewState(), "hi");
  state = markOptimisticFailed(state, "hi");
  expect(state.items[0]?.failed).toBe(true);
  expect(state.items.length).toBe(1);
});

test("压缩提示与阶段推进", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "summary", covers: { fromSeq: 1, toSeq: 9 }, keepTail: 2 },
    { type: "stage_changed", stage: "directions" },
  );
  expect(state.summary).toEqual({ fromSeq: 1, toSeq: 9, keepTail: 2 });
  expect(state.stage).toBe("directions");
});

test("子代理：subagent_* 事件落到父工具卡片的子任务条，按 index 排序、幂等", () => {
  let state = initialViewState();
  state = feed(
    state,
    { type: "tool_start", toolCallId: "p1", toolName: "spawn_subagents", args: { tasks: [{}, {}] } },
    { type: "subagent_start", parentToolCallId: "p1", index: 1, label: "用户" },
    { type: "subagent_start", parentToolCallId: "p1", index: 0, label: "竞品" },
  );
  expect(state.tools.p1?.subtasks?.map((task) => [task.index, task.label, task.state])).toEqual([
    [0, "竞品", "running"],
    [1, "用户", "running"],
  ]);

  state = feed(
    state,
    { type: "subagent_end", parentToolCallId: "p1", index: 0, label: "竞品", ok: true, durationMs: 2500 },
    { type: "subagent_end", parentToolCallId: "p1", index: 1, label: "用户", ok: false, durationMs: 900, error: "挂了" },
    // 重放同一条：不会多出一行
    { type: "subagent_end", parentToolCallId: "p1", index: 1, label: "用户", ok: false, durationMs: 900, error: "挂了" },
  );
  const tasks = state.tools.p1?.subtasks ?? [];
  expect(tasks).toHaveLength(2);
  expect(tasks[0]).toMatchObject({ state: "done", durationMs: 2500 });
  expect(tasks[1]).toMatchObject({ state: "error", error: "挂了" });
});

test("子代理：end 先于 start 到达（乱序 / 重连）也能建出行", () => {
  const state = feed(initialViewState(), {
    type: "subagent_end",
    parentToolCallId: "p9",
    index: 0,
    label: "孤儿",
    ok: true,
    durationMs: 10,
  });
  expect(state.tools.p9?.subtasks?.[0]).toMatchObject({ label: "孤儿", state: "done" });
});

test("导出：progress → done → error 的状态流转，完成时触发项目重拉", () => {
  let state = initialViewState();
  state = feed(state, { type: "export_progress", phase: "render", done: 10, total: 100, text: "渲染 10 / 100 帧" });
  expect(state.exportJob).toEqual({ phase: "render", done: 10, total: 100, text: "渲染 10 / 100 帧" });
  expect(state.exportError).toBeNull();

  const version = state.projectVersion;
  state = feed(state, {
    type: "export_done",
    mp4: "index.mp4",
    width: 1920,
    height: 1080,
    fps: 30,
    durationMs: 5000,
    totalFrames: 150,
    bytes: 4096,
    warnings: ["按默认 5 秒导出"],
  });
  expect(state.exportJob).toBeNull();
  expect(state.exportResult).toMatchObject({ mp4: "index.mp4", width: 1920, totalFrames: 150, warnings: ["按默认 5 秒导出"] });
  expect(state.projectVersion).toBe(version + 1);

  state = feed(state, { type: "export_progress", phase: "preflight", done: 0, total: 0, text: "打开页面…" });
  expect(state.exportError).toBeNull();
  state = feed(state, { type: "export_error", message: "导出已取消" });
  expect(state.exportJob).toBeNull();
  expect(state.exportError).toBe("导出已取消");
  expect(state.exportResult).toMatchObject({ mp4: "index.mp4" }); // 失败不清掉上一次的结果
});

test("挂起的选择：从 ask_choice 的 toolCall 参数复原题干与选项", () => {
  const messages: AgentMessage[] = [
    { role: "user", content: "出三个方向", timestamp: 1 },
    assistant([
      { type: "text", text: "三个方向都写好了" },
      {
        type: "toolCall",
        id: "c1",
        name: "ask_choice",
        arguments: {
          question: "选哪个方向继续做？",
          options: [
            { id: "A", label: "A · 纯排版", detail: "数字即主角", action: "select_draft:A" },
            { id: "B", label: "B · 尺度对比" },
            { id: "C", label: "C · 观测终端" },
          ],
        },
      },
    ]),
  ];

  const state = fromTranscript(messages, { pendingChoices: ["c1"], running: true });

  const card = state.choices.c1;
  expect(card?.question).toBe("选哪个方向继续做？");
  expect(card?.allowMultiple).toBe(false);
  expect(card?.options).toEqual([
    { id: "A", label: "A · 纯排版", detail: "数字即主角", action: "select_draft:A" },
    { id: "B", label: "B · 尺度对比" },
    { id: "C", label: "C · 观测终端" },
  ]);
  expect(card?.resolved).toBe(false);
  expect(state.items.some((item) => item.kind === "choice" && item.toolCallId === "c1")).toBe(true);
});

test("挂起的选择：拿不到 ask_choice 参数时退回占位卡", () => {
  const messages: AgentMessage[] = [
    { role: "user", content: "出三个方向", timestamp: 1 },
    // 不是 ask_choice，或者参数形状不对
    assistant([{ type: "toolCall", id: "t1", name: "write_file", arguments: { path: "a.txt" } }]),
    assistant([{ type: "toolCall", id: "c2", name: "ask_choice", arguments: { question: "选哪个？" } }]),
  ];

  const state = fromTranscript(messages, { pendingChoices: ["t1", "c2", "unknown"], running: true });

  for (const id of ["t1", "c2", "unknown"]) {
    expect(state.choices[id]?.question).toBe("（正在等待你的选择…）");
    expect(state.choices[id]?.options).toEqual([]);
  }
});

test("mergeChoiceCards：重建退化成占位卡时保留原来那张", () => {
  const good = {
    toolCallId: "c1",
    question: "选哪个方向继续做？",
    allowMultiple: false,
    options: [{ id: "A", label: "A" }],
    resolved: false,
    submitting: true,
    selectedIds: ["A"],
  };
  const placeholder = {
    toolCallId: "c1",
    question: "（正在等待你的选择…）",
    allowMultiple: false,
    options: [],
    resolved: false,
  };

  // 重建拿不到选项 → 保留原来的（连同提交中状态）
  expect(mergeChoiceCards({ c1: good }, { c1: placeholder }).c1).toBe(good);
  // 重建有选项 → 用重建的
  const rebuilt = { ...placeholder, options: [{ id: "B", label: "B" }], question: "新题干" };
  expect(mergeChoiceCards({ c1: good }, { c1: rebuilt }).c1).toBe(rebuilt);
  // 原来没有的照常加入
  expect(mergeChoiceCards({}, { c1: placeholder }).c1).toBe(placeholder);
});

test("reset 后从 transcript 重建（对账）", () => {
  const messages: AgentMessage[] = [
    { role: "user", content: "做一页落地页", timestamp: 1 },
    assistant([
      { type: "text", text: "好的" },
      { type: "toolCall", id: "t1", name: "write_file", arguments: { path: "index.html" } },
    ]),
    {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "write_file",
      content: [{ type: "text", text: "已写入 index.html" }],
      isError: false,
      timestamp: 2,
    },
  ];
  const state = fromTranscript(messages, { pendingChoices: [], running: false });

  expect(state.items.map((item) => item.kind)).toEqual(["user", "assistant", "tool"]);
  expect(state.tools.t1?.state).toBe("done");
  // system / projectState 不进对话流
  const withSystem = fromTranscript([
    { role: "system", content: "前缀", timestamp: 0 },
    ...messages,
  ]);
  expect(withSystem.items.length).toBe(3);
});
