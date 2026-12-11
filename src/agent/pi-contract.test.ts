/**
 * pi 契约测试：锁住 `kernel.ts` / `session.ts` 依赖的 pi 行为。
 *
 * 升级 `@earendil-works/pi-agent-core` 时先跑这个文件：
 * - 改名 / 改签名：`tsc` 会报（声明合并、hook 返回类型）；
 * - **语义漂移**（block 不再拦执行、content 被替换时 structuredContent 的去留、finishTurn 的 end、
 *   prepareNextTurn 追加消息的时机、工具集 diff 的系统消息）：只有这里能报。
 *
 * 直接驱动 `createKernel` + faux provider，不经过 Session（Session 的行为另有 session.test.ts）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import { SessionBus } from "./events.ts";
import { createKernel, type KernelDeps } from "./kernel.ts";
import { createStreamFn } from "./stream.ts";
import { noteMessage, summaryMessage, type AgentMessage, type AgentToolResult, type StreamFn, type TranscriptContext } from "./types.ts";
import type { StudioTool } from "./tools/deps.ts";

interface HarnessOptions {
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0];
  tools?: StudioTool<any>[];
  kernel?: Partial<KernelDeps>;
}

const echoTool = (
  calls: string[],
  result?: (text: string) => AgentToolResult<any>,
): StudioTool<any> => ({
  name: "echo",
  label: "回声",
  description: "把文本原样回显",
  parameters: obj({ text: str({ description: "文本" }) }),
  async execute(_toolCallId, params: { text: string }) {
    calls.push(params.text);
    return result
      ? result(params.text)
      : { content: [{ type: "text", text: `echo:${params.text}` }], details: { text: params.text } };
  },
});

const harness = (options: HarnessOptions) => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(options.responses);
  const base = createStreamFn(models);
  const calls: string[] = [];
  /** 每次 provider 请求实际看到的上下文（transformContext + convertToLlm 之后） */
  const seen: TranscriptContext[] = [];
  const streamFn: StreamFn = async (model, context, streamOptions) => {
    seen.push(context);
    return base(model, context, streamOptions);
  };
  const bus = new SessionBus("contract");
  const events: { type: string; code?: string }[] = [];
  bus.subscribe((envelope) => events.push(envelope.event as { type: string; code?: string }));
  const kernel = createKernel({
    sessionId: "contract",
    model: faux.getModel(),
    tools: options.tools ?? [echoTool(calls)],
    systemPrompt: "稳定前缀",
    streamFn,
    bus,
    ...options.kernel,
  });
  const agentEvents: { type: string; [key: string]: any }[] = [];
  kernel.agent.subscribe((event) => {
    agentEvents.push(event as { type: string; [key: string]: any });
  });
  const run = async (input = "你好"): Promise<void> => {
    await kernel.agent.prompt(input);
    await kernel.agent.waitForIdle();
  };
  const messages = (): AgentMessage[] => kernel.agent.state.messages;
  return { kernel, faux, calls, seen, events, agentEvents, run, messages };
};

test("beforeToolCall 返回 block：工具不执行，模型看到的是带 reason 的错误 tool result", async () => {
  const h = harness({
    responses: [fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })]), fauxAssistantMessage("好的")],
    kernel: { guard: { canCall: (name) => (name === "echo" ? { block: true, reason: "现在不能调 echo" } : { block: false }) } },
  });
  await h.run();

  assert.deepEqual(h.calls, [], "被拦的工具不能执行");
  const result = h.messages().find((message) => message.role === "toolResult");
  assert.ok(result && result.role === "toolResult", "要有 tool result");
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /现在不能调 echo/);
  assert.equal(h.seen.length, 2, "拦下之后循环照常继续，模型还有一次往返");
});

test("afterToolCall 改 content 时必须一起回 structuredContent，否则 pi 会丢掉它", async () => {
  const h = harness({
    responses: [fauxAssistantMessage([fauxToolCall("echo", { text: "x" })]), fauxAssistantMessage("好")],
    tools: [
      echoTool([], () => ({
        content: [{ type: "text", text: "字".repeat(500) }],
        details: { ok: true },
        structuredContent: { kept: true },
      })),
    ],
    kernel: { maxToolOutputChars: 100 },
  });
  await h.run();

  const end = h.agentEvents.find((event) => event.type === "tool_execution_end");
  assert.ok(end, "要有 tool_execution_end");
  assert.match(end.result.content[0].text, /已截断/, "内核的截断要真的落到结果上");
  assert.deepEqual(end.result.structuredContent, { kept: true }, "content 被替换时 structuredContent 要保住");
});

test("finishTurn 返回 end：run 立刻结束，不再发下一次请求（回合上限靠它）", async () => {
  const h = harness({
    responses: [fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })]), fauxAssistantMessage("不该出现")],
    kernel: { maxTurns: 1 },
  });
  await h.run();

  assert.equal(h.seen.length, 1, "只发了一次请求");
  assert.equal(h.messages().filter((message) => message.role === "assistant").length, 1);
  assert.ok(h.events.some((event) => event.type === "error" && event.code === "max_turns"));
});

test("prepareNextTurnWithContext 返回 messages：摘要带生命周期事件追加在下一轮之前", async () => {
  const summary = summaryMessage("摘要正文", { fromSeq: 1, toSeq: 2 }, 0);
  const h = harness({
    responses: [fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })]), fauxAssistantMessage("完成")],
    kernel: { compaction: { shouldCompact: () => true, createSummary: async () => summary } },
  });
  await h.run();

  const roles = h.messages().map((message) => message.role);
  const at = roles.indexOf("summary");
  assert.ok(at > 0, `transcript 里要有摘要：${roles.join(",")}`);
  assert.ok(
    at < roles.lastIndexOf("assistant"),
    "摘要要在第二个 assistant 消息之前",
  );
  assert.ok(
    h.agentEvents.some((event) => event.type === "message_end" && event.message?.role === "summary"),
    "追加的消息要发 message_end（Session 靠它落盘）",
  );
  assert.equal(h.seen.length, 2);
});

test("transformContext 每轮在 convertToLlm 之前生效：projectState 进模型，note 不进", async () => {
  const h = harness({
    responses: [fauxAssistantMessage("好")],
    kernel: { projectState: () => ({ stage: "brief" }) },
  });
  h.kernel.agent.state.messages = [...h.messages(), noteMessage("审计", { action: "confirm_brief" })];
  await h.run();

  const sent = h.seen[0]?.messages ?? [];
  assert.ok(
    sent.some((message) => message.role === "user" && JSON.stringify(message.content).includes("project_state")),
    "projectState 要以 user 消息进模型",
  );
  assert.ok(!sent.some((message) => (message as { role: string }).role === "note"), "note 只给 UI，不进模型");
});

test("工具集不变时 pi 不会插「工具变更」系统消息（内核靠固定工具集避免它）", async () => {
  const h = harness({
    responses: [fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })]), fauxAssistantMessage("好")],
  });
  await h.run();

  assert.equal(h.messages().filter((message) => message.role === "system").length, 1, "只有开头那一条 system");
});
