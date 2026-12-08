import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import { obj } from "@earendil-works/pi-schema";
import type { SessionEvent } from "./events.ts";
import { parseSkill, type SkillIndex } from "./skills/index.ts";
import { Session, type SessionOptions } from "./session.ts";
import type { StudioTool } from "./tools/deps.ts";
import type { AgentMessage } from "./types.ts";

const harness = async (
  options: Partial<SessionOptions> = {},
  fauxOptions: Parameters<typeof fauxProvider>[0] = {},
) => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-session-project-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "ff-session-store-"));
  const faux = fauxProvider(fauxOptions);
  const models = createModels();
  models.setProvider(faux.provider);
  const open = (): Promise<Session> =>
    Session.open({
      sessionId: "s1",
      projectId: "p1",
      projectDir,
      sessionsDir,
      model: faux.getModel(),
      models,
      retry: { baseDelayMs: 1, maxRetries: 2, maxAgentDelayMs: 10 },
      ...options,
    });
  const session = await open();
  const events: SessionEvent[] = [];
  session.bus.subscribe((envelope) => events.push(envelope.event));
  return { session, faux, models, projectDir, sessionsDir, events, open, file: join(sessionsDir, "s1.jsonl") };
};

const textOf = (message: AgentMessage | undefined): string => {
  if (!message || message.role !== "assistant") return "";
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("");
};

const lastAssistant = (session: Session): AgentMessage | undefined =>
  [...session.messages].reverse().find((message) => message.role === "assistant");

const toolEnds = (events: SessionEvent[]) =>
  events.filter((event): event is Extract<SessionEvent, { type: "tool_end" }> => event.type === "tool_end");

const errorEvents = (events: SessionEvent[]) =>
  events.filter((event): event is Extract<SessionEvent, { type: "error" }> => event.type === "error");

const runEnd = (events: SessionEvent[]) => events.find((event) => event.type === "run_end");

test("发消息 → 流式 → 落盘 → run_end；UI 看到 message_end 时已经落盘", async () => {
  const h = await harness();
  h.faux.setResponses([fauxAssistantMessage("你好")]);

  const persistedWhenSeen: boolean[] = [];
  h.session.bus.subscribe((envelope) => {
    if (envelope.event.type !== "message_end") return;
    const text = readFileSync(h.file, "utf8");
    persistedWhenSeen.push(text.includes(`"seq":${envelope.event.seq}`));
  });

  await h.session.send("hi");

  assert.ok(persistedWhenSeen.length >= 2);
  assert.ok(persistedWhenSeen.every(Boolean), "message_end 推送时记录还没落盘");
  assert.equal(runEnd(h.events)?.type, "run_end");
  assert.equal(textOf(lastAssistant(h.session)), "你好");
  // leading system message 带着稳定前缀，且没有多余的"工具声明"system 消息
  assert.equal(h.session.messages[0]?.role, "system");
  assert.ok(h.session.agent.state.systemPrompt.includes("创作台"));
  assert.equal(h.session.messages.filter((message) => message.role === "system").length, 1);
});

test("工具往返：写文件 → 读文件 → 文本", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "a.txt", content: "hello\n" })]),
    fauxAssistantMessage([fauxToolCall("read_file", { path: "a.txt" })]),
    fauxAssistantMessage("完成"),
  ]);

  await h.session.send("写一个 a.txt 再读一遍");

  assert.equal(readFileSync(join(h.projectDir, "a.txt"), "utf8"), "hello\n");
  assert.equal(toolEnds(h.events).length, 2);
  assert.ok(toolEnds(h.events).every((event) => !event.isError));
  assert.equal(textOf(lastAssistant(h.session)), "完成");
});

test("工具不存在 / 校验失败 → isError 的 toolResult，循环不中断", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("nope", {})]),
    fauxAssistantMessage([fauxToolCall("read_file", {})]),
    fauxAssistantMessage("继续"),
  ]);

  await h.session.send("试试");

  const ends = toolEnds(h.events);
  assert.equal(ends.length, 2);
  assert.ok(ends.every((event) => event.isError));
  assert.match(JSON.stringify(ends[0]?.result), /not found/);
  assert.equal(textOf(lastAssistant(h.session)), "继续");
});

test("length 截断的工具调用整批不执行", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "x.txt", content: "x" })], { stopReason: "length" }),
    fauxAssistantMessage("好的"),
  ]);

  await h.session.send("写文件");

  assert.equal(existsSync(join(h.projectDir, "x.txt")), false);
  assert.ok(toolEnds(h.events).every((event) => event.isError));
  assert.match(JSON.stringify(toolEnds(h.events)[0]?.result), /output token limit/);
});

