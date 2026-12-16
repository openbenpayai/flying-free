import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentMessage } from "../agent/types.ts";
import { builtinToolCatalog } from "../agent/tools/index.ts";
import {
  STAGE_SPECS,
  STAGES,
  STATE_FILE,
  Workflow,
  WorkflowError,
  parseChoiceAction,
  readStateFile,
  renderInstruction,
  type Stage,
  type WorkflowAction,
} from "./workflow.ts";

const tempProject = async (): Promise<string> => mkdtemp(join(tmpdir(), "ff-workflow-"));

const loadAt = async (stage: Stage): Promise<{ dir: string; workflow: Workflow }> => {
  const dir = await tempProject();
  await mkdir(join(dir, ".ff", "state"), { recursive: true });
  await writeFile(
    join(dir, STATE_FILE),
    JSON.stringify({ version: 1, stage, enteredAt: 1, runsInStage: 0, draftsReady: false, recent: [], revision: 0 }),
  );
  return { dir, workflow: await Workflow.load(dir) };
};

let keySeq = 0;
const key = (): string => `k${++keySeq}`;

const toolEnd = (toolName: string, extra: { isError?: boolean; details?: unknown } = {}) => ({
  kind: "tool_end" as const,
  key: key(),
  toolName,
  isError: extra.isError ?? false,
  ...(extra.details === undefined ? {} : { details: extra.details }),
});

/* ───────── 阶段指令 ───────── */

test("五个阶段的指令各 ≤ 15 行，且不含工具参数 / 状态文件格式", () => {
  assert.deepEqual([...STAGES], ["brief", "directions", "generate", "revise", "deliver"]);
  for (const stage of STAGES) {
    const text = STAGE_SPECS[stage].instruction;
    assert.ok(text.split("\n").length <= 15, `${stage} 超过 15 行`);
    assert.ok(text.startsWith("当前阶段："), `${stage} 缺少阶段标题`);
    assert.ok(!/workflow-state|\.ff\/|"type"\s*:/.test(text.replace("不要自己推进到下一阶段，也不要修改任何状态文件。", "")), `${stage} 含状态文件格式`);
  }
});

test("阶段停点指令：每个阶段都让模型用 ask_choice 让用户选下一步", () => {
  for (const stage of STAGES) {
    assert.match(STAGE_SPECS[stage].instruction, /ask_choice/, `${stage} 的停点没有提到 ask_choice`);
    assert.match(STAGE_SPECS[stage].instruction, /停点：/, `${stage} 缺少停点`);
  }
  assert.match(STAGE_SPECS.brief.instruction, /confirm_brief/);
  assert.match(STAGE_SPECS.directions.instruction, /select_draft:<草稿 id>/);
  assert.match(STAGE_SPECS.directions.instruction, /request_more_directions/);
  // drafts.json 的 schema 必须写在指令里：服务端 readDrafts 只认顶层 versions，
  // 不写清楚模型就会写成 drafts[]，选稿时读不出来（"这个项目还没有草稿可选"）
  assert.match(STAGE_SPECS.directions.instruction, /versions/);
  assert.match(STAGE_SPECS.directions.instruction, /versions\[\]\.id/);
  assert.match(STAGE_SPECS.generate.instruction, /start_export/);
  assert.match(STAGE_SPECS.revise.instruction, /start_export/);
  // 成片名不是照抄原话：简报阶段分析需求后把精简名写进 brief.json 的 title
  assert.match(STAGE_SPECS.brief.instruction, /brief\.json/);
  assert.match(STAGE_SPECS.brief.instruction, /"title"/);
  // 简报阶段先判断领域并读领域技能：教学 / 科研 / 商业的规范不能等到出页才补
  assert.match(STAGE_SPECS.brief.instruction, /read_skill/);
  assert.match(STAGE_SPECS.brief.instruction, /education/);
  assert.match(STAGE_SPECS.brief.instruction, /research/);
  assert.match(STAGE_SPECS.brief.instruction, /business/);
});

