import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionEvent } from "../events.ts";
import { Session } from "../session.ts";
import { SUB_PROMPT, buildSubTools } from "../subagent.ts";
import { SessionBus } from "../events.ts";
import { ChoiceRegistry } from "./choice.ts";
import type { ToolDeps } from "./deps.ts";
import { createTools } from "./index.ts";

/** 一个路由式 faux：父会话与各子代理共用同一个 provider，按上下文里有没有子代理提示词来分流。 */
const harness = async (options: { parentCalls: unknown[]; onSub?: (ctx: SubCall) => Promise<AssistantMessage> | AssistantMessage }) => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-sub-project-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "ff-sub-store-"));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seen = { subCalls: 0, inFlight: 0, maxInFlight: 0 };
  const parentRounds: string[] = [];

  const route = async (context: unknown, streamOptions?: { signal?: AbortSignal }): Promise<AssistantMessage> => {
    const text = JSON.stringify(context);
    const messages = (context as { messages: { role: string; content: unknown }[] }).messages;
    const last = messages[messages.length - 1];
    if (text.includes(SUB_PROMPT.slice(0, 12))) {
      seen.subCalls += 1;
      seen.inFlight += 1;
      seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight);
      try {
        const userText = JSON.stringify(messages.find((message) => message.role === "user")?.content ?? "");
        return await (options.onSub ?? defaultSub)({ userText, lastText: JSON.stringify(last?.content ?? ""), lastRole: last?.role ?? "", ...(streamOptions?.signal ? { signal: streamOptions.signal } : {}) });
      } finally {
        seen.inFlight -= 1;
      }
    }
    parentRounds.push(last?.role ?? "");
    // 父会话每轮末尾会注入 <project_state>，所以不能看"最后一条"，要看历史里有没有 toolResult
    if (messages.some((message) => message.role === "toolResult")) return fauxAssistantMessage("汇总完成");
    return fauxAssistantMessage(options.parentCalls.map((call) => fauxToolCall("spawn_subagents", call as never)));
  };
  // 每次调用都走路由：给足够多的同一个工厂
  faux.setResponses(Array.from({ length: 40 }, () => route as never));

  const session = await Session.open({
    sessionId: "s1",
    projectId: "p1",
    projectDir,
    sessionsDir,
    model: faux.getModel(),
    models,
    retry: { baseDelayMs: 1, maxRetries: 0, maxAgentDelayMs: 5 },
  });
  const events: SessionEvent[] = [];
  session.bus.subscribe((envelope) => events.push(envelope.event));
  return { session, events, projectDir, sessionsDir, seen, parentRounds };
};

interface SubCall {
  userText: string;
  lastRole: string;
  lastText: string;
  signal?: AbortSignal;
}

const defaultSub = (call: SubCall): AssistantMessage => {
  if (call.lastRole === "toolResult") return fauxAssistantMessage(`读到了：${call.lastText}`);
  if (call.userText.includes("READ")) return fauxAssistantMessage([fauxToolCall("read_file", { path: "a.txt" })]);
  if (call.userText.includes("WRITE")) return fauxAssistantMessage([fauxToolCall("write_file", { path: "frames/f1.html", content: "<p>f1</p>" })]);
  if (call.userText.includes("FAIL")) return fauxAssistantMessage([], { stopReason: "error", errorMessage: "provider 挂了" });
  return fauxAssistantMessage(`结论:${call.userText}`);
};

const toolEnd = (events: SessionEvent[]) =>
  events.find((event): event is Extract<SessionEvent, { type: "tool_end" }> => event.type === "tool_end" && event.toolName === "spawn_subagents");

const textOf = (result: unknown): string =>
  ((result as { content: { type: string; text?: string }[] }).content ?? []).map((block) => block.text ?? "").join("");

