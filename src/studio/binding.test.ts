/**
 * Workflow 接到真 Session 上的集成测试：faux 模型 + 桩工具（`build_page` / `save_drafts` 还没实现）。
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import type { SessionEvent } from "../agent/events.ts";
import { Session } from "../agent/session.ts";
import type { ServiceKeys, StudioTool } from "../agent/tools/deps.ts";
import type { AgentMessage } from "../agent/types.ts";
import { WorkflowBinding } from "./binding.ts";
import { STATE_FILE, Workflow, WorkflowError, readStateFile, type Stage } from "./workflow.ts";

const stubTool = (name: string, details: unknown, calls: string[]): StudioTool<any> => ({
  name,
  label: name,
  description: name,
  parameters: obj({}),
  execute: async () => {
    calls.push(name);
    return { content: [{ type: "text", text: `${name} ok` }], details };
  },
});

const harness = async (
  initialStage: Stage = "brief",
  buildDetails: unknown = { ok: true },
  appKeys?: () => Promise<ServiceKeys>,
) => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-binding-project-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "ff-binding-store-"));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const calls: string[] = [];
  const writeFile: StudioTool<any> = {
    name: "write_file",
    label: "write_file",
    description: "x",
    parameters: obj({ path: str({}), content: str({}) }),
    execute: async (_id, params) => {
      calls.push(`write_file:${params.path}`);
      return { content: [{ type: "text", text: "已写入" }], details: { path: params.path, bytes: String(params.content).length, created: true } };
    },
  };
  const tools = [
    writeFile,
    stubTool("build_page", buildDetails, calls),
    stubTool("save_drafts", {}, calls),
    stubTool("render_video", { mp4: "index.mp4", durationMs: 1000 }, calls),
  ];

  const lazy: { workflow?: Workflow } = {};
  const open = async (): Promise<{ session: Session; binding: WorkflowBinding; events: SessionEvent[] }> => {
    const session = await Session.open({
      sessionId: "s1",
      projectId: "p1",
      projectDir,
      sessionsDir,
      model: faux.getModel(),
      models,
      tools,
      retry: { baseDelayMs: 1, maxRetries: 1, maxAgentDelayMs: 5 },
      guard: { canCall: (tool) => lazy.workflow?.canCall(tool) },
      ...(appKeys === undefined ? {} : { appKeys }),
    });
    const workflow = await Workflow.load(projectDir, { transcript: session.messages });
    lazy.workflow = workflow;
    const binding = new WorkflowBinding(session, workflow);
    await binding.start();
    const events: SessionEvent[] = [];
    session.bus.subscribe((envelope) => events.push(envelope.event));
    return { session, binding, events };
  };

  if (initialStage !== "brief") {
    await Workflow.load(projectDir, { infer: async () => initialStage });
  }
  const first = await open();
  return { projectDir, sessionsDir, faux, models, calls, open, ...first };
};

/** `waitForIdle` 只等 agent 循环；run 的收尾（压缩检查等）结束后 `isRunning` 才变 false。 */
const idle = async (session: Session): Promise<void> => {
  await session.waitForIdle();
  for (let i = 0; i < 200 && session.isRunning; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

const stageSections = (messages: readonly AgentMessage[]): string[] =>
  messages.flatMap((message) => {
    if (message.role !== "system") return [];
    const section = (message as { sections?: Record<string, string> }).sections?.stage;
    return section === undefined ? [] : [section];
  });

const notesOf = (messages: readonly AgentMessage[]) =>
  messages.filter((message): message is Extract<AgentMessage, { role: "note" }> => message.role === "note");

const toolEnds = (events: SessionEvent[]) =>
  events.filter((event): event is Extract<SessionEvent, { type: "tool_end" }> => event.type === "tool_end");

test("新会话：补一份当前阶段的指令，并发 stage_changed", async () => {
  const h = await harness();
  assert.equal(stageSections(h.session.messages).length, 1);
  assert.match(stageSections(h.session.messages)[0] ?? "", /当前阶段：简报/);
});

test("硬拦：简报阶段调 build_page → 被拦，工具没执行，模型一次往返内改走正路", async () => {
  const h = await harness("brief");
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("build_page", {})]),
    fauxAssistantMessage("好的，我先问清楚需求。"),
  ]);
  await h.session.send("直接给我出页");

  const ends = toolEnds(h.events);
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.isError, true);
  const text = JSON.stringify(ends[0]?.result);
  assert.match(text, /当前处于「简报」阶段/);
  assert.match(text, /现在应该做的是/);
  assert.deepEqual(h.calls, [], "被拦的工具不能真的执行");
  const last = [...h.session.messages].reverse().find((message) => message.role === "assistant");
  assert.ok(last && last.role === "assistant" && last.content.some((block) => block.type === "text"));
  assert.equal(h.events.filter((event) => event.type === "run_end").length, 1);
});