test("阶段指令只宣传真实存在的工具（build_page / synth_music / save_drafts 还没实现）", () => {
  const known = new Set(builtinToolCatalog().map((tool) => tool.name));
  for (const stage of STAGES) {
    // 两种可用性都要成立：没配联网搜索时不能再提 web_search（它根本不会在声明里）
    for (const webSearch of [true, false]) {
      const text = renderInstruction(STAGE_SPECS[stage], { webSearch });
      for (const missing of ["build_page", "synth_music", "save_drafts"]) {
        assert.ok(!text.includes(missing), `${stage} 的指令还在提未实现的 ${missing}`);
      }
      const line = text.split("\n").find((item) => item.startsWith("可以做："));
      assert.ok(line, `${stage} 缺少「可以做」行`);
      if (line.includes("全部工具")) continue;
      for (const raw of line.replace("可以做：", "").replace(/。$/, "").split("/")) {
        const name = (raw.trim().split("（")[0] ?? "").trim();
        if (name === "") continue;
        assert.ok(known.has(name), `${stage} 的指令提到工具目录里没有的 ${name}`);
      }
    }
  }
});

test("联网搜索没配置：指令里不提 web_search，配好了才提", () => {
  for (const stage of STAGES) {
    if (stage === "deliver") continue; // 交付阶段只说「全部工具」
    assert.match(renderInstruction(STAGE_SPECS[stage]), /web_search/, `${stage} 配好时应该提 web_search`);
    const off = renderInstruction(STAGE_SPECS[stage], { webSearch: false });
    assert.ok(!off.includes("web_search"), `${stage} 没配时不该提 web_search`);
    assert.match(off, /web_fetch/, `${stage} 没配时仍要留 web_fetch`);
  }
});

test("写页面的阶段（方向 / 生成 / 修改）让模型用 preview_sheet 自检；简报阶段不提它（那时还被硬拦）", () => {
  for (const stage of ["directions", "generate", "revise"] as const) {
    assert.match(STAGE_SPECS[stage].instruction, /preview_sheet/, `${stage} 没有提自检`);
    assert.match(STAGE_SPECS[stage].instruction, /自检：/, `${stage} 缺少自检行`);
    assert.ok(!STAGE_SPECS[stage].blockedTools.includes("preview_sheet"), `${stage} 不该拦 preview_sheet`);
  }
  // 草稿也是要给用户看的真页面：方向阶段放行自检（模板正文要求"写完用 preview_sheet"）
  assert.ok(!STAGE_SPECS.brief.instruction.includes("preview_sheet"), "brief 不该提被硬拦的工具");
  assert.ok(STAGE_SPECS.brief.blockedTools.includes("preview_sheet"), "brief 应该硬拦 preview_sheet");
});

/* ───────── 选择卡选项上的阶段动作 ───────── */

test("parseChoiceAction：裸名字 → 动作；选稿带草稿 id；未知 / 缺参数 / 多余参数都拒绝", () => {
  assert.deepEqual(parseChoiceAction("confirm_brief"), { type: "confirm_brief" });
  assert.deepEqual(parseChoiceAction("skip_brief"), { type: "skip_brief" });
  assert.deepEqual(parseChoiceAction("request_more_directions"), { type: "request_more_directions" });
  assert.deepEqual(parseChoiceAction("start_export"), { type: "start_export" });
  assert.deepEqual(parseChoiceAction("select_draft:B"), { type: "select_draft", draftId: "B" });
  assert.deepEqual(parseChoiceAction("select_draft: 方向 A "), { type: "select_draft", draftId: "方向 A" });

  for (const bad of ["", "select_draft", "select_draft:", "confirm_brief:extra", "start_export:9:16", "revert", "set_stage", undefined, null, 42]) {
    assert.equal(parseChoiceAction(bad), undefined, String(bad));
  }
});

/* ───────── 加载 / 落盘 ───────── */

test("load：全新项目默认 brief 并立刻落盘到 .ff/state", async () => {
  const dir = await tempProject();
  const workflow = await Workflow.load(dir);
  assert.equal(workflow.state.stage, "brief");
  const onDisk = await readStateFile(dir);
  assert.equal(onDisk?.stage, "brief");
  assert.equal(onDisk?.version, 1);
});