test("回合上限：finishTurn 计数并结束 run", async () => {
  const h = await harness({ maxTurns: 2 });
  h.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage([fauxToolCall("list_dir", { path: "." })])));

  await h.session.send("列目录");

  assert.equal(h.session.messages.filter((message) => message.role === "assistant").length, 2);
  assert.deepEqual(
    errorEvents(h.events).map((event) => event.code),
    ["max_turns"],
  );
});

test("abort：硬退出，不重试", async () => {
  const h = await harness({}, { tokensPerSecond: 1 });
  h.faux.setResponses([fauxAssistantMessage("很长".repeat(200))]);

  const running = h.session.send("hi");
  await new Promise((resolve) => setTimeout(resolve, 30));
  h.session.abort();
  await running;

  assert.equal(runEnd(h.events)?.type, "run_end");
  assert.equal((runEnd(h.events) as Extract<SessionEvent, { type: "run_end" }>).stopReason, "aborted");
  assert.equal(h.events.some((event) => event.type === "retry_scheduled"), false);
  assert.equal(errorEvents(h.events).length, 0);
});

test("回合级重试：失败消息留盘、内存弹出，重试后成功", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit exceeded" }),
    fauxAssistantMessage("重试成功"),
  ]);

  await h.session.send("hi");

  assert.ok(h.events.some((event) => event.type === "retry_scheduled" && event.attempt === 1));
  assert.ok(h.events.some((event) => event.type === "retry_started"));
  assert.equal(errorEvents(h.events).length, 0);
  assert.equal(textOf(lastAssistant(h.session)), "重试成功");
  assert.equal(
    h.session.messages.some((message) => message.role === "assistant" && message.stopReason === "error"),
    false,
  );
  assert.match(readFileSync(h.file, "utf8"), /429 rate limit exceeded/);
});

test("重试预算耗尽 → error 事件", async () => {
  const h = await harness();
  h.faux.setResponses(
    Array.from({ length: 3 }, () =>
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 service unavailable" }),
    ),
  );

  await h.session.send("hi");

  assert.deepEqual(
    errorEvents(h.events).map((event) => event.code),
    ["retry_exhausted"],
  );
});

test("上下文溢出：强制压缩 + note + 重试一次", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: "prompt is too long: 300000 tokens > 200000 maximum",
    }),
    fauxAssistantMessage("交接摘要"),
    fauxAssistantMessage("压缩后继续"),
  ]);

  await h.session.send("hi");

  assert.equal(errorEvents(h.events).length, 0);
  assert.ok(h.session.messages.some((message) => message.role === "summary" && message.text === "交接摘要"));
  assert.ok(h.session.messages.some((message) => message.role === "note" && message.text.includes("上下文溢出")));
  assert.ok(h.events.some((event) => event.type === "summary"));
  assert.equal(textOf(lastAssistant(h.session)), "压缩后继续");
});

test("不可重试的错误直接结束", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "invalid api key" }),
  ]);

  await h.session.send("hi");

  assert.deepEqual(
    errorEvents(h.events).map((event) => event.code),
    ["provider_error"],
  );
  assert.equal(h.events.some((event) => event.type === "retry_scheduled"), false);
});

test("先读后写由工具层强制", async () => {
  const h = await harness();
  await writeFile(join(h.projectDir, "a.txt"), "原文\n");
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "a.txt", content: "覆盖" })]),
    fauxAssistantMessage("知道了"),
  ]);

  await h.session.send("覆盖 a.txt");

  assert.equal(readFileSync(join(h.projectDir, "a.txt"), "utf8"), "原文\n");
  assert.match(JSON.stringify(toolEnds(h.events)[0]?.result), /必须先 read_file/);
});

test("工具输出在 afterToolCall 里统一截断", async () => {
  const h = await harness({ maxToolOutputChars: 200 });
  await writeFile(join(h.projectDir, "big.txt"), "x".repeat(5000));
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("read_file", { path: "big.txt" })]),
    fauxAssistantMessage("读完了"),
  ]);

  await h.session.send("读 big.txt");

  const content = (toolEnds(h.events)[0]?.result as { content: { text: string }[] }).content;
  assert.ok(content[0]!.text.length < 400);
  assert.match(content[0]!.text, /已截断/);
});

