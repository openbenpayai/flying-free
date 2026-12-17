/**
 * Agent CLI 命令层（`src/cli/commands.ts`）：参数解析、模板查询、init、inspect、render、doctor，
 * 以及 init 出来的项目与 Studio 数据层（listProjects / 阶段推断）的兼容性。
 * 截图与导出都注入假实现，不起 Chrome / ffmpeg。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ExportError, type ExportOptions, type ExportResult } from "../render/export.ts";
import type { SheetOptions, SheetResult } from "../render/sheet.ts";
import { listProjects, readWorkflowEffective } from "../server/project.ts";
import { parseArgv, parsePositiveInt } from "./args.ts";
import {
  doctorCommand,
  initCommand,
  inspectCommand,
  packageRootOf,
  renderCommand,
  templateCommand,
  templatesCommand,
} from "./commands.ts";
import { CliError } from "./errors.ts";
import { prepareStudioTarget } from "./studio.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

/* ───────── args ───────── */

test("parseArgv：值参数、等号写法、布尔开关、别名、未知参数与缺值", () => {
  const spec = {
    value: ["frames", "output"],
    boolean: ["json", "help"],
    aliases: { j: "json", h: "help", n: "frames" },
  } as const;

  const parsed = parseArgv(["proj", "--frames", "9", "--output=preview.jpg", "--json", "-h"], spec);
  assert.deepEqual(parsed.positionals, ["proj"]);
  assert.deepEqual(parsed.values, { frames: "9", output: "preview.jpg" });
  assert.deepEqual(parsed.flags, { json: true, help: true });
  assert.deepEqual(parsed.errors, []);

  const shortValue = parseArgv(["-n", "3"], spec);
  assert.equal(shortValue.values.frames, "3");

  const bad = parseArgv(["--nope", "--frames", "--json=1"], spec);
  assert.equal(bad.errors.length, 3);

  assert.equal(parsePositiveInt("12"), 12);
  assert.equal(parsePositiveInt("0"), undefined);
  assert.equal(parsePositiveInt("-3"), undefined);
  assert.equal(parsePositiveInt("1.5"), undefined);
  assert.equal(parsePositiveInt(undefined), undefined);
});

/* ───────── templates / template ───────── */

test("templates：列出 12 个入口模板与领域规范；template 返回完整 SKILL.md，未知 id 报错", async () => {
  const root = packageRootOf();
  const list = await templatesCommand(root);
  assert.equal(list.count, 12);
  assert.equal(list.templates.length, 12);
  assert.ok(list.templates.some((item) => item.id === "math-dynamic-demo"));
  assert.ok(list.otherSkills.some((item) => item.id === "education"));
  assert.ok(list.otherSkills.some((item) => item.id === "business"));

  const detail = await templateCommand(root, "math-dynamic-demo");
  assert.equal(detail.id, "math-dynamic-demo");
  assert.equal(detail.template, true);
  assert.match(detail.source, /^---\nname: math-dynamic-demo/);
  assert.match(detail.body, /页面契约/);
  assert.equal(detail.meta.canvas, "16:9");

  const domain = await templateCommand(root, "education");
  assert.equal(domain.template, false);
  assert.match(domain.body, /教学领域规范/);

  await assert.rejects(
    () => templateCommand(root, "no-such-template"),
    (error: unknown) => error instanceof CliError && error.code === "unknown_template",
  );
});

/* ───────── init ───────── */

