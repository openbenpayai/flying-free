import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionBus, type SessionEvent } from "../events.ts";
import type { SkillIndex } from "../skills/index.ts";
import { ChoiceRegistry } from "./choice.ts";
import type { SessionView, ToolDeps } from "./deps.ts";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
import { createSemaphore } from "./gate.ts";
import { abortError, resolveInside } from "./path-guard.ts";

const emptySkills: SkillIndex = { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] };

const makeDeps = async () => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-tools-"));
  const bus = new SessionBus("s");
  const read = new Set<string>();
  const session: SessionView = {
    projectDir,
    markRead: (absolutePath) => void read.add(absolutePath),
    hasRead: (absolutePath) => read.has(absolutePath),
  };
  const choices = new ChoiceRegistry(bus);
  const deps: ToolDeps = { projectDir, session, bus, choices, skills: emptySkills };
  return { deps, projectDir, bus, choices };
};

const textOf = (result: { content: { type: string; text?: string }[] }): string =>
  result.content.map((block) => block.text ?? "").join("");

test("路径守卫：越界、绝对路径、符号链接越界都抛错", async () => {
  const { projectDir } = await makeDeps();
  const root = await realpath(projectDir);
  assert.equal(await resolveInside(projectDir, "a/b.txt"), join(root, "a/b.txt"));
  await assert.rejects(() => resolveInside(projectDir, "../outside.txt"), /越出项目目录/);
  await assert.rejects(() => resolveInside(projectDir, "/etc/passwd"), /相对路径/);
  await assert.rejects(() => resolveInside(projectDir, ""), /不能为空/);

  await mkdir(join(projectDir, "real"));
  await symlink(join(projectDir, "real"), join(projectDir, "link"));
  await assert.rejects(() => resolveInside(projectDir, "link/../../escape.txt"), /越出项目目录/);
});

test("read_file：带行号、offset / limit、目录报错", async () => {
  const { deps, projectDir } = await makeDeps();
  const root = await realpath(projectDir);
  await writeFile(join(projectDir, "a.txt"), "one\ntwo\nthree\n");
  const tool = readFileTool(deps);

  const all = await tool.execute("t", { path: "a.txt" });
  assert.equal(textOf(all), "     1\tone\n     2\ttwo\n     3\tthree");
  assert.equal(deps.session.hasRead(join(root, "a.txt")), true);

  const page = await tool.execute("t", { path: "a.txt", offset: 2, limit: 1 });
  assert.match(textOf(page), /^ {5}2\ttwo/);
  assert.match(textOf(page), /共 3 行，只显示到第 2 行/);
  assert.equal((page.details as { truncated: boolean }).truncated, true);

  await assert.rejects(() => tool.execute("t", { path: "." }), /是目录/);
  await assert.rejects(() => tool.execute("t", { path: "missing.txt" }));
});