test("并行两个子任务：摘要回到父代理，子 transcript 落盘，主流只有 subagent_* 事件", async () => {
  const h = await harness({ parentCalls: [{ tasks: [{ label: "竞品", prompt: "查竞品" }, { label: "用户", prompt: "查用户" }] }] });
  await h.session.send("开始调研");
  await h.session.waitForIdle();

  const end = toolEnd(h.events);
  assert.equal(end?.isError, false);
  const text = textOf(end?.result);
  assert.match(text, /## 1\. 竞品（完成/);
  assert.match(text, /结论:.*查竞品/);
  assert.match(text, /## 2\. 用户（完成/);
  const details = (end?.result as { details: { tasks: { ok: boolean }[]; failed: number } }).details;
  assert.equal(details.failed, 0);
  assert.deepEqual(details.tasks.map((task) => task.ok), [true, true]);

  const starts = h.events.filter((event) => event.type === "subagent_start");
  const ends = h.events.filter((event) => event.type === "subagent_end");
  assert.equal(starts.length, 2);
  assert.equal(ends.length, 2);
  assert.ok(ends.every((event) => event.type === "subagent_end" && event.ok && event.parentToolCallId === (end?.toolCallId ?? "")));

  // 子代理的消息不进父 transcript / 主流
  assert.ok(!h.session.messages.some((message) => JSON.stringify(message).includes("你是创作台的子代理")));
  assert.equal(h.events.filter((event) => event.type === "text_delta" && /结论:/.test(event.delta)).length, 0);

  const files = (await readdir(join(h.sessionsDir, "sub", "s1"))).sort();
  assert.deepEqual(files, [`${end?.toolCallId}-0.jsonl`, `${end?.toolCallId}-1.jsonl`]);
  assert.match(await readFile(join(h.sessionsDir, "sub", "s1", files[0] as string), "utf8"), /结论:/);
});

test("子代理能用只读工具（read_file），结果进它自己的 transcript", async () => {
  const h = await harness({ parentCalls: [{ tasks: [{ label: "读文件", prompt: "READ 把 a.txt 读一下" }] }] });
  await writeFile(join(h.projectDir, "a.txt"), "秘密内容-42");
  await h.session.send("go");
  await h.session.waitForIdle();
  assert.match(textOf(toolEnd(h.events)?.result), /秘密内容-42/);
});

test("一个子任务失败不拖垮整体：工具本身不报错，details 标出失败", async () => {
  const h = await harness({
    parentCalls: [{ tasks: [{ label: "好的", prompt: "正常" }, { label: "坏的", prompt: "FAIL" }] }],
  });
  await h.session.send("go");
  await h.session.waitForIdle();
  const end = toolEnd(h.events);
  assert.equal(end?.isError, false);
  const text = textOf(end?.result);
  assert.match(text, /## 1\. 好的（完成/);
  assert.match(text, /## 2\. 坏的（失败/);
  assert.match(text, /provider 挂了/);
  assert.equal((end?.result as { details: { failed: number } }).details.failed, 1);
  const bad = h.events.find((event) => event.type === "subagent_end" && !event.ok);
  assert.ok(bad && bad.type === "subagent_end" && bad.error?.includes("provider 挂了"));
});

test("并发上限：4 个任务 maxConcurrency=2，同时在跑的子代理不超过 2", async () => {
  const h = await harness({
    parentCalls: [{ maxConcurrency: 2, tasks: [1, 2, 3, 4].map((n) => ({ label: `t${n}`, prompt: `任务${n}` })) }],
    onSub: async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return defaultSub(call);
    },
  });
  await h.session.send("go");
  await h.session.waitForIdle();
  assert.equal(h.seen.subCalls, 4);
  assert.equal(h.seen.maxInFlight, 2);
});

test("默认并发 3", async () => {
  const h = await harness({
    parentCalls: [{ tasks: [1, 2, 3, 4, 5].map((n) => ({ label: `t${n}`, prompt: `任务${n}` })) }],
    onSub: async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return defaultSub(call);
    },
  });
  await h.session.send("go");
  await h.session.waitForIdle();
  assert.equal(h.seen.maxInFlight, 3);
});

test("canWrite：出帧子代理能写项目文件，主流收到 project_changed；只读任务没有写工具", async () => {
  const h = await harness({ parentCalls: [{ tasks: [{ label: "出帧", prompt: "WRITE 帧1", canWrite: true }] }] });
  await h.session.send("go");
  await h.session.waitForIdle();
  assert.equal(await readFile(join(h.projectDir, "frames", "f1.html"), "utf8"), "<p>f1</p>");
  assert.ok(h.events.some((event) => event.type === "project_changed"));

  const readonly = await harness({ parentCalls: [{ tasks: [{ label: "想写", prompt: "WRITE 帧1" }] }] });
  await readonly.session.send("go");
  await readonly.session.waitForIdle();
  // 没有 write_file：模型调用被当作未知工具报错，文件没写出来
  await assert.rejects(readFile(join(readonly.projectDir, "frames", "f1.html")));
});

test("父会话 abort：子代理一起取消，工具以错误结束，所有子任务都有 subagent_end", async () => {
  let started = (): void => undefined;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = await harness({
    parentCalls: [{ tasks: [{ label: "a", prompt: "慢" }, { label: "b", prompt: "慢" }] }],
    onSub: async (call) => {
      started();
      await new Promise<void>((resolve) => {
        if (call.signal?.aborted) resolve();
        call.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return fauxAssistantMessage([], { stopReason: "aborted", errorMessage: "aborted" });
    },
  });
  const running = h.session.send("go");
  await began;
  h.session.abort();
  await running.catch(() => undefined);
  await h.session.waitForIdle();
  assert.equal(h.events.filter((event) => event.type === "subagent_end").length, 2);
  assert.ok(h.events.filter((event) => event.type === "subagent_end").every((event) => event.type === "subagent_end" && !event.ok));
  assert.equal(toolEnd(h.events)?.isError, true);
});

test("参数校验：label / prompt 不能为空；不给运行时报明确错误", async () => {
  const h = await harness({ parentCalls: [{ tasks: [{ label: " ", prompt: "x" }] }] });
  await h.session.send("go");
  await h.session.waitForIdle();
  assert.equal(toolEnd(h.events)?.isError, true);
  assert.match(textOf(toolEnd(h.events)?.result), /label/);
  assert.equal(h.events.filter((event) => event.type === "subagent_start").length, 0);

  const bus = new SessionBus("t");
  const deps: ToolDeps = {
    projectDir: "/tmp",
    session: { projectDir: "/tmp", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
  };
  const tool = createTools(deps).find((item) => item.name === "spawn_subagents");
  assert.ok(tool, "工具目录里要有 spawn_subagents");
  await assert.rejects(tool.execute("c", { tasks: [{ label: "a", prompt: "b" }] }, undefined, undefined), /没有启用子代理/);
});

test("子代理工具集：只读 fs + web；永远没有 spawn_subagents；canWrite 才加写；尊重停用列表", () => {
  const bus = new SessionBus("t");
  const deps: ToolDeps = {
    projectDir: "/tmp",
    session: { projectDir: "/tmp", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
  };
  const runtime = { model: () => undefined as never, streamFn: undefined as never };
  const names = (canWrite: boolean, disabled: string[] = []) =>
    buildSubTools(deps, { ...runtime, disabledTools: disabled }, canWrite).map((tool) => tool.name).sort();
  assert.deepEqual(names(false), ["list_dir", "read_file", "web_fetch", "web_search"]);
  assert.deepEqual(names(true), ["edit_file", "list_dir", "read_file", "web_fetch", "web_search", "write_file"]);
  assert.deepEqual(names(false, ["web_search"]), ["list_dir", "read_file", "web_fetch"]);
  // 联网搜索没配置：不交给子代理（否则子代理只会撞同一个"未配置"）
  const withoutSearch = (webSearchAvailable: boolean): string[] =>
    buildSubTools(deps, { ...runtime, webSearchAvailable: () => webSearchAvailable }, false)
      .map((tool) => tool.name)
      .sort();
  assert.deepEqual(withoutSearch(false), ["list_dir", "read_file", "web_fetch"]);
  assert.deepEqual(withoutSearch(true), ["list_dir", "read_file", "web_fetch", "web_search"]);
  for (const flag of [false, true]) {
    for (const name of ["spawn_subagents", "ask_choice", "synth_voice", "read_skill"]) assert.ok(!names(flag).includes(name), name);
  }
});