test("init：写入 .project.json；模板默认画幅；已存在时只更新传入字段；非法输入报错", async () => {
  const root = await tempDir("ff-cli-init-");
  const created = await initCommand({
    cwd: root,
    target: "pythagorean",
    template: "math-dynamic-demo",
    title: "勾股定理",
    packageRoot: packageRootOf(),
  });
  assert.equal(created.created, true);
  assert.equal(created.id, "pythagorean");
  assert.equal(created.canvas, "16:9");
  assert.equal(created.template, "math-dynamic-demo");
  const meta = JSON.parse(await readFile(join(root, "pythagorean", ".project.json"), "utf8")) as Record<string, unknown>;
  assert.equal(meta.id, "pythagorean");
  assert.equal(meta.title, "勾股定理");
  assert.equal(meta.template, "math-dynamic-demo");
  assert.equal(meta.canvas, "16:9");

  // 不传 --canvas 时用模板画幅
  const portrait = await initCommand({ cwd: root, target: "portrait", template: "data-story", packageRoot: packageRootOf() });
  assert.equal(portrait.canvas, "9:16");
  assert.equal(portrait.title, "portrait");

  // 再次 init：不覆盖已有标题，只更新传入字段
  const again = await initCommand({ cwd: root, target: "pythagorean", canvas: "9:16", packageRoot: packageRootOf() });
  assert.equal(again.created, false);
  assert.equal(again.title, "勾股定理");
  assert.equal(again.canvas, "9:16");
  assert.equal(again.template, "math-dynamic-demo");

  await assert.rejects(
    () => initCommand({ cwd: root, target: "勾股定理", packageRoot: packageRootOf() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_project_id",
  );
  await assert.rejects(
    () => initCommand({ cwd: root, target: "x1", template: "nope", packageRoot: packageRootOf() }),
    (error: unknown) => error instanceof CliError && error.code === "unknown_template",
  );
  await assert.rejects(
    () => initCommand({ cwd: root, target: "x2", canvas: "3:2", packageRoot: packageRootOf() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_canvas",
  );
});

test("Studio 兼容：init 的项目被 listProjects 识别；写出 page.html 后推断为修改阶段（revise）", async () => {
  const root = await tempDir("ff-cli-studio-");
  const work = join(root, "work");
  await mkdir(work, { recursive: true });
  const sessionsRoot = join(root, "sessions");

  await initCommand({ cwd: work, target: "pythagorean", template: "math-dynamic-demo", packageRoot: packageRootOf() });
  const before = await listProjects(work, { sessionsRoot });
  assert.equal(before.length, 1);
  assert.equal(before[0]?.id, "pythagorean");
  assert.equal(before[0]?.template, "math-dynamic-demo");
  assert.equal(before[0]?.stage, "brief");

  await writeFile(join(work, "pythagorean", "page.html"), "<!doctype html>");
  const after = await listProjects(work, { sessionsRoot });
  assert.equal(after[0]?.hasPage, true);
  assert.equal(after[0]?.stage, "revise");
  assert.equal((await readWorkflowEffective(join(work, "pythagorean"))).stage, "revise");
});

/* ───────── inspect ───────── */

const sheetResult = (over: Partial<SheetResult> = {}): SheetResult => ({
  entry: "page.html",
  width: 1280,
  height: 720,
  frames: 3,
  timesMs: [0, 500, 1000],
  durationMs: 1000,
  durationSource: "data-duration",
  blockedRequests: [],
  pageErrors: [],
  image: Buffer.from("jpeg-bytes"),
  ...over,
});

test("inspect：调用截图（透传 frames / canvas）、写出拼图并汇总 warnings；越界输出、缺页、非法帧数报错", async () => {
  const dir = await tempDir("ff-cli-inspect-");
  let received: SheetOptions | undefined;
  const result = await inspectCommand({
    projectDir: dir,
    frames: 3,
    canvas: "9:16",
    output: "shots/sheet.jpg",
    runSheet: async (options) => {
      received = options;
      return sheetResult({
        blockedRequests: ["https://cdn.example.com/x.css"],
        pageErrors: ["ReferenceError: foo is not defined"],
        durationSource: "default",
      });
    },
  });

  assert.equal(received?.projectDir, dir);
  assert.equal(received?.frames, 3);
  assert.equal(received?.canvas, "9:16");
  assert.equal(result.success, true);
  assert.equal(result.output, "shots/sheet.jpg");
  assert.equal(await readFile(result.outputPath, "utf8"), "jpeg-bytes");
  assert.equal(result.width, 1280);
  assert.equal(result.frames, 3);
  assert.deepEqual(result.pageErrors, ["ReferenceError: foo is not defined"]);
  assert.deepEqual(result.blockedRequests, ["https://cdn.example.com/x.css"]);
  assert.equal(result.warnings.length, 3);
  assert.match(result.warnings[0] ?? "", /外网/);
  assert.match(result.warnings[1] ?? "", /报错/);
  assert.match(result.warnings[2] ?? "", /5 秒/);

  const plain = await inspectCommand({ projectDir: dir, runSheet: async () => sheetResult() });
  assert.equal(plain.output, "preview.jpg");
  assert.equal(plain.warnings.length, 0);

  await assert.rejects(
    () => inspectCommand({ projectDir: dir, output: "../escape.jpg", runSheet: async () => sheetResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_output",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: join(dir, "missing") }),
    (error: unknown) => error instanceof CliError && error.code === "no_project",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, frames: 0 }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_args",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, canvas: "3:2" }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_canvas",
  );
  await assert.rejects(
    () =>
      inspectCommand({
        projectDir: dir,
        runSheet: async () => {
          throw new Error("项目里还没有 page.html，先写出页面再自检。");
        },
      }),
    (error: unknown) => error instanceof CliError && error.code === "no_page",
  );
});

/* ───────── render ───────── */

const exportResult = (over: Partial<ExportResult> = {}): ExportResult => ({
  mp4: "demo.mp4",
  width: 1920,
  height: 1080,
  fps: 30,
  durationMs: 12_000,
  totalFrames: 360,
  bytes: 1234,
  durationSource: "data-duration",
  warnings: [],
  elapsedMs: 50,
  ...over,
});

test("render：透传 output / canvas / fps 与进度；错误映射为 CliError", async () => {
  const dir = await tempDir("ff-cli-render-");
  let seen: ExportOptions | undefined;
  const progressSeen: string[] = [];
  const result = await renderCommand({
    projectDir: dir,
    output: "result.mp4",
    canvas: "9:16",
    fps: 24,
    onProgress: (progress) => void progressSeen.push(`${progress.phase}:${progress.done}/${progress.total}`),
    runExport: async (options) => {
      seen = options;
      options.onProgress?.({ phase: "render", done: 1, total: 12, text: "渲染 1 / 12 帧" });
      return exportResult({ mp4: "result.mp4", width: 1080, height: 1920, fps: 24, durationMs: 1000 });
    },
  });

  assert.equal(seen?.output, "result.mp4");
  assert.equal(seen?.canvas, "9:16");
  assert.equal(seen?.fps, 24);
  assert.deepEqual(progressSeen, ["render:1/12"]);
  assert.equal(result.success, true);
  assert.equal(result.output, "result.mp4");
  assert.equal(result.outputPath, resolve(dir, "result.mp4"));
  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.fps, 24);
  assert.equal(result.durationMs, 1000);

  await assert.rejects(
    () => renderCommand({ projectDir: dir, output: "../bad.mp4", runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_output",
  );
  await assert.rejects(
    () => renderCommand({ projectDir: dir, canvas: "3:2", runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_canvas",
  );
  await assert.rejects(
    () => renderCommand({ projectDir: dir, fps: 0, runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_args",
  );
  await assert.rejects(
    () =>
      renderCommand({
        projectDir: dir,
        runExport: async () => {
          throw new ExportError("missing_deps", "缺少依赖", "安装 ffmpeg");
        },
      }),
    (error: unknown) => error instanceof CliError && error.code === "missing_deps" && error.hint === "安装 ffmpeg",
  );
  await assert.rejects(
    () => renderCommand({ projectDir: join(dir, "nope"), runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "no_project",
  );
});

/* ───────── doctor ───────── */

test("doctor：依赖齐全 success；缺项时列 missing 与 hints，退出判断交给 success", async () => {
  const root = packageRootOf();
  const ok = await doctorCommand({ packageRoot: root, env: {}, exists: () => true, nodeVersion: "22.22.3" });
  assert.equal(ok.success, true);
  assert.equal(ok.node.ok, true);
  assert.equal(ok.inspect.ok, true);
  assert.equal(ok.render.ok, true);
  assert.equal(ok.templates.ok, true);
  assert.equal(ok.studio.ok, true);
  assert.deepEqual(ok.missing, []);
  assert.deepEqual(ok.hints, []);

  const none = await doctorCommand({ packageRoot: root, env: {}, exists: () => false, nodeVersion: "20.10.0" });
  assert.equal(none.success, false);
  assert.equal(none.node.ok, false);
  assert.equal(none.inspect.ok, false);
  assert.equal(none.render.ok, false);
  assert.equal(none.studio.ok, false);
  assert.deepEqual(none.missing, ["node", "ffmpeg", "ffprobe", "chrome"]);
  assert.ok(none.hints.length >= 4);
  // 模板目录直接读真实仓库，不随注入的 exists 变
  assert.equal(none.templates.ok, true);
});

/* ───────── studio 目标 ───────── */

test("studio 目标：校验项目并把工作目录 / 当前项目写进设置文件", async () => {
  const root = await tempDir("ff-cli-studio-target-");
  const work = join(root, "work");
  await mkdir(work, { recursive: true });
  const dir = join(work, "demo");
  const settingsFile = join(root, "settings.json");

  await assert.rejects(
    () => prepareStudioTarget({ projectDir: dir, settingsFile }),
    (error: unknown) => error instanceof CliError && error.code === "no_project",
  );

  await initCommand({ cwd: work, target: "demo", packageRoot: packageRootOf() });
  const target = await prepareStudioTarget({ projectDir: dir, settingsFile });
  assert.equal(target.id, "demo");
  assert.equal(target.dir, dir);
  assert.equal(target.workCwd, work);

  const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
  assert.equal(settings.workCwd, work);
  assert.equal(settings.projectId, "demo");
});

/* ───────── 对外 Skill 文档与实现同步 ───────── */

test("skills/flying-free：SKILL.md 引用的命令都已实现，references 文件齐全，模板索引覆盖所有模板与技能", async () => {
  const root = packageRootOf();
  const skillDir = join(root, "skills", "flying-free");
  const skill = await readFile(join(skillDir, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: flying-free\n/);
  for (const command of ["doctor", "templates", "template", "init", "inspect", "render", "preview", "studio"]) {
    assert.ok(skill.includes(`flying-free ${command}`), `SKILL.md 没有提到子命令 ${command}`);
  }
  for (const reference of ["creation", "html-protocol", "animation", "templates", "quality-check"]) {
    assert.ok(skill.includes(`references/${reference}.md`), `SKILL.md 没有引用 references/${reference}.md`);
    await assert.doesNotReject(readFile(join(skillDir, "references", `${reference}.md`), "utf8"));
  }

  const index = await templatesCommand(root);
  const markdown = await readFile(join(skillDir, "references", "templates.md"), "utf8");
  for (const template of index.templates) {
    assert.ok(markdown.includes(`\`${template.id}\``), `templates.md 缺少模板 ${template.id}`);
    assert.ok(markdown.includes(template.canvas), `templates.md 没有写 ${template.id} 的画幅`);
  }
  for (const other of index.otherSkills) {
    assert.ok(markdown.includes(`\`${other.id}\``), `templates.md 缺少技能 ${other.id}`);
  }
});