test("load：状态文件优先于其它来源", async () => {
  const { dir } = await loadAt("revise");
  await writeFile(join(dir, "workflow-state.json"), JSON.stringify({ stage: "brief" }));
  const again = await Workflow.load(dir, { infer: async () => "deliver" });
  assert.equal(again.state.stage, "revise");
});

test("load：旧版根目录 workflow-state.json 一次性迁移，research 并入 brief", async () => {
  const dir = await tempProject();
  await writeFile(join(dir, "workflow-state.json"), JSON.stringify({ stage: "research", completed: ["brief"] }));
  const workflow = await Workflow.load(dir);
  assert.equal(workflow.state.stage, "brief");
  assert.equal((await readStateFile(dir))?.stage, "brief");

  const dir2 = await tempProject();
  await writeFile(join(dir2, "workflow-state.json"), JSON.stringify({ stage: "revise" }));
  assert.equal((await Workflow.load(dir2)).state.stage, "revise");
});

test("load：什么都没有时用 infer 兜底；infer 抛错也不影响启动", async () => {
  const dir = await tempProject();
  assert.equal((await Workflow.load(dir, { infer: async () => "revise" })).state.stage, "revise");
  const dir2 = await tempProject();
  const broken = await Workflow.load(dir2, {
    infer: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(broken.state.stage, "brief");
});

test("load：状态文件损坏时按 transcript 的 note 重建阶段 / draftsReady / selectedDraftId", async () => {
  const dir = await tempProject();
  await mkdir(join(dir, ".ff", "state"), { recursive: true });
  await writeFile(join(dir, STATE_FILE), "{ 半截");
  const transcript: AgentMessage[] = [
    { role: "note", text: "x", meta: { type: "stage_changed", from: "brief", to: "directions", reason: "brief_confirmed" }, timestamp: 1 },
    { role: "toolResult", toolCallId: "t1", toolName: "save_drafts", content: [], isError: false, timestamp: 2 },
    { role: "note", text: "x", meta: { type: "action", action: "select_draft", draftId: "B" }, timestamp: 3 },
    { role: "note", text: "x", meta: { type: "stage_changed", from: "directions", to: "generate", reason: "draft_selected" }, timestamp: 4 },
  ] as AgentMessage[];
  const workflow = await Workflow.load(dir, { transcript });
  assert.equal(workflow.state.stage, "generate");
  assert.equal(workflow.state.draftsReady, true);
  assert.equal(workflow.state.selectedDraftId, "B");
  // 重建后写回
  assert.equal((await readStateFile(dir))?.stage, "generate");
});

test("load：transcript 里 save_drafts 失败不算 draftsReady；回到 directions 清掉选定", async () => {
  const dir = await tempProject();
  const transcript = [
    { role: "toolResult", toolCallId: "t1", toolName: "save_drafts", content: [], isError: true, timestamp: 1 },
    { role: "note", text: "x", meta: { type: "action", action: "select_draft", draftId: "A" }, timestamp: 2 },
    { role: "note", text: "x", meta: { type: "stage_changed", from: "generate", to: "directions", reason: "reverted" }, timestamp: 3 },
  ] as AgentMessage[];
  const workflow = await Workflow.load(dir, { transcript });
  assert.equal(workflow.state.stage, "directions");
  assert.equal(workflow.state.draftsReady, false);
  assert.equal(workflow.state.selectedDraftId, undefined);
});

test("落盘是原子的：写完不留 .tmp，且重启后与内存一致", async () => {
  const { dir, workflow } = await loadAt("brief");
  workflow.apply({ type: "confirm_brief" }, key());
  await workflow.flush();
  const { readdir } = await import("node:fs/promises");
  const names = await readdir(join(dir, ".ff", "state"));
  assert.deepEqual(names, ["workflow-state.json"]);
  const reloaded = await Workflow.load(dir);
  assert.deepEqual(reloaded.state, workflow.state);
  await rm(dir, { recursive: true, force: true });
});

/* ───────── 迁移表：每条信号一条用例 ───────── */

test("迁移：confirm_brief / skip_brief：brief → directions", async () => {
  for (const type of ["confirm_brief", "skip_brief"] as const) {
    const { workflow } = await loadAt("brief");
    const result = workflow.apply({ type }, key());
    assert.equal(workflow.state.stage, "directions");
    assert.deepEqual(
      { from: result.transition?.from, to: result.transition?.to, reason: result.transition?.reason },
      { from: "brief", to: "directions", reason: "brief_confirmed" },
    );
  }
});

test("迁移：select_draft：directions → generate，记下 selectedDraftId", async () => {
  const { workflow } = await loadAt("directions");
  const result = workflow.apply({ type: "select_draft", draftId: "B" }, key());
  assert.equal(workflow.state.stage, "generate");
  assert.equal(workflow.state.selectedDraftId, "B");
  assert.equal(result.transition?.reason, "draft_selected");
  assert.equal(result.userText, "我选方向 B。");
  assert.deepEqual(result.note.meta, { type: "action", action: "select_draft", draftId: "B" });
});

test("迁移：request_more_directions 不迁移，runsInStage+1，draftsReady=false", async () => {
  const { workflow } = await loadAt("directions");
  workflow.observe(toolEnd("save_drafts"));
  assert.equal(workflow.state.draftsReady, true);
  const result = workflow.apply({ type: "request_more_directions" }, key());
  assert.equal(result.transition, null);
  assert.equal(workflow.state.stage, "directions");
  assert.equal(workflow.state.runsInStage, 1);
  assert.equal(workflow.state.draftsReady, false);
});

test("迁移：save_drafts 成功只置 draftsReady；失败不动", async () => {
  const { workflow } = await loadAt("directions");
  assert.equal(workflow.observe(toolEnd("save_drafts", { isError: true })), null);
  assert.equal(workflow.state.draftsReady, false);
  assert.equal(workflow.observe(toolEnd("save_drafts")), null);
  assert.equal(workflow.state.draftsReady, true);
  assert.equal(workflow.state.stage, "directions");
});

test("迁移：build_page 成功且 ok 且在 generate：generate → revise", async () => {
  const { workflow } = await loadAt("generate");
  const transition = workflow.observe(toolEnd("build_page", { details: { ok: true } }));
  assert.equal(transition?.to, "revise");
  assert.equal(transition?.reason, "first_page_built");
  assert.equal(workflow.state.stage, "revise");
});

test("迁移：build_page 失败 / ok 不为 true / 不在 generate：都不迁移", async () => {
  const cases: Array<[Stage, ReturnType<typeof toolEnd>]> = [
    ["generate", toolEnd("build_page", { isError: true, details: { ok: true } })],
    ["generate", toolEnd("build_page", { details: { ok: false } })],
    ["generate", toolEnd("build_page")],
    ["revise", toolEnd("build_page", { details: { ok: true } })],
    ["brief", toolEnd("build_page", { details: { ok: true } })],
  ];
  for (const [stage, signal] of cases) {
    const { workflow } = await loadAt(stage);
    assert.equal(workflow.observe(signal), null);
    assert.equal(workflow.state.stage, stage);
  }
});

test("迁移：deliver 里 render_video 成功 / export_done：deliver → revise 并记 lastExport", async () => {
  const a = await loadAt("deliver");
  const t1 = a.workflow.observe(toolEnd("render_video", { details: { mp4: "video.mp4", durationMs: 5000 } }), 100);
  assert.equal(t1?.to, "revise");
  assert.deepEqual(a.workflow.state.lastExport, { at: 100, mp4: "video.mp4", durationMs: 5000 });

  const b = await loadAt("deliver");
  const t2 = b.workflow.observe({ kind: "export_done", key: key(), mp4: "out.mp4", durationMs: 1 }, 200);
  assert.equal(t2?.to, "revise");
  assert.equal(b.workflow.state.lastExport?.mp4, "out.mp4");
});

test("迁移：export_error 回 revise 且不记 lastExport；非 deliver 时忽略", async () => {
  const a = await loadAt("deliver");
  assert.equal(a.workflow.observe({ kind: "export_error", key: key() })?.to, "revise");
  assert.equal(a.workflow.state.lastExport, undefined);

  const b = await loadAt("revise");
  assert.equal(b.workflow.observe({ kind: "export_error", key: key() }), null);
  assert.equal(b.workflow.observe({ kind: "export_done", key: key(), mp4: "x", durationMs: 1 }), null);
  assert.equal(b.workflow.state.stage, "revise");
});

test("迁移：其余工具（含 web_* / ask_choice / write_file）一律不迁移", async () => {
  const { workflow } = await loadAt("brief");
  for (const name of ["web_search", "web_fetch", "ask_choice", "write_file", "edit_file", "read_file", "unknown_tool"]) {
    assert.equal(workflow.observe(toolEnd(name)), null);
  }
  assert.equal(workflow.state.stage, "brief");
});

/* ───────── 幂等与重启 ───────── */

test("幂等：同一 key 重复投递不重复迁移，也不重复计数", async () => {
  const { workflow } = await loadAt("directions");
  const signal = { kind: "action" as const, key: "same", action: { type: "request_more_directions" as const } };
  workflow.observe(signal);
  workflow.observe(signal);
  workflow.observe(signal);
  assert.equal(workflow.state.runsInStage, 1);

  const { workflow: w2 } = await loadAt("generate");
  const build = { ...toolEnd("build_page", { details: { ok: true } }), key: "build-1" };
  assert.equal(w2.observe(build)?.to, "revise");
  assert.equal(w2.observe(build), null);
  assert.equal(w2.state.stage, "revise");
});

test("幂等：同一事件序列重放两次，状态与落盘文件完全一致", async () => {
  const sequence = [
    { kind: "action" as const, key: "a1", action: { type: "confirm_brief" as const } },
    { kind: "tool_end" as const, key: "t1", toolName: "save_drafts", isError: false },
    { kind: "action" as const, key: "a2", action: { type: "select_draft" as const, draftId: "A" } },
    { kind: "tool_end" as const, key: "t2", toolName: "build_page", isError: false, details: { ok: true } },
  ];
  const { dir, workflow } = await loadAt("brief");
  for (const signal of sequence) workflow.observe(signal, 1000);
  await workflow.flush();
  const first = await readFile(join(dir, STATE_FILE), "utf8");
  for (const signal of sequence) workflow.observe(signal, 2000);
  await workflow.flush();
  assert.equal(await readFile(join(dir, STATE_FILE), "utf8"), first);
  assert.equal(workflow.state.stage, "revise");
});

test("幂等：杀进程重启（重新 load）后，已处理的信号重放不会二次迁移", async () => {
  const { dir, workflow } = await loadAt("directions");
  const select = { kind: "action" as const, key: "sel", action: { type: "select_draft" as const, draftId: "C" } };
  workflow.observe(select);
  await workflow.flush();

  const reborn = await Workflow.load(dir);
  assert.equal(reborn.state.stage, "generate");
  assert.equal(reborn.state.selectedDraftId, "C");
  assert.equal(reborn.observe(select), null);
  assert.equal(reborn.state.stage, "generate");
});

test("recent 只保留最近 100 个键", async () => {
  const { workflow } = await loadAt("brief");
  for (let i = 0; i < 150; i += 1) workflow.observe(toolEnd("read_file"));
  assert.equal(workflow.state.recent.length, 100);
});

/* ───────── 动作校验 ───────── */

test("apply：阶段不对返回 409 且不改状态、不记幂等键", async () => {
  const wrongStage: Array<[Stage, WorkflowAction]> = [
    ["directions", { type: "confirm_brief" }],
    ["revise", { type: "skip_brief" }],
    ["brief", { type: "select_draft", draftId: "A" }],
    ["generate", { type: "request_more_directions" }],
  ];
  for (const [stage, action] of wrongStage) {
    const { workflow } = await loadAt(stage);
    const before = structuredClone(workflow.state);
    assert.throws(
      () => workflow.apply(action, key()),
      (error: unknown) => error instanceof WorkflowError && error.status === 409,
    );
    assert.deepEqual(workflow.state, before);
  }
});

test("apply：select_draft 缺 draftId 返回 400；未实现的动作返回 501", async () => {
  const { workflow } = await loadAt("directions");
  assert.throws(
    () => workflow.apply({ type: "select_draft", draftId: " " }, key()),
    (error: unknown) => error instanceof WorkflowError && error.status === 400,
  );
  assert.throws(
    () => workflow.apply({ type: "revert" } as unknown as WorkflowAction, key()),
    (error: unknown) => error instanceof WorkflowError && error.status === 501,
  );
});

test("apply：每个动作都带 userText 与 note.meta（模型要知道用户做了什么）", async () => {
  const brief = (await loadAt("brief")).workflow.apply({ type: "confirm_brief" }, key());
  assert.match(brief.userText, /需求已确认/);
  assert.deepEqual(brief.note.meta, { type: "action", action: "confirm_brief" });
  const skip = (await loadAt("brief")).workflow.apply({ type: "skip_brief" }, key());
  assert.match(skip.userText, /直接给方向/);
});

test("transitionNote：meta 带 from / to / reason，供崩溃后重建", async () => {
  const { workflow } = await loadAt("brief");
  const transition = workflow.apply({ type: "confirm_brief" }, key()).transition;
  assert.ok(transition);
  const note = Workflow.transitionNote(transition);
  assert.deepEqual(note.meta, { type: "stage_changed", from: "brief", to: "directions", reason: "brief_confirmed" });
  assert.match(note.text, /简报 → 方向/);
});

/* ───────── 硬拦：阶段 × 被拦工具 ───────── */

const EXPENSIVE = ["build_page", "preview_sheet", "synth_voice", "synth_music", "render_video"];
const ALWAYS_ALLOWED = [
  "write_file", "edit_file", "read_file", "list_dir", "web_search", "web_fetch", "ask_choice", "spawn_subagents", "read_skill",
];

const BLOCKED: Record<Stage, string[]> = {
  brief: [...EXPENSIVE, "save_drafts"],
  // 方向阶段放行 preview_sheet：草稿页写完要自检（见 STAGE_SPECS.directions）
  directions: EXPENSIVE.filter((tool) => tool !== "preview_sheet"),
  generate: ["render_video"],
  revise: ["render_video"],
  // 导出由 system 的 start_export 起 job，交付阶段也拦，免得模型并行再导一次
  deliver: ["render_video"],
};

for (const stage of STAGES) {
  test(`硬拦：${stage} 阶段 —— 被拦清单精确匹配，其余全部放行`, async () => {
    const { workflow } = await loadAt(stage);
    const everyTool = [...EXPENSIVE, "save_drafts", ...ALWAYS_ALLOWED];
    for (const tool of everyTool) {
      const verdict = workflow.canCall(tool);
      const shouldBlock = BLOCKED[stage].includes(tool);
      assert.equal(verdict.block, shouldBlock, `${stage} / ${tool}`);
      if (shouldBlock) {
        assert.ok(verdict.reason?.includes(tool), "reason 要点名工具");
        assert.ok(verdict.reason?.includes(STAGE_SPECS[stage].label), "reason 要点名当前阶段");
        assert.ok(verdict.reason?.includes("现在应该做的是"), "reason 要告诉模型该做什么");
      } else {
        assert.equal(verdict.reason, undefined);
      }
    }
  });
}

test("硬拦：reason 说明工具在哪些阶段才可用", async () => {
  const { workflow } = await loadAt("brief");
  const reason = workflow.canCall("build_page").reason ?? "";
  assert.match(reason, /「生成」/);
  assert.match(reason, /「修改」/);
  // render_video 现在五个阶段都拦（导出统一由 system / UI 触发）
  assert.match(workflow.canCall("render_video").reason ?? "", /当前不可用/);
  assert.match(workflow.canCall("preview_sheet").reason ?? "", /「方向」/);
});

test("硬拦：迁移后立刻生效（brief 拦 build_page，到 generate 放行）", async () => {
  const { workflow } = await loadAt("brief");
  assert.equal(workflow.canCall("build_page").block, true);
  workflow.apply({ type: "confirm_brief" }, key());
  assert.equal(workflow.canCall("build_page").block, true);
  workflow.apply({ type: "select_draft", draftId: "A" }, key());
  assert.equal(workflow.canCall("build_page").block, false);
});

/* ───────── 导出 ───────── */

test("导出：start_export 在生成 / 修改阶段进入交付，不过模型（没有 user 消息）", async () => {
  for (const stage of ["generate", "revise"] as const) {
    const { workflow } = await loadAt(stage);
    const result = workflow.apply({ type: "start_export" }, key());
    assert.equal(workflow.state.stage, "deliver");
    assert.equal(result.transition?.reason, "export_requested");
    assert.equal(result.userText, "", "导出不过模型");
    assert.deepEqual(result.note.meta, { type: "action", action: "start_export" });
  }
});

test("导出：start_export 在简报 / 方向 / 交付阶段 409，不改状态", async () => {
  for (const stage of ["brief", "directions", "deliver"] as const) {
    const { workflow } = await loadAt(stage);
    const before = structuredClone(workflow.state);
    assert.throws(
      () => workflow.apply({ type: "start_export" }, key()),
      (error: unknown) => error instanceof WorkflowError && error.status === 409,
    );
    assert.deepEqual(workflow.state, before);
  }
});

test("导出：export_done / export_error 都回到修改；deliver 里重复 start_export 不迁移", async () => {
  const done = await loadAt("revise");
  done.workflow.apply({ type: "start_export" }, key());
  const finished = done.workflow.observe({ kind: "export_done", key: key(), mp4: "video.mp4", durationMs: 12_000 }, 500);
  assert.equal(finished?.to, "revise");
  assert.deepEqual(done.workflow.state.lastExport, { at: 500, mp4: "video.mp4", durationMs: 12_000 });

  const failed = await loadAt("revise");
  failed.workflow.apply({ type: "start_export" }, key());
  assert.equal(failed.workflow.observe({ kind: "export_error", key: key() })?.to, "revise");
  assert.equal(failed.workflow.state.lastExport, undefined);
});

test("导出：render_video 工具成功（deliver → revise，记 lastExport）", async () => {
  const { workflow } = await loadAt("revise");
  workflow.apply({ type: "start_export" }, key());
  const transition = workflow.observe(toolEnd("render_video", { details: { mp4: "video.mp4", durationMs: 8000 } }), 900);
  assert.equal(transition?.to, "revise");
  assert.deepEqual(workflow.state.lastExport, { at: 900, mp4: "video.mp4", durationMs: 8000 });
});

test("手写页面：生成阶段写出 page.html → 自动进入修改（没有 build_page 时的第一版）", async () => {
  for (const toolName of ["write_file", "edit_file"]) {
    const { workflow } = await loadAt("generate");
    const transition = workflow.observe(toolEnd(toolName, { details: { path: "page.html", bytes: 120 } }));
    assert.equal(transition?.to, "revise", toolName);
    assert.equal(transition?.reason, "first_page_built");
  }
});

test("手写页面：写别的文件、失败、已不在生成阶段，都不迁移", async () => {
  const cases: Array<[Stage, ReturnType<typeof toolEnd>]> = [
    ["generate", toolEnd("write_file", { details: { path: "frames/f01.html" } })],
    ["generate", toolEnd("edit_file", { details: { path: "page.json" } })],
    ["generate", toolEnd("write_file", { isError: true, details: { path: "page.html" } })],
    ["generate", toolEnd("write_file")],
    ["brief", toolEnd("write_file", { details: { path: "page.html" } })],
    ["revise", toolEnd("write_file", { details: { path: "page.html" } })],
  ];
  for (const [stage, signal] of cases) {
    const { workflow } = await loadAt(stage);
    assert.equal(workflow.observe(signal), null);
    assert.equal(workflow.state.stage, stage);
  }
});