test("动作：confirm_brief → directions；落动作 note + 迁移 note、换阶段指令、user 消息交给模型", async () => {
  const h = await harness("brief");
  h.faux.setResponses([fauxAssistantMessage("这是三个方向。")]);

  const result = await h.binding.runAction({ type: "confirm_brief" });
  await idle(h.session);
  await h.binding.settled();

  assert.equal(result.stage, "directions");
  assert.equal(h.binding.workflow.state.stage, "directions");

  const metas = notesOf(h.session.messages).map((note) => note.meta);
  assert.deepEqual(metas, [
    { type: "action", action: "confirm_brief" },
    { type: "stage_changed", from: "brief", to: "directions", reason: "brief_confirmed" },
  ]);

  const sections = stageSections(h.session.messages);
  assert.match(sections[sections.length - 1] ?? "", /当前阶段：方向/);

  const users = h.session.messages.filter((message) => message.role === "user");
  assert.equal(users.length, 1);
  assert.match(JSON.stringify(users[0]?.content), /需求已确认/);
  assert.ok(h.events.some((event) => event.type === "stage_changed" && event.stage === "directions"));
  assert.ok(h.events.some((event) => event.type === "project_changed"));
  assert.equal((await readStateFile(h.projectDir))?.stage, "directions");
});

test("动作：阶段不对抛 409，状态、transcript、状态文件都不变", async () => {
  const h = await harness("brief");
  const before = h.session.messages.length;
  const revisionBefore = h.binding.workflow.state.revision;
  await assert.rejects(
    h.binding.runAction({ type: "select_draft", draftId: "A" }),
    (error: unknown) => error instanceof WorkflowError && error.status === 409,
  );
  assert.equal(h.session.messages.length, before);
  assert.equal(h.binding.workflow.state.stage, "brief");
  assert.equal(h.binding.workflow.state.revision, revisionBefore);
});

test("动作：beforeApply 抛错就不迁移（选稿写盘失败）", async () => {
  const h = await harness("directions");
  await assert.rejects(
    h.binding.runAction(
      { type: "select_draft", draftId: "A" },
      {
        beforeApply: async () => {
          throw new Error("没有草稿");
        },
      },
    ),
    /没有草稿/,
  );
  assert.equal(h.binding.workflow.state.stage, "directions");
  assert.equal(h.binding.workflow.state.selectedDraftId, undefined);
  assert.equal(notesOf(h.session.messages).length, 0);
});

test("全流程：confirm → select_draft → build_page 通过自动进入 revise；每次迁移换一次指令", async () => {
  const h = await harness("brief");
  h.faux.setResponses([fauxAssistantMessage("方向已就绪")]);
  await h.binding.runAction({ type: "confirm_brief" });
  await idle(h.session);

  // directions 阶段 save_drafts 放行，且只置 draftsReady
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("save_drafts", {})]), fauxAssistantMessage("草稿写好了")]);
  await h.session.send("出草稿");
  await h.binding.settled();
  assert.equal(h.binding.workflow.state.draftsReady, true);
  assert.equal(h.binding.workflow.state.stage, "directions");

  h.faux.setResponses([fauxAssistantMessage("开始生成")]);
  await h.binding.runAction({ type: "select_draft", draftId: "B" });
  await idle(h.session);
  assert.equal(h.binding.workflow.state.stage, "generate");
  assert.equal(h.binding.workflow.state.selectedDraftId, "B");

  // generate 阶段 build_page 放行；成功后（运行中）自动迁移到 revise
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("build_page", {})]), fauxAssistantMessage("第一版好了")]);
  await h.session.send("开始");
  await idle(h.session);
  await h.binding.settled();

  assert.deepEqual(h.calls, ["save_drafts", "build_page"]);
  assert.equal(h.calls.filter((call) => call.startsWith("write_file")).length, 0);
  assert.equal(h.binding.workflow.state.stage, "revise");
  assert.equal((await readStateFile(h.projectDir))?.stage, "revise");

  const stages = notesOf(h.session.messages)
    .map((note) => note.meta as { type: string; to?: string })
    .filter((meta) => meta.type === "stage_changed")
    .map((meta) => meta.to);
  assert.deepEqual(stages, ["directions", "generate", "revise"]);

  const sections = stageSections(h.session.messages);
  assert.match(sections[sections.length - 1] ?? "", /当前阶段：修改/);
});