test("read_file：图片返回 ImageContent，超过 5MB 报错", async () => {
  const { deps, projectDir } = await makeDeps();
  await writeFile(join(projectDir, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const image = await readFileTool(deps).execute("t", { path: "pic.png" });
  assert.equal(image.content[0]?.type, "image");
  assert.equal((image.content[0] as { mimeType: string }).mimeType, "image/png");

  await writeFile(join(projectDir, "big.png"), Buffer.alloc(5 * 1024 * 1024 + 1));
  await assert.rejects(() => readFileTool(deps).execute("t", { path: "big.png" }), /5MB/);
});

test("write_file：覆盖前必须先读；新建可以；自动建目录", async () => {
  const { deps, projectDir } = await makeDeps();
  const tool = writeFileTool(deps);

  const created = await tool.execute("t", { path: "nested/dir/a.txt", content: "hello\n" });
  assert.equal((created.details as { created: boolean }).created, true);
  assert.equal(textOf(created), "已写入 nested/dir/a.txt（6 字节）");

  // 本会话没读过的已有文件：必须先 read_file
  await writeFile(join(projectDir, "existing.txt"), "old\n");
  await assert.rejects(() => tool.execute("t", { path: "existing.txt", content: "again" }), /必须先 read_file/);

  await readFileTool(deps).execute("t", { path: "existing.txt" });
  const overwritten = await tool.execute("t", { path: "existing.txt", content: "old\nworld\n" });
  assert.equal((overwritten.details as { created: boolean }).created, false);
  assert.deepEqual((overwritten.details as { diff: { added: number; removed: number } }).diff, {
    added: 1,
    removed: 0,
    preview: ["+ world"],
  });
});

test("edit_file：先读后改、唯一匹配、replaceAll、找不到", async () => {
  const { deps, projectDir } = await makeDeps();
  await writeFile(join(projectDir, "a.txt"), "a\na\nb\n");
  const tool = editFileTool(deps);

  await assert.rejects(() => tool.execute("t", { path: "a.txt", oldString: "a", newString: "c" }), /必须先 read_file/);
  await readFileTool(deps).execute("t", { path: "a.txt" });

  await assert.rejects(() => tool.execute("t", { path: "a.txt", oldString: "a", newString: "c" }), /匹配了 2 处/);
  await assert.rejects(() => tool.execute("t", { path: "a.txt", oldString: "zzz", newString: "c" }), /没有找到/);
  await assert.rejects(() => tool.execute("t", { path: "a.txt", oldString: "", newString: "c" }), /不能为空/);
  await assert.rejects(() => tool.execute("t", { path: "missing.txt", oldString: "a", newString: "c" }), /不存在/);

  const single = await tool.execute("t", { path: "a.txt", oldString: "b", newString: "c" });
  assert.equal((single.details as { replacements: number }).replacements, 1);

  const all = await tool.execute("t", { path: "a.txt", oldString: "a", newString: "z", replaceAll: true });
  assert.equal((all.details as { replacements: number }).replacements, 2);
  const listed = await readFileTool(deps).execute("t", { path: "a.txt" });
  assert.equal(textOf(listed), "     1\tz\n     2\tz\n     3\tc");
});

test("list_dir：递归、不跟随符号链接", async () => {
  const { deps, projectDir } = await makeDeps();
  await mkdir(join(projectDir, "sub"));
  await writeFile(join(projectDir, "sub", "a.txt"), "x");
  await symlink(join(projectDir, "sub"), join(projectDir, "link"));

  const flat = await listDirTool(deps).execute("t", { path: "." });
  const flatPaths = (flat.details as { entries: { path: string }[] }).entries.map((entry) => entry.path);
  assert.deepEqual(flatPaths, ["sub"]);

  const recursive = await listDirTool(deps).execute("t", { path: ".", recursive: true });
  const paths = (recursive.details as { entries: { path: string }[] }).entries.map((entry) => entry.path);
  assert.deepEqual(paths.sort(), ["sub", "sub/a.txt"]);
});

test("list_dir：遍历途中文件被原子改名（.tmp 消失）不报错", async () => {
  const { deps, projectDir } = await makeDeps();
  const stateDir = join(projectDir, ".ff", "state");
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, "workflow-state.json"), "{}");

  // 模拟 Workflow 落盘：不断写 .tmp 再 rename 到正式文件，制造 readdir 与 stat 之间的消失竞态
  const target = join(stateDir, "workflow-state.json");
  const stopping = { done: false };
  const writer = (async () => {
    let i = 0;
    while (!stopping.done) {
      const tmp = `${target}.${process.pid}.tmp`;
      await writeFile(tmp, `{"revision":${i++}}`);
      await rename(tmp, target);
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();

  try {
    for (let round = 0; round < 200; round++) {
      const result = await listDirTool(deps).execute("t", { path: ".", recursive: true });
      const listed = (result.details as { entries: { path: string }[] }).entries.map((entry) => entry.path);
      // 正式文件始终在，临时文件不会残留成条目
      assert.ok(listed.includes(".ff/state/workflow-state.json"));
      assert.ok(!listed.some((path) => path.endsWith(".tmp")));
    }
  } finally {
    stopping.done = true;
    await writer;
  }
});

test("并发闸门：上限生效，abort 时 acquire 直接 reject", async () => {
  const gate = createSemaphore(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      const release = await gate.acquire();
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      release();
    }),
  );
  assert.equal(peak, 2);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => gate.acquire(controller.signal), (error: Error) => error.name === "AbortError");
  assert.equal(abortError().name, "AbortError");
});

test("ChoiceRegistry：发事件 → resolve / cancel / abort", async () => {
  const { choices, bus } = await makeDeps();
  const events: SessionEvent[] = [];
  bus.subscribe((envelope) => events.push(envelope.event));

  const request = { question: "选哪个？", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
  const pending = choices.request("t1", request);
  assert.ok(events.some((event) => event.type === "choice_requested" && event.toolCallId === "t1"));
  assert.deepEqual(choices.requestOf("t1"), request, "回答之前要能读到挂起的请求（服务端读选项上的 action）");
  assert.equal(choices.resolve("t1", { selectedIds: ["b"] }), true);
  assert.deepEqual(await pending, { selectedIds: ["b"] });
  assert.equal(choices.resolve("t1", { selectedIds: [] }), false);
  assert.equal(choices.requestOf("t1"), undefined);

  // 选项上的 action 会随事件带给前端
  const withAction = choices.request("t4", {
    question: "确认需求？",
    options: [
      { id: "ok", label: "确认无误", action: "confirm_brief" },
      { id: "change", label: "需要调整" },
    ],
  });
  const requested = events.find(
    (event) => event.type === "choice_requested" && event.toolCallId === "t4",
  );
  assert.equal(requested?.type === "choice_requested" ? requested.options[0]?.action : undefined, "confirm_brief");
  choices.cancel("t4");
  await withAction;

  const cancelled = choices.request("t2", request);
  choices.cancel("t2");
  assert.deepEqual(await cancelled, { selectedIds: [], cancelled: true });

  const controller = new AbortController();
  const aborted = choices.request("t3", request, controller.signal);
  controller.abort();
  await assert.rejects(() => aborted, (error: Error) => error.name === "AbortError");
  assert.deepEqual(choices.pendingIds(), []);
});
