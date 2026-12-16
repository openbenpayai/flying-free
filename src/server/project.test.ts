/**
 * 项目数据层（`project.ts`）：产物文件解析、阶段对账、文件树、选稿写回、项目列表。
 * 全是临时目录里的真文件，不 mock fs。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  ensureProject,
  isProjectId,
  isSessionId,
  latestConversationSession,
  listProjectFiles,
  projectStateOf,
  listProjects,
  newProjectId,
  readDrafts,
  readProjectSnapshot,
  readResearch,
  readTextFile,
  readWorkflowEffective,
  selectDraft,
  writeProjectMeta,
  writeWorkflow,
} from "./project.ts";

const makeProject = async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-project-"));
  const workCwd = join(root, "work");
  const sessionsRoot = join(root, "sessions");
  const dir = join(workCwd, "p1");
  await mkdir(dir, { recursive: true });
  await mkdir(join(sessionsRoot, "p1", "sessions"), { recursive: true });
  return { root, workCwd, sessionsRoot, dir };
};

const write = async (dir: string, name: string, content: string): Promise<void> => {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  await writeFile(join(dir, name), content, "utf8");
};

test("research.json：正常解析；缺文件 / 坏 JSON / 空 lanes 都返回 null", async () => {
  const { dir } = await makeProject();
  assert.equal(await readResearch(dir), null);

  await write(dir, "research.json", "{ 不是 JSON");
  assert.equal(await readResearch(dir), null);

  await write(dir, "research.json", JSON.stringify({ lanes: [] }));
  assert.equal(await readResearch(dir), null);

  await write(
    dir,
    "research.json",
    JSON.stringify({
      lanes: [
        {
          id: "l1",
          title: "竞品结构",
          status: "done",
          summary: "三段式",
          facts: [{ claim: "8/10 把价格放首屏", source: "https://example.com/a" }, { claim: "" }, "不是对象"],
        },
        { title: "没有 id" },
      ],
      cautions: ["价格待确认", 42],
    }),
  );
  const research = await readResearch(dir);
  assert.ok(research);
  assert.equal(research.lanes.length, 2);
  assert.equal(research.lanes[0]?.id, "l1");
  assert.equal(research.lanes[0]?.facts?.length, 1, "空 claim 与非对象要被丢掉");
  assert.equal(research.lanes[1]?.id, "lane-2");
  assert.equal(research.lanes[1]?.status, undefined);
  assert.deepEqual(research.cautions, ["价格待确认"]);
});

test("drafts.json：解析 + 选稿写回", async () => {
  const { dir } = await makeProject();
  assert.equal(await readDrafts(dir), null);
  assert.equal(await selectDraft(dir, "a"), null, "没有草稿时选稿返回 null");

  await write(
    dir,
    "drafts.json",
    JSON.stringify({
      comparisonDimensions: ["首屏", "适配"],
      versions: [
        { id: "a", name: "暖调", recommended: true, recommendReason: "贴主题", tags: ["暖色"], highlights: { 首屏: "一屏可见" } },
        { name: "深色" },
      ],
    }),
  );
  const drafts = await readDrafts(dir);
  assert.ok(drafts);
  assert.equal(drafts.versions.length, 2);
  assert.equal(drafts.versions[1]?.id, "b", "没写 id 就按序号给字母");
  assert.deepEqual(drafts.comparisonDimensions, ["首屏", "适配"]);

  const selected = await selectDraft(dir, "a");
  assert.equal(selected?.selected, "a");
  assert.equal((await readDrafts(dir))?.selected, "a", "选中要落盘");
});

test("drafts.json：顶层数组写成 drafts / directions 也认（模型没被告知 schema 时的常见漂移）", async () => {
  const { dir } = await makeProject();
  const model = {
    project: "月球的质量有多少",
    stage: "directions",
    brief: { theme: "1.23%" },
    drafts: [
      { id: "A", name: "1.23%", tagline: "把答案放大成整屏唯一的数字" },
      { id: "B", title: "81 个月球" },
      { id: "C", tagline: "左右对照表" },
    ],
    recommendation: { note: "A 或 B 更适合做成短视频" },
  };
  await write(dir, "drafts.json", JSON.stringify(model));

  const drafts = await readDrafts(dir);
  assert.ok(drafts, "drafts[] 应该能读出来，而不是 null");
  assert.deepEqual(
    drafts.versions.map((version) => version.id),
    ["A", "B", "C"],
  );
  assert.deepEqual(
    drafts.versions.map((version) => version.name),
    ["1.23%", "81 个月球", "左右对照表"],
    "name 缺省时退到 title / tagline",
  );

  const selected = await selectDraft(dir, "B");
  assert.equal(selected?.selected, "B");

  // 写回只能补 selected：不能把 drafts[] 改写成 versions[]，也不能丢掉模型写的其它字段
  const raw = JSON.parse(await readFile(join(dir, "drafts.json"), "utf8")) as Record<string, unknown>;
  assert.equal(raw.selected, "B");
  assert.ok(Array.isArray(raw.drafts), "顶层数组键不能被改写");
  assert.equal(raw.versions, undefined);
  assert.deepEqual(raw.project, model.project);
  assert.deepEqual(raw.brief, model.brief);
  assert.deepEqual(raw.recommendation, model.recommendation);
});

test("drafts.json：没有可用的草稿数组时仍然返回 null", async () => {
  const { dir } = await makeProject();
  await write(dir, "drafts.json", JSON.stringify({ versions: [] }));
  assert.equal(await readDrafts(dir), null);
  await write(dir, "drafts.json", JSON.stringify({ project: "x", drafts: "不是数组" }));
  assert.equal(await readDrafts(dir), null);
});

test("阶段对账：有产物就算完成，阶段不会早于产物", async () => {
  const { dir } = await makeProject();
  const empty = await readWorkflowEffective(dir);
  assert.equal(empty.stage, "brief");
  assert.deepEqual(empty.completed, []);

  // agent 写了 page.html 却没更新 workflow-state.json
  await write(dir, "page.html", "<!doctype html><title>x</title>");
  const inferred = await readWorkflowEffective(dir);
  assert.equal(inferred.stage, "revise");
  assert.deepEqual(inferred.completed, ["brief", "directions", "generate"]);

  // 状态文件比产物更靠后时以文件为准
  await writeWorkflow(dir, { stage: "deliver", completed: ["brief", "directions", "generate", "revise"] });
  const ahead = await readWorkflowEffective(dir);
  assert.equal(ahead.stage, "deliver");
  assert.deepEqual(ahead.completed, ["brief", "directions", "generate", "revise"]);

  // 非法阶段被忽略：stage 退回产物证明的进度，completed 只保留合法的 + 产物推出来的
  await write(dir, "workflow-state.json", JSON.stringify({ stage: "nope", completed: ["brief", "bogus"] }));
  const bad = await readWorkflowEffective(dir);
  assert.equal(bad.stage, "revise");
  assert.deepEqual(bad.completed, ["brief", "directions", "generate"]);
});

test("阶段：状态机的 .ff/state 文件是权威，压过产物推断与旧版根目录文件", async () => {
  const { dir } = await makeProject();
  await write(dir, "page.html", "<!doctype html>");
  await write(dir, "workflow-state.json", JSON.stringify({ stage: "deliver" }));
  await write(
    dir,
    ".ff/state/workflow-state.json",
    JSON.stringify({ version: 1, stage: "directions", enteredAt: 1000, runsInStage: 0, draftsReady: false, selectedDraftId: "B", recent: [], revision: 3 }),
  );
  const effective = await readWorkflowEffective(dir);
  assert.equal(effective.stage, "directions", "有 page.html 也不能把阶段推到预览");
  assert.deepEqual(effective.completed, ["brief"]);

  const state = await projectStateOf(dir);
  assert.equal(state.stage, "directions");
  assert.equal(state.selectedDraft, "B");
  assert.ok(!(state.files ?? []).some((file) => file.startsWith(".ff")), ".ff 不进模型看到的文件列表");
});

test("阶段：旧版 research 阶段并入 brief；.ff 不出现在文件树", async () => {
  const { dir } = await makeProject();
  await write(dir, "workflow-state.json", JSON.stringify({ stage: "research", completed: ["brief"] }));
  await write(dir, ".ff/state/other.json", "{}");
  const effective = await readWorkflowEffective(dir);
  assert.equal(effective.stage, "brief");
  const listing = await listProjectFiles(dir);
  assert.ok(!listing.files.some((file) => file.path.startsWith(".ff")));
});

test("文件树：隐藏项 / node_modules / 符号链接不进列表，超过上限截断", async () => {
  const { dir, root } = await makeProject();
  await write(dir, "page.html", "<!doctype html>");
  await write(dir, ".project.json", "{}");
  await mkdir(join(dir, "assets"));
  await write(dir, "assets/hero.png", "x");
  await mkdir(join(dir, "node_modules"));
  await write(dir, "node_modules/pkg.js", "x");
  await symlink(join(root, "outside"), join(dir, "link")).catch(() => undefined);

  const { files, truncated } = await listProjectFiles(dir);
  assert.equal(truncated, false);
  const paths = files.map((file) => file.path).sort();
  assert.deepEqual(paths, ["assets", "assets/hero.png", "page.html"]);
  assert.equal(files.find((file) => file.path === "page.html")?.type, "file");
  assert.equal(files.find((file) => file.path === "assets")?.type, "dir");
});

test("readTextFile：只读文本，越界与二进制都拒绝", async () => {
  const { dir } = await makeProject();
  await write(dir, "brief.json", '{"goal":"x"}');
  const text = await readTextFile(dir, "brief.json");
  assert.equal(text.content, '{"goal":"x"}');
  assert.equal(text.truncated, false);

  await write(dir, "video.mp4", "binary");
  await assert.rejects(() => readTextFile(dir, "video.mp4"), /不是文本文件/);
  await assert.rejects(() => readTextFile(dir, "../../etc/passwd"), /越出项目目录/);
});

test("项目列表：按更新时间倒序，标题取会话首条用户消息（空壳会话不算），归档默认不列", async () => {
  const { workCwd, sessionsRoot, dir } = await makeProject();
  await ensureProject(dir, "p1");
  await writeFile(
    join(sessionsRoot, "p1", "sessions", "s1.jsonl"),
    [
      JSON.stringify({ type: "meta", version: 1, sessionId: "s1", projectId: "p1", createdAt: 1 }),
      JSON.stringify({ type: "message", seq: 1, ts: 1, message: { role: "system", content: "前缀", timestamp: 0 } }),
      JSON.stringify({ type: "message", seq: 2, ts: 2, message: { role: "user", content: "做一页咖啡上市页\n第二行", timestamp: 1 } }),
      "",
    ].join("\n"),
    "utf8",
  );
  // 刷新页面白建的空壳会话：更新时间更晚，但不能把标题顶成「未命名项目」
  const empty = join(sessionsRoot, "p1", "sessions", "empty.jsonl");
  await writeFile(
    empty,
    [
      JSON.stringify({ type: "meta", version: 1, sessionId: "empty", projectId: "p1", createdAt: 9 }),
      JSON.stringify({ type: "message", seq: 1, ts: 9, message: { role: "system", content: "前缀", timestamp: 9 } }),
      "",
    ].join("\n"),
    "utf8",
  );
  const later = new Date(Date.now() + 60_000);
  await utimes(empty, later, later);

  const second = join(workCwd, "p2");
  await ensureProject(second, "p2");
  await writeProjectMeta(second, { title: "自定义标题" });
  await write(second, "page.html", "<!doctype html>");
  await write(second, "video.mp4", "x");

  const third = join(workCwd, "p3");
  await ensureProject(third, "p3");
  await writeProjectMeta(third, { archived: true });

  const list = await listProjects(workCwd, { sessionsRoot, running: new Set(["p2"]) });
  assert.deepEqual(list.map((project) => project.id).sort(), ["p1", "p2"], "归档项目不列");
  assert.equal(list.find((project) => project.id === "p1")?.title, "做一页咖啡上市页");
  assert.equal(list.find((project) => project.id === "p2")?.title, "自定义标题");
  assert.equal(list.find((project) => project.id === "p2")?.running, true);
  assert.equal(list.find((project) => project.id === "p2")?.stage, "deliver");
  assert.equal(list.find((project) => project.id === "p2")?.hasVideo, true);

  const withArchived = await listProjects(workCwd, { sessionsRoot, includeArchived: true });
  assert.equal(withArchived.length, 3);
});

test("项目快照：一次性给齐面板要的东西；不存在的项目返回 null", async () => {
  const { workCwd, sessionsRoot, dir } = await makeProject();
  await ensureProject(dir, "p1");
  await write(dir, "page.html", "<!doctype html>");
  await write(dir, "research.json", JSON.stringify({ lanes: [{ id: "l1", title: "资料", facts: [{ claim: "a" }] }] }));
  await write(dir, "drafts.json", JSON.stringify({ versions: [{ id: "a", name: "A" }] }));

  const snapshot = await readProjectSnapshot(workCwd, "p1", { sessionsRoot });
  assert.ok(snapshot);
  assert.equal(snapshot.page, "page.html");
  assert.equal(snapshot.video, null);
  assert.equal(snapshot.videoVersion, null);
  assert.match(String(snapshot.pageVersion), /^\d+-\d+$/, "页面版本戳 = 修改时间-字节数，预览据此判断要不要重新加载");
  const before = snapshot.pageVersion;
  await write(dir, "page.html", "<!doctype html><title>改过</title>");
  const after = await readProjectSnapshot(workCwd, "p1", { sessionsRoot });
  assert.notEqual(after?.pageVersion, before, "文件改过，版本戳必须变（否则预览不会重新加载）");
  assert.equal(snapshot.workflow.stage, "revise", "page.html 存在 → 阶段到「预览」");
  assert.deepEqual(snapshot.workflow.completed, ["brief", "directions", "generate"]);
  assert.equal(snapshot.research?.lanes.length, 1);
  assert.equal(snapshot.drafts?.versions.length, 1);
  assert.ok(snapshot.files.some((file) => file.path === "page.html"));

  assert.equal(await readProjectSnapshot(workCwd, "nope", { sessionsRoot }), null);
});

test("旧项目：index.html / index.mp4 读取时迁成 page.html / video.mp4，不覆盖已有的新文件", async () => {
  const { workCwd, sessionsRoot, dir } = await makeProject();
  await ensureProject(dir, "p1");
  await write(dir, "index.html", "<!doctype html><title>旧页面</title>");
  await write(dir, "index.mp4", "旧成片");

  const migrated = await readProjectSnapshot(workCwd, "p1", { sessionsRoot });
  assert.equal(migrated?.page, "page.html");
  assert.equal(migrated?.video, "video.mp4");
  assert.equal(await readFile(join(dir, "page.html"), "utf8"), "<!doctype html><title>旧页面</title>");
  assert.equal(await readFile(join(dir, "video.mp4"), "utf8"), "旧成片");
  assert.ok(!migrated?.files.some((file) => file.path === "index.html" || file.path === "index.mp4"));

  // 新文件已存在时保留新的，旧文件不覆盖它
  const other = await makeProject();
  await ensureProject(other.dir, "p1");
  await write(other.dir, "index.html", "旧页面");
  await write(other.dir, "page.html", "<!doctype html><title>新页面</title>");
  const kept = await readProjectSnapshot(other.workCwd, "p1", { sessionsRoot: other.sessionsRoot });
  assert.equal(kept?.page, "page.html");
  assert.equal(await readFile(join(other.dir, "page.html"), "utf8"), "<!doctype html><title>新页面</title>");
});

test("项目 id 校验：挡住斜杠、点开头与超长名字", () => {
  assert.equal(isProjectId("flying-free-20250101-120000-1234"), true);
  assert.equal(isProjectId("p1"), true);
  assert.equal(isProjectId("../etc"), false);
  assert.equal(isProjectId(".hidden"), false);
  assert.equal(isProjectId("a/b"), false);
  assert.equal(isProjectId(""), false);
  assert.equal(isProjectId("x".repeat(65)), false);
});

test("会话 id 校验：UUID / s1 都行，路径穿越与空串不行", () => {
  assert.equal(isSessionId("01e36f9c-fc69-4129-815f-53192ce29e4e"), true);
  assert.equal(isSessionId("s1"), true);
  assert.equal(isSessionId("../../etc/passwd"), false);
  assert.equal(isSessionId("a/b"), false);
  assert.equal(isSessionId(".hidden"), false);
  assert.equal(isSessionId(""), false);
});

test("接回历史：最近一次有对话的会话；只有 system / note 的空壳会话与坏文件都跳过", async () => {
  const { sessionsRoot } = await makeProject();
  const sessionsDir = join(sessionsRoot, "p1", "sessions");
  const record = (message: Record<string, unknown>, seq: number): string =>
    JSON.stringify({ type: "message", seq, ts: seq, message });

  // 老会话：真聊过
  await writeFile(
    join(sessionsDir, "old.jsonl"),
    [
      JSON.stringify({ type: "meta", version: 1, sessionId: "old", projectId: "p1", createdAt: 1 }),
      record({ role: "system", content: "前缀", timestamp: 0 }, 1),
      record({ role: "user", content: "做一页咖啡上市页", timestamp: 1 }, 2),
      record({ role: "assistant", content: [{ type: "text", text: "好的" }], timestamp: 2 }, 3),
      "",
    ].join("\n"),
    "utf8",
  );
  // 刷新页面时白建的空壳：只有 system / note，更新时间更晚
  const empty = join(sessionsDir, "empty.jsonl");
  await writeFile(
    empty,
    [
      JSON.stringify({ type: "meta", version: 1, sessionId: "empty", projectId: "p1", createdAt: 9 }),
      record({ role: "system", content: "前缀", timestamp: 9 }, 1),
      record({ role: "note", text: "阶段：简报 → 方向", meta: { type: "stage_changed" }, timestamp: 9 }, 2),
      "",
    ].join("\n"),
    "utf8",
  );
  const newest = new Date(Date.now() + 60_000);
  await utimes(empty, newest, newest);
  // 坏掉的文件：半截 JSON
  const broken = join(sessionsDir, "broken.jsonl");
  await writeFile(broken, `${JSON.stringify({ type: "meta", sessionId: "broken" })}\n{"type":"messa`, "utf8");
  await utimes(broken, new Date(Date.now() + 120_000), new Date(Date.now() + 120_000));

  assert.equal(await latestConversationSession(sessionsRoot, "p1"), "old", "空壳与坏文件都不能顶掉真历史");
  assert.equal(await latestConversationSession(sessionsRoot, "p2"), undefined, "没有会话记录的项目返回 undefined");
});

test("接回历史：只有 user 消息（还没等到模型回话）也算有对话", async () => {
  const { sessionsRoot } = await makeProject();
  await writeFile(
    join(sessionsRoot, "p1", "sessions", "asked.jsonl"),
    [
      JSON.stringify({ type: "meta", version: 1, sessionId: "asked", projectId: "p1", createdAt: 1 }),
      JSON.stringify({ type: "message", seq: 1, ts: 1, message: { role: "user", content: "做一条短片", timestamp: 1 } }),
      "",
    ].join("\n"),
    "utf8",
  );
  assert.equal(await latestConversationSession(sessionsRoot, "p1"), "asked");
});

test("newProjectId：格式稳定，同秒不同随机后缀", () => {
  const now = new Date("2025-03-12T09:41:22");
  assert.match(newProjectId(now, 0.1234), /^flying-free-20250312-094122-1234$/);
  assert.match(newProjectId(now, 0.5), /^flying-free-20250312-094122-5000$/);
});