test("信号只认工具结果：模型说「我们进入生成阶段」不会迁移", async () => {
  const h = await harness("directions");
  h.faux.setResponses([fauxAssistantMessage("好的，我们现在进入生成阶段！")]);
  await h.session.send("继续");
  await h.binding.settled();
  assert.equal(h.binding.workflow.state.stage, "directions");
});

test("build_page 返回 ok:false 时不迁移，仍留在 generate", async () => {
  const h = await harness("generate", { ok: false });
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("build_page", {})]), fauxAssistantMessage("检查没过，我再改")]);
  await h.session.send("出页");
  await h.binding.settled();
  assert.deepEqual(h.calls, ["build_page"]);
  assert.equal(h.binding.workflow.state.stage, "generate");
});

test("崩溃重建：状态文件被删 + 会话重开 → 从 transcript 的 note 恢复阶段与选定方向", async () => {
  const h = await harness("brief");
  h.faux.setResponses([fauxAssistantMessage("方向")]);
  await h.binding.runAction({ type: "confirm_brief" });
  await idle(h.session);
  h.faux.setResponses([fauxAssistantMessage("生成")]);
  await h.binding.runAction({ type: "select_draft", draftId: "B" });
  await idle(h.session);
  await h.binding.settled();
  await h.session.close();

  // 状态文件丢了：新会话读同一份 JSONL
  await rm(join(h.projectDir, STATE_FILE));
  const again = await h.open();
  assert.equal(again.binding.workflow.state.stage, "generate");
  assert.equal(again.binding.workflow.state.selectedDraftId, "B");
  assert.equal((await readStateFile(h.projectDir))?.stage, "generate", "重建后写回");
});

test("正常重启：状态文件在 → 阶段 / selectedDraftId 与崩溃前一致", async () => {
  const h = await harness("brief");
  h.faux.setResponses([fauxAssistantMessage("方向")]);
  await h.binding.runAction({ type: "confirm_brief" });
  await idle(h.session);
  await h.binding.settled();
  const before = structuredClone(h.binding.workflow.state);
  await h.session.close();

  const again = await h.open();
  assert.deepEqual(again.binding.workflow.state, before);
});

test("stop 之后不再监听工具信号", async () => {
  const h = await harness("generate");
  h.binding.stop();
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("build_page", {})]), fauxAssistantMessage("好")]);
  await h.session.send("go");
  await h.binding.settled();
  assert.equal(h.binding.workflow.state.stage, "generate");
});

/* ───────── 回归：run 挂起（选择卡）时做动作 ───────── */