test("技能兜底：没读过就拦下并注入正文，读过之后放行", async () => {
  const skill = parseSkill("---\nname: demo\ndescription: 用 gated 之前读\n---\n\n正文内容", "demo");
  assert.ok(skill);
  const skills: SkillIndex = {
    dir: "",
    list: () => [skill],
    get: (name) => (name === "demo" ? skill : undefined),
    renderIndex: () => "- demo：用 gated 之前读",
  };
  const gated: StudioTool = {
    name: "gated",
    label: "受控工具",
    description: "需要技能",
    parameters: obj({}),
    skill: "demo",
    execute: async () => ({ content: [{ type: "text", text: "真的执行了" }], details: {} }),
  };
  const h = await harness({ tools: [gated], skills });
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("gated", {})]),
    fauxAssistantMessage([fauxToolCall("gated", {})]),
    fauxAssistantMessage("完成"),
  ]);

  await h.session.send("用 gated");

  const ends = toolEnds(h.events);
  assert.equal(ends.length, 2);
  assert.equal(ends[0]?.isError, true);
  assert.match(JSON.stringify(ends[0]?.result), /正文内容/);
  assert.equal(ends[1]?.isError, false);
  assert.ok(h.events.some((event) => event.type === "skill_loaded" && event.via === "gate"));
});

test("运行中追加消息走 followUp 队列", async () => {
  const h = await harness({}, { tokensPerSecond: 20 });
  h.faux.setResponses([fauxAssistantMessage("第一轮"), fauxAssistantMessage("第二轮")]);

  const running = h.session.send("第一条");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await h.session.send("第二条", "followUp");
  await running;

  const users = h.session.messages.filter((message) => message.role === "user");
  assert.equal(users.length, 2);
  assert.equal(h.faux.state.callCount, 2);
});

test("手动 compact：追加一条 summary 消息并落盘", async () => {
  const h = await harness();
  h.faux.setResponses([fauxAssistantMessage("你好"), fauxAssistantMessage("交接摘要")]);
  await h.session.send("hi");

  const summary = await h.session.compact();

  assert.equal(summary?.role, "summary");
  assert.equal(summary?.text, "交接摘要");
  assert.equal(h.session.messages.at(-1)?.role, "summary");
  assert.match(readFileSync(h.file, "utf8"), /交接摘要/);
});

test("重新打开：从 JSONL 恢复，leading system 不重复", async () => {
  const h = await harness();
  h.faux.setResponses([fauxAssistantMessage("你好")]);
  await h.session.send("hi");
  const before = h.session.messages.length;
  await h.session.close();

  const reopened = await h.open();
  assert.equal(reopened.messages.length, before);
  assert.equal(reopened.messages[0]?.role, "system");
  assert.equal(reopened.messages.filter((message) => message.role === "system").length, 1);
  assert.equal(textOf(lastAssistant(reopened)), "你好");
  await reopened.close();
});

test("崩溃恢复：缺 toolResult 时补一条 isError 并落盘，不重跑", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "a.txt", content: "x" })]),
    fauxAssistantMessage("完成"),
  ]);
  await h.session.send("写文件");
  await h.session.close();

  // 模拟崩溃：把最后一条 toolResult 记录从文件里抹掉
  const lines = readFileSync(h.file, "utf8").trim().split("\n");
  const withoutResult = lines.filter((line) => !line.includes('"role":"toolResult"'));
  await writeFile(h.file, `${withoutResult.join("\n")}\n`);

  const reopened = await h.open();
  const tail = reopened.messages.at(-1);
  assert.equal(tail?.role, "toolResult");
  assert.equal((tail as { isError: boolean }).isError, true);
  assert.match((tail as { content: { text: string }[] }).content[0]!.text, /运行被中断/);
  await reopened.close();
});

test("run_end 汇总 usage / cost", async () => {
  const h = await harness();
  h.faux.setResponses([fauxAssistantMessage("你好")]);
  await h.session.send("hi");
  const end = runEnd(h.events) as Extract<SessionEvent, { type: "run_end" }>;
  assert.equal(end.stopReason, "stop");
  assert.ok(end.usage.totalTokens > 0);
  assert.equal(typeof end.usage.costUsd, "number");
});

test("ask_choice：用户取消时 isError + terminate，run 结束", async () => {
  const h = await harness();
  h.faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "选哪个？",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      }),
    ]),
  ]);

  const running = h.session.send("问我");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(h.events.some((event) => event.type === "choice_requested"));
  h.session.choices.cancel(h.session.agent.state.pendingToolCalls.values().next().value as string);
  await running;

  const end = toolEnds(h.events)[0];
  assert.equal(end?.isError, true);
  assert.equal((end?.result as { terminate?: boolean }).terminate, true);
  assert.equal(h.faux.state.callCount, 1, "取消后不应该再有下一次模型调用");
  assert.equal(h.session.messages.at(-1)?.role, "toolResult");
});