test("run 挂起时做动作：note 立刻落盘并推事件，不等 run 结束", async () => {
  const h = await harness("brief");
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let began = false;
  const hanging: StudioTool<any> = {
    name: "ask_choice",
    label: "ask_choice",
    description: "x",
    parameters: obj({}),
    execute: async () => {
      began = true;
      await gate; // 模拟选择卡挂起
      return { content: [{ type: "text", text: "ok" }], details: {} };
    },
  };
  // 重新开一个带挂起工具的会话
  const session = await Session.open({
    sessionId: "s1",
    projectId: "p1",
    projectDir: h.projectDir,
    sessionsDir: h.sessionsDir,
    model: h.faux.getModel(),
    models: h.models,
    tools: [hanging],
    retry: { baseDelayMs: 1, maxRetries: 1, maxAgentDelayMs: 5 },
  });
  const workflow = await Workflow.load(h.projectDir, { transcript: session.messages });
  const binding = new WorkflowBinding(session, workflow);
  await binding.start();
  const events: SessionEvent[] = [];
  session.bus.subscribe((envelope) => events.push(envelope.event));

  // 工具返回后：steer 队列里的阶段 section → 模型回一句 → followUp 队列里的"需求已确认" → 再回一句
  h.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ask_choice", {})]),
    fauxAssistantMessage("好的"),
    fauxAssistantMessage("这是三个方向"),
  ]);
  const running = session.send("先问我");
  // 等工具**真的开始执行**：这时 runLoop 开跑时那次 steer 轮询已经过去，run 正挂在 ask_choice 上。
  // 只等 `session.isRunning` 不够——它在 prompt() 之前就置位了，runAction 可能抢在首轮 steer 轮询之前，
  // 那份阶段 section 会被立刻取走落盘（CI 上并行跑满时偶发，stageSections 变成 2）。
  for (let i = 0; i < 400 && !began; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(began, true, "工具应已开始执行（run 挂在 ask_choice 上）");
  assert.equal(session.isRunning, true);

  await binding.runAction({ type: "confirm_brief" }, { key: "act-1" });
  await binding.settled();

  // 动作 note 与迁移 note 已经在 transcript 里，状态文件也是 directions——run 还没结束
  const metas = notesOf(session.messages).map((note) => note.meta);
  assert.deepEqual(metas, [
    { type: "action", action: "confirm_brief" },
    { type: "stage_changed", from: "brief", to: "directions", reason: "brief_confirmed" },
  ]);
  assert.equal((await readStateFile(h.projectDir))?.stage, "directions");
  const jsonl = await readFile(join(h.sessionsDir, "s1.jsonl"), "utf8");
  assert.match(jsonl, /"action":"confirm_brief"/);
  assert.match(jsonl, /"stage_changed"/);

  // 挂起期间阶段 section 还在 steer 队列里（下一轮才进模型），但已经排上了
  assert.equal(stageSections(session.messages).length, 1);

  release();
  await running;
  await idle(session);
  await binding.settled();
  // run 结束后 steer / followUp 都处理掉了：指令已是 directions，模型也看到了用户的确认
  assert.match(stageSections(session.messages).at(-1) ?? "", /当前阶段：方向/);
  assert.ok(session.messages.some((message) => message.role === "user" && /需求已确认/.test(JSON.stringify(message.content))));
  await session.close();
});

test("run 被中止：状态、transcript 的 note 与阶段指令仍然一致（不会停在旧阶段）", async () => {
  const h = await harness("brief");
  let started = (): void => undefined;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hanging: StudioTool<any> = {
    name: "ask_choice",
    label: "ask_choice",
    description: "x",
    parameters: obj({}),
    execute: async (_id, _params, signal) => {
      started();
      await new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      return { content: [{ type: "text", text: "ok" }], details: {} };
    },
  };
  const session = await Session.open({
    sessionId: "s2",
    projectId: "p1",
    projectDir: h.projectDir,
    sessionsDir: h.sessionsDir,
    model: h.faux.getModel(),
    models: h.models,
    tools: [hanging],
    retry: { baseDelayMs: 1, maxRetries: 1, maxAgentDelayMs: 5 },
  });
  const workflow = await Workflow.load(h.projectDir, { transcript: session.messages });
  const binding = new WorkflowBinding(session, workflow);
  await binding.start();

  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("ask_choice", {})]), fauxAssistantMessage("好的")]);
  const running = session.send("先问我");
  await began;

  await binding.runAction({ type: "confirm_brief" }, { key: "act-2" });
  await binding.settled();
  session.abort();
  await running.catch(() => undefined);
  await idle(session);
  await binding.settled();

  assert.equal(workflow.state.stage, "directions");
  assert.equal((await readStateFile(h.projectDir))?.stage, "directions");
  const metas = notesOf(session.messages).map((note) => note.meta);
  assert.deepEqual(metas, [
    { type: "action", action: "confirm_brief" },
    { type: "stage_changed", from: "brief", to: "directions", reason: "brief_confirmed" },
  ]);
  // 阶段指令补齐到 directions（中止时 steer 队列里的那份丢了，run_end 后按状态重补）
  const sections = stageSections(session.messages);
  assert.match(sections[sections.length - 1] ?? "", /当前阶段：方向/);

  // 重开同一会话：恢复链从 note 重建，结果一致
  await session.close();
  const again = await Workflow.load(h.projectDir, { transcript: [] });
  assert.equal(again.state.stage, "directions");
});

/* ───────── 导出 ───────── */

test("start_export：只落 note、换阶段指令，不产生 user 消息、不开 run", async () => {
  const h = await harness("revise");
  const before = h.session.messages.length;
  const result = await h.binding.runAction({ type: "start_export" }, { key: "export:1:start" });
  await h.binding.settled();

  assert.equal(result.stage, "deliver");
  // 只多了两条 note 和一份新的阶段指令：没有 user 消息
  assert.equal(h.session.messages.length, before + 3);
  assert.equal(notesOf(h.session.messages).length, 2);
  assert.ok(!h.session.messages.some((message) => message.role === "user"));
  assert.deepEqual(notesOf(h.session.messages).map((note) => note.meta), [
    { type: "action", action: "start_export" },
    { type: "stage_changed", from: "revise", to: "deliver", reason: "export_requested" },
  ]);
  assert.match(stageSections(h.session.messages).at(-1) ?? "", /当前阶段：交付/);
  assert.equal(h.events.filter((event) => event.type === "run_start").length, 0);
});

test("binding.observe：导出完成回到修改，落迁移 note 并换指令；重复投递不重复迁移", async () => {
  const h = await harness("revise");
  await h.binding.runAction({ type: "start_export" }, { key: "export:2:start" });
  const first = await h.binding.observe({ kind: "export_done", key: "export:2:done", mp4: "index.mp4", durationMs: 3000 });
  assert.equal(first?.to, "revise");
  const again = await h.binding.observe({ kind: "export_done", key: "export:2:done", mp4: "index.mp4", durationMs: 3000 });
  assert.equal(again, null);
  await h.binding.settled();

  assert.equal(h.binding.workflow.state.stage, "revise");
  assert.equal(h.binding.workflow.state.lastExport?.mp4, "index.mp4");
  const stages = notesOf(h.session.messages)
    .map((note) => note.meta as { type: string; to?: string })
    .filter((meta) => meta.type === "stage_changed")
    .map((meta) => meta.to);
  assert.deepEqual(stages, ["deliver", "revise"]);
  assert.match(stageSections(h.session.messages).at(-1) ?? "", /当前阶段：修改/);
});

test("binding.observe：导出失败也回到修改", async () => {
  const h = await harness("generate");
  await h.binding.runAction({ type: "start_export" }, { key: "export:3:start" });
  const transition = await h.binding.observe({ kind: "export_error", key: "export:3:error" });
  assert.equal(transition?.to, "revise");
  assert.equal(h.binding.workflow.state.lastExport, undefined);
});

test("手写 index.html：生成阶段 write_file 成功后自动进入修改", async () => {
  const h = await harness("generate");
  h.faux.setResponses([fauxAssistantMessage([fauxToolCall("write_file", { path: "index.html", content: "<!doctype html>" })]), fauxAssistantMessage("写好了")]);
  await h.session.send("出第一版");
  await idle(h.session);
  await h.binding.settled();
  assert.equal(h.binding.workflow.state.stage, "revise");
});

test("联网搜索没配置：阶段指令只提 web_fetch；配好之后下一轮开始前自动补一份新指令", async () => {
  let keys: ServiceKeys = {};
  const h = await harness("brief", { ok: true }, async () => keys);
  const first = stageSections(h.session.messages).at(-1) ?? "";
  assert.ok(!first.includes("web_search"), "没配时指令不该提 web_search");
  assert.match(first, /web_fetch/, "web_fetch 不需要密钥，要留着");

  // 用户在设置里填好了地址 + key：同一会话不用重开，下一轮开始前指令就跟着换
  keys = { webSearchUrl: "https://api.tavily.com/search", webSearchKey: ["test", "key"].join("-") };
  h.faux.setResponses([fauxAssistantMessage("好")]);
  await h.session.send("hi");
  await idle(h.session);
  await h.binding.settled();

  const sections = stageSections(h.session.messages);
  assert.ok(sections.length >= 2, "可用性变了要补一份新的阶段指令");
  assert.match(sections.at(-1) ?? "", /web_search/);
});
