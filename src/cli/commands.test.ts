/**
 * CLI 命令层（`src/cli/commands.ts`）：参数解析、能力文档查询、init、inspect、render、doctor。
 * 截图与导出都注入假实现，不起 Chrome / ffmpeg。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ExportError, type ExportOptions, type ExportResult, type TechnicalCheck } from "../render/export.ts";
import type { SheetOptions, SheetResult } from "../render/sheet.ts";
import { readProjectMeta } from "../project/project.ts";
import { parseArgv, parsePositiveInt } from "./args.ts";
import {
  doctorCommand,
  initCommand,
  inspectCommand,
  packageRootOf,
  renderCommand,
  skillCommand,
  skillsCommand,
} from "./commands.ts";
import { CliError } from "./errors.ts";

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

/* ───────── skills / skill ───────── */

test("skills：列出入口与能力文档；skill 返回完整 Markdown，未知 id 报错", async () => {
  const root = packageRootOf();
  const list = await skillsCommand(root);
  assert.equal(list.count, 10);
  assert.ok(list.skills.some((item) => item.id === "overview"));
  for (const id of [
    "creation",
    "direction",
    "visual-design",
    "motion-design",
    "html-protocol",
    "animation",
    "interaction",
    "content-accuracy",
    "quality-check",
  ]) {
    assert.ok(list.skills.some((item) => item.id === id), `缺少能力文档 ${id}`);
  }

  const detail = await skillCommand(root, "direction");
  assert.equal(detail.id, "direction");
  assert.match(detail.source, /^# 创意导演与叙事/);
  assert.ok(detail.description.length > 0);

  const overview = await skillCommand(root, "overview");
  assert.match(overview.source, /^---\nname: flying-free\n/);

  await assert.rejects(
    () => skillCommand(root, "no-such-skill"),
    (error: unknown) => error instanceof CliError && error.code === "unknown_skill",
  );
});

/* ───────── init ───────── */

test("init：写入 .project.json；默认画幅；已存在时只更新传入字段；非法输入报错", async () => {
  const root = await tempDir("ff-cli-init-");
  const created = await initCommand({
    cwd: root,
    target: "pythagorean",
    title: "勾股定理",
    packageRoot: packageRootOf(),
  });
  assert.equal(created.created, true);
  assert.equal(created.id, "pythagorean");
  assert.equal(created.canvas, "16:9");
  const meta = JSON.parse(await readFile(join(root, "pythagorean", ".project.json"), "utf8")) as Record<string, unknown>;
  assert.equal(meta.id, "pythagorean");
  assert.equal(meta.title, "勾股定理");
  assert.equal(meta.canvas, "16:9");

  // 不传 --canvas 时用 16:9
  const portrait = await initCommand({ cwd: root, target: "portrait", packageRoot: packageRootOf() });
  assert.equal(portrait.canvas, "16:9");
  assert.equal(portrait.title, "portrait");

  // 再次 init：不覆盖已有标题，只更新传入字段
  const again = await initCommand({ cwd: root, target: "pythagorean", canvas: "9:16", packageRoot: packageRootOf() });
  assert.equal(again.created, false);
  assert.equal(again.title, "勾股定理");
  assert.equal(again.canvas, "9:16");
  // 省略画幅时保留已有画幅（不会被重置回 16:9）
  const titleOnly = await initCommand({ cwd: root, target: "pythagorean", title: "勾股定理（新）", packageRoot: packageRootOf() });
  assert.equal(titleOnly.canvas, "9:16");
  assert.equal(titleOnly.title, "勾股定理（新）");

  await assert.rejects(
    () => initCommand({ cwd: root, target: "勾股定理", packageRoot: packageRootOf() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_project_id",
  );
  await assert.rejects(
    () => initCommand({ cwd: root, target: "x2", canvas: "3:2", packageRoot: packageRootOf() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_canvas",
  );
});

test("init 写出的 .project.json 能被项目数据层读回（画幅 / 标题）", async () => {
  const root = await tempDir("ff-cli-project-");
  const created = await initCommand({
    cwd: root,
    target: "pythagorean",
    packageRoot: packageRootOf(),
  });
  const meta = await readProjectMeta(join(root, "pythagorean"), "pythagorean");
  assert.equal(meta.canvas, created.canvas);
  assert.equal(meta.title, "pythagorean");

  await writeFile(join(root, "pythagorean", "page.html"), "<!doctype html>");
  assert.equal(await readFile(join(root, "pythagorean", "page.html"), "utf8"), "<!doctype html>");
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
  scenes: [],
  captions: [],
  audioTracks: [],
  missingAudio: [],
  layoutIssues: [],
  coverage: {
    sampling: "uniform",
    totalScenes: 0,
    coveredScenes: [],
    omittedScenes: [],
    transitionBoundariesMs: [],
    coveredTransitionBoundariesMs: [],
    omittedTransitionBoundariesMs: [],
  },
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
    entry: "drafts/A.html",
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
  assert.equal(received?.entry, "drafts/A.html", "草稿入口路径要透传给 previewSheet");
  assert.equal(result.success, true);
  assert.equal(result.output, "shots/sheet.jpg");
  assert.equal(await readFile(result.outputPath, "utf8"), "jpeg-bytes");
  assert.equal(result.width, 1280);
  assert.equal(result.frames, 3);
  assert.deepEqual(result.pageErrors, ["ReferenceError: foo is not defined"]);
  assert.deepEqual(result.blockedRequests, ["https://cdn.example.com/x.css"]);
  assert.equal(result.sampling, "uniform");
  assert.equal(result.quality.visualReviewRequired, true);
  assert.equal(result.audit.overall, "fail");
  assert.equal(result.audit.layers.render.status, "fail");
  assert.equal(result.warnings.length, 3);
  assert.match(result.warnings[0] ?? "", /外网/);
  assert.match(result.warnings[1] ?? "", /报错/);
  assert.match(result.warnings[2] ?? "", /5 秒/);

  const plain = await inspectCommand({ projectDir: dir, runSheet: async () => sheetResult() });
  assert.equal(plain.output, "preview.jpg");
  assert.equal(plain.audit.overall, "pass");
  assert.equal(plain.quality.issues.length, 0);
  assert.equal(plain.warnings.length, 0);
  assert.equal(plain.cover, undefined, "没有 cover 时不写封面");

  // 自检正式页面（page.html）且结果带 cover → 写出 cover.jpg；草稿自检不覆盖
  const withCover = await inspectCommand({
    projectDir: dir,
    runSheet: async () => sheetResult({ cover: Buffer.from("cover-bytes") }),
  });
  assert.equal(withCover.cover, "cover.jpg");
  assert.equal(await readFile(join(dir, "cover.jpg"), "utf8"), "cover-bytes");
  const draftInspect = await inspectCommand({
    projectDir: dir,
    entry: "drafts/A.html",
    runSheet: async () => sheetResult({ entry: "drafts/A.html", cover: Buffer.from("draft-cover") }),
  });
  assert.equal(draftInspect.cover, undefined);
  assert.equal(await readFile(join(dir, "cover.jpg"), "utf8"), "cover-bytes", "草稿自检不覆盖正式作品封面");

  let targetedOptions: SheetOptions | undefined;
  const targeted = await inspectCommand({
    projectDir: dir,
    timesMs: [4400, 4200],
    runSheet: async (options) => {
      targetedOptions = options;
      return sheetResult({ timesMs: [4200, 4400], frames: 2, cover: Buffer.from("detail-cover") });
    },
  });
  assert.deepEqual(targetedOptions?.timesMs, [4400, 4200]);
  assert.equal(targetedOptions?.frames, undefined);
  assert.equal(targetedOptions?.includeCover, false);
  assert.equal(targeted.output, "preview-detail.jpg");
  assert.equal(targeted.cover, undefined);
  assert.equal(await readFile(join(dir, "cover.jpg"), "utf8"), "cover-bytes", "定点检查不覆盖作品封面");

  let sampledOptions: SheetOptions | undefined;
  const sampled = await inspectCommand({
    projectDir: dir,
    sampling: "scenes",
    runSheet: async (options) => {
      sampledOptions = options;
      return sheetResult({
        coverage: {
          sampling: "scenes",
          totalScenes: 2,
          coveredScenes: ["a", "b"],
          omittedScenes: [],
          transitionBoundariesMs: [1000],
          coveredTransitionBoundariesMs: [],
          omittedTransitionBoundariesMs: [1000],
        },
      });
    },
  });
  assert.equal(sampledOptions?.sampling, "scenes");
  assert.equal(sampledOptions?.frames, undefined);
  assert.equal(sampled.output, "preview.jpg");
  assert.equal(sampled.sampling, "scenes");
  assert.equal(sampled.coverage.coveredScenes.length, 2);
  assert.equal(sampled.quality.visualReviewRequired, true);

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
    () => inspectCommand({ projectDir: dir, frames: 2, timesMs: [100] }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_args",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, sampling: "scenes", frames: 2 }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_args",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, sampling: "transitions", timesMs: [0] }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_args",
  );
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, timesMs: [-1] }),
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

test("inspect groups：一次截图调用、各组独立输出，首组回填兼容字段并按整体组写封面", async () => {
  const dir = await tempDir("ff-cli-inspect-groups-");
  let calls = 0;
  let received: SheetOptions | undefined;
  const coverage = sheetResult().coverage;
  const groups = [
    { name: "整体", sampling: "uniform" as const, frames: 2, output: "shots/full.jpg" },
    { name: "转场", timesMs: [1000, 1100], output: "shots/detail.jpg" },
  ];

  const result = await inspectCommand({
    projectDir: dir,
    groups,
    runSheet: async (options) => {
      calls += 1;
      received = options;
      return sheetResult({
        frames: 2,
        timesMs: [0, 1000],
        cover: Buffer.from("group-cover"),
        image: Buffer.from("full-image"),
        groups: [
          {
            name: "整体",
            targeted: false,
            sampling: "uniform",
            frames: 2,
            timesMs: [0, 1000],
            coverage,
            layoutIssues: [],
            image: Buffer.from("full-image"),
          },
          {
            name: "转场",
            targeted: true,
            sampling: "uniform",
            frames: 2,
            timesMs: [1000, 1100],
            coverage,
            layoutIssues: [],
            image: Buffer.from("detail-image"),
          },
        ],
      });
    },
  });

  assert.equal(calls, 1, "多组采样只调用一次 previewSheet");
  assert.equal(received?.groups?.length, 2);
  assert.deepEqual(received?.groups, [
    { name: "整体", sampling: "uniform", frames: 2 },
    { name: "转场", timesMs: [1000, 1100] },
  ], "命令层负责输出路径，传给截图层的 group 不含 output");
  assert.equal(result.output, "shots/full.jpg");
  assert.equal(result.frames, 2);
  assert.equal(result.bytes, Buffer.byteLength("full-image"));
  assert.deepEqual(result.groups?.map((group) => group.output), ["shots/full.jpg", "shots/detail.jpg"]);
  assert.deepEqual(result.groups?.map((group) => group.bytes), [
    Buffer.byteLength("full-image"),
    Buffer.byteLength("detail-image"),
  ]);
  assert.equal(await readFile(join(dir, "shots/full.jpg"), "utf8"), "full-image");
  assert.equal(await readFile(join(dir, "shots/detail.jpg"), "utf8"), "detail-image");
  assert.equal(result.cover, "cover.jpg");
  assert.equal(await readFile(join(dir, "cover.jpg"), "utf8"), "group-cover");

  // 纯定点组不写作品封面；自动生成路径重名时追加序号
  const targeted = await inspectCommand({
    projectDir: dir,
    groups: [
      { name: "转场", timesMs: [1000] },
      { name: "same", timesMs: [1100] },
      { name: "same", timesMs: [1200] },
    ],
    runSheet: async () =>
      sheetResult({
        cover: Buffer.from("targeted-cover"),
        groups: [1000, 1100, 1200].map((time, index) => ({
          name: index === 0 ? "转场" : "same",
          targeted: true,
          sampling: "uniform" as const,
          frames: 1,
          timesMs: [time],
          coverage,
          layoutIssues: [],
          image: Buffer.from(`detail-${index}`),
        })),
      }),
  });
  assert.deepEqual(targeted.groups?.map((group) => group.output), [
    "preview-detail.jpg",
    "preview-detail-same.jpg",
    "preview-detail-same-2.jpg",
  ]);
  assert.equal(targeted.cover, undefined);
  assert.equal(await readFile(join(dir, "cover.jpg"), "utf8"), "group-cover", "纯定点组不覆盖封面");

  await assert.rejects(
    () =>
      inspectCommand({
        projectDir: dir,
        groups: [
          { name: "a", timesMs: [0], output: "same.jpg" },
          { name: "b", timesMs: [1], output: "same.jpg" },
        ],
        runSheet: async () => sheetResult(),
      }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_output",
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
  fingerprint: "sha256:test",
  technicalCheck: {
    status: "pass",
    video: { width: 1920, height: 1080, fps: 30, durationMs: 12_000, codec: "h264" },
    audio: { present: false },
    checks: [
      { id: "video-resolution", status: "pass", message: "分辨率 1920×1080（h264）" },
      { id: "video-fps", status: "pass", message: "帧率 30 fps" },
      { id: "video-duration", status: "pass", message: "时长 12.00s" },
      { id: "audio-track", status: "pass", message: "页面未声明音频，成片无音轨" },
    ],
  } satisfies TechnicalCheck,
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
  assert.deepEqual(seen?.canvas, { width: 1080, height: 1920 });
  assert.equal(seen?.fps, 24);
  assert.deepEqual(progressSeen, ["render:1/12"]);
  assert.equal(result.success, true);
  assert.equal(result.spec, "9x16-1080p");
  assert.equal(result.output, "result.mp4");
  assert.equal(result.outputPath, resolve(dir, "result.mp4"));
  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.fps, 24);
  assert.equal(result.durationMs, 1000);
  assert.equal(result.technicalCheck.status, "pass");

  await assert.rejects(
    () => renderCommand({ projectDir: dir, output: "../bad.mp4", runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_output",
  );
  await assert.rejects(
    () => renderCommand({ projectDir: dir, canvas: "3:2", runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_canvas",
  );
  await assert.rejects(
    () => renderCommand({ projectDir: dir, resolution: "8k", runExport: async () => exportResult() }),
    (error: unknown) => error instanceof CliError && error.code === "invalid_resolution",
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

test("render：指定 resolution / canvas 时按规格尺寸导出，默认文件名带规格后缀", async () => {
  const dir = await tempDir("ff-cli-render-spec-");
  await writeFile(join(dir, ".project.json"), JSON.stringify({ id: "demo", title: "年度报告", canvas: "16:9" }));
  let seen: ExportOptions | undefined;
  const result = await renderCommand({
    projectDir: dir,
    canvas: "9:16",
    resolution: "4k",
    runExport: async (options) => {
      seen = options;
      return exportResult({ mp4: options.output ?? "x.mp4", width: 2160, height: 3840 });
    },
  });
  assert.deepEqual(seen?.canvas, { width: 2160, height: 3840 });
  assert.equal(seen?.output, "年度报告-9x16-4k.mp4");
  assert.equal(result.output, "年度报告-9x16-4k.mp4");
  assert.equal(result.spec, "9x16-4k");

  // 只传 resolution：比例沿用项目声明画幅；默认 1080P 也带规格后缀
  let seen2: ExportOptions | undefined;
  const second = await renderCommand({
    projectDir: dir,
    resolution: "720p",
    runExport: async (options) => {
      seen2 = options;
      return exportResult({ mp4: options.output ?? "x.mp4", width: 1280, height: 720 });
    },
  });
  assert.deepEqual(seen2?.canvas, { width: 1280, height: 720 });
  assert.equal(second.output, "年度报告-16x9-720p.mp4");
  assert.equal(second.spec, "16x9-720p");
});

/* ───────── doctor ───────── */

test("doctor：依赖齐全 success；缺项时列 missing 与 hints，退出判断交给 success", async () => {
  const root = packageRootOf();
  const ok = await doctorCommand({ packageRoot: root, env: {}, exists: () => true, nodeVersion: "22.22.3" });
  assert.equal(ok.success, true);
  assert.equal(ok.node.ok, true);
  assert.equal(ok.inspect.ok, true);
  assert.equal(ok.render.ok, true);
  assert.equal(ok.skills.ok, true);
  assert.equal(ok.skills.count, 10);
  assert.equal(ok.viewer.ok, true);
  assert.deepEqual(ok.missing, []);
  assert.deepEqual(ok.hints, []);

  const none = await doctorCommand({ packageRoot: root, env: {}, exists: () => false, nodeVersion: "20.10.0" });
  assert.equal(none.success, false);
  assert.equal(none.node.ok, false);
  assert.equal(none.inspect.ok, false);
  assert.equal(none.render.ok, false);
  assert.equal(none.viewer.ok, false);
  assert.deepEqual(none.missing, ["node", "ffmpeg", "ffprobe", "chrome"]);
  assert.ok(none.hints.length >= 4);
  // Skill 目录直接读真实仓库，不随注入的 exists 变
  assert.equal(none.skills.ok, true);
});

/* ───────── 对外 Skill 文档与实现同步 ───────── */

test("skills/flying-free：SKILL.md 引用的命令都已实现，references 文件齐全且无模板入口", async () => {
  const root = packageRootOf();
  const skillDir = join(root, "skills", "flying-free");
  const skill = await readFile(join(skillDir, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: flying-free\n/);
  for (const command of ["doctor", "skills", "skill", "init", "voice", "inspect", "render", "preview"]) {
    assert.ok(skill.includes(`flying-free ${command}`), `SKILL.md 没有提到子命令 ${command}`);
  }
  for (const reference of [
    "creation",
    "direction",
    "visual-design",
    "motion-design",
    "html-protocol",
    "animation",
    "interaction",
    "content-accuracy",
    "quality-check",
  ]) {
    assert.ok(skill.includes(`references/${reference}.md`), `SKILL.md 没有引用 references/${reference}.md`);
    await assert.doesNotReject(readFile(join(skillDir, "references", `${reference}.md`), "utf8"));
  }
  assert.doesNotMatch(skill, /list_templates|flying-free templates|--template/);
  await assert.rejects(readFile(join(skillDir, "references", "templates.md"), "utf8"));
});

test("skills/flying-free：不再出现已废弃的工具名", async () => {
  const root = packageRootOf();
  const skillDir = join(root, "skills", "flying-free");
  const referencesDir = join(skillDir, "references");
  const files = [join(skillDir, "SKILL.md")];
  for (const name of await readdir(referencesDir)) {
    if (name.endsWith(".md")) files.push(join(referencesDir, name));
  }
  // 这些名字是早期通用能力写法或已被替代的工具：文档必须用真实工具名，
  // 否则模型会去调用不存在的工具。
  const retired = [
    "ask_choice",
    "web_search",
    "web_fetch",
    "read_file",
    "write_file",
    "edit_file",
    // 已合并进新工具的旧入口名：文档必须直接教新名字，避免模型调用不存在的工具
    "list_skills",
    "list_projects",
    "get_project_state",
    "create_project",
    "save_brief",
    "write_page",
    "edit_page",
  ];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const name of retired) {
      assert.ok(
        !new RegExp(`\\b${name}\\b`).test(text),
        `${file} 仍提到已废弃的工具名 ${name}，请改用真实工具名`,
      );
    }
  }
});

test("skills/flying-free：验收规则收敛、按需验收，且不残留强制播放器验证与额外画幅检查", async () => {
  const root = packageRootOf();
  const skillDir = join(root, "skills", "flying-free");
  const read = (file: string) => readFile(join(skillDir, file), "utf8");
  const skill = await read("SKILL.md");
  const qualityCheck = await read("references/quality-check.md");
  const creation = await read("references/creation.md");
  const animation = await read("references/animation.md");
  const htmlProtocol = await read("references/html-protocol.md");
  const motionDesign = await read("references/motion-design.md");
  const visualDesign = await read("references/visual-design.md");

  // 两个入口与权威验收文档共享同一段高优先级规则
  for (const [name, text] of [
    ["SKILL.md", skill],
    ["quality-check.md", qualityCheck],
    ["creation.md", creation],
  ] as const) {
    assert.match(text, /验收通过即收敛/, `${name} 缺少收敛规则`);
    assert.match(text, /普通视频默认只检查目标交付画幅/, `${name} 缺少目标画幅验收规则`);
  }
  assert.match(skill, /默认执行路径/);
  assert.match(skill, /按交付类型区分验收责任/);
  assert.match(skill, /浏览器失败停止规则/);
  assert.match(skill, /第一次失败即停止浏览器排障/);
  assert.match(skill, /不自行编写 CDP、Playwright 或其他验证脚本/);
  assert.match(skill, /已有有效结果优先复用/);
  assert.match(skill, /references\/quality-check\.md/);
  assert.match(qualityCheck, /coverageComplete: false/);
  assert.match(qualityCheck, /独立转场拼图实际已经覆盖 `4\/4`/);
  assert.match(qualityCheck, /canvas` 是顶层参数/);
  assert.match(qualityCheck, /修改预算：上限不是目标次数/);
  assert.match(qualityCheck, /导出：技术检查通过即结束/);

  // 专项文档不再要求普通视频实测 Viewer / MP4 播放，也不强制额外画幅
  assert.doesNotMatch(animation, /真实播放检查/);
  assert.doesNotMatch(animation, /导出后的 MP4 用同一套控制栏检查章节跳转/);
  assert.doesNotMatch(creation, /真实播放检查/);
  assert.doesNotMatch(creation, /做播放验收/);
  assert.doesNotMatch(qualityCheck, /在 `open_viewer` 的作品页验证/);
  assert.doesNotMatch(htmlProtocol, /除主画幅外至少自检一种比例/);
  assert.doesNotMatch(visualDesign, /横屏、竖屏、方形至少各检查一次构图/);
  assert.match(motionDesign, /不要求在导出后重复抽检或测试通用播放器/);
});

test("doctor：旁白就绪单独判断，缺 ffprobe / ffmpeg 时给出可执行建议", async () => {
  const root = packageRootOf();
  // 只放行 chrome：ffmpeg / ffprobe 缺失
  const exists = (path: string): boolean => path.includes("Chrome") || path.endsWith("/usr/bin/say");
  const partial = await doctorCommand({ packageRoot: root, env: {}, exists, nodeVersion: "22.22.3" });

  assert.equal(partial.voice.ok, false);
  assert.equal(partial.voice.blockers.length, 2);
  assert.match(partial.voice.blockers.join("\n"), /ffprobe/);
  assert.match(partial.voice.blockers.join("\n"), /ffmpeg/);
  assert.match(partial.voice.recommendation, /旁白依赖未就绪/);

  const full = await doctorCommand({ packageRoot: root, env: {}, exists: () => true, nodeVersion: "22.22.3" });
  assert.equal(full.voice.ok, true);
  assert.deepEqual(full.voice.blockers, []);
  assert.match(full.voice.recommendation, /Edge TTS 免密钥/);
});

test("inspect：preset 直接交给 previewSheet 展开（才能按页面情况降级），分组输出按实际返回分配", async () => {
  const dir = await tempDir("ff-cli-preset-");
  let received: SheetOptions | undefined;
  const result = await inspectCommand({
    projectDir: dir,
    preset: "refine",
    runSheet: async (options) => {
      received = options;
      return sheetResult({
        preset: "refine",
        include: { overview: true, firstLast: true, transitions: true, blankFrames: true, detailCrops: true },
        groups: [
          { name: "整体", targeted: false, sampling: "uniform", frames: 12, timesMs: [0], coverage: sheetResult().coverage, layoutIssues: [], image: Buffer.from("g1") },
          { name: "首尾", targeted: false, sampling: "uniform", frames: 2, timesMs: [0], coverage: sheetResult().coverage, layoutIssues: [], image: Buffer.from("g2") },
          { name: "转场", targeted: false, sampling: "transitions", frames: 8, timesMs: [0], coverage: sheetResult().coverage, layoutIssues: [], image: Buffer.from("g3") },
        ],
      });
    },
  });

  assert.equal(received?.preset, "refine", "preset 要原样传给 previewSheet，由它按页面情况展开");
  assert.equal(received?.groups, undefined, "CLI 不再自己展开 preset");
  assert.equal(result.preset, "refine");
  assert.equal(result.include?.detailCrops, true);
  assert.deepEqual(result.groups?.map((group) => group.name), ["整体", "首尾", "转场"]);
  assert.deepEqual(result.groups?.map((group) => group.output), ["preview.jpg", "preview-group-2.jpg", "preview-group-3.jpg"]);
});

test("inspect：preset 降级后分组变少时，输出路径按实际返回分配且不重复", async () => {
  const dir = await tempDir("ff-cli-preset-degrade-");
  const result = await inspectCommand({
    projectDir: dir,
    preset: "standard",
    runSheet: async () =>
      sheetResult({
        preset: "standard",
        presetNotes: ["页面没有声明 window.__ff.scenes，转场组已跳过（只做整体 + 首尾）"],
        groups: [
          { name: "整体", targeted: false, sampling: "uniform", frames: 9, timesMs: [0], coverage: sheetResult().coverage, layoutIssues: [], image: Buffer.from("g1") },
          { name: "首尾", targeted: false, sampling: "uniform", frames: 2, timesMs: [0], coverage: sheetResult().coverage, layoutIssues: [], image: Buffer.from("g2") },
        ],
      }),
  });

  assert.deepEqual(result.groups?.map((group) => group.name), ["整体", "首尾"]);
  assert.deepEqual(result.groups?.map((group) => group.output), ["preview.jpg", "preview-group-2.jpg"]);
  assert.deepEqual(result.presetNotes, ["页面没有声明 window.__ff.scenes，转场组已跳过（只做整体 + 首尾）"]);
});

test("inspect：局部截图写成项目内文件，JSON 里只留路径与字节数（不含图片二进制）", async () => {
  const dir = await tempDir("ff-cli-crops-");
  const cropBytes = Buffer.from("crop-bytes");
  const result = await inspectCommand({
    projectDir: dir,
    preset: "refine",
    runSheet: async () =>
      sheetResult({
        preset: "refine",
        issues: [{ type: "caption_orphan", severity: "P1", message: "孤字", timeMs: 1200, selector: "#ff-captions", cropIndex: 0 }],
        detailCrops: [
          { timeMs: 1200, selector: "#ff-captions", clip: { x: 0, y: 0, width: 40, height: 20 }, image: cropBytes },
        ],
      }),
  });

  const crop = result.detailCrops?.[0];
  assert.equal(crop?.output, "preview-crop-1.jpg");
  assert.equal(crop?.bytes, cropBytes.length);
  assert.equal(await readFile(join(dir, "preview-crop-1.jpg"), "utf8"), "crop-bytes");
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("type\":\"Buffer"), "JSON 里不能出现 Buffer 序列化对象");
  assert.ok(serialized.length < 20_000, `JSON 体积要小（实际 ${serialized.length} 字节）`);
  assert.equal(result.issues?.[0]?.cropIndex, 0, "问题要带局部截图序号");
});

test("inspect：局部截图落盘失败时撤掉对应 cropIndex，编号不会指错图；上一轮多余截图会被清掉", async () => {
  const dir = await tempDir("ff-cli-crop-align-");
  // 上一轮留下 3 张，这次只出 2 张：第 3 张要清掉
  for (const name of ["preview-crop-1.jpg", "preview-crop-3.jpg"]) {
    await writeFile(join(dir, name), "stale");
  }
  // 第 2 张写不进去（同名目录占位）
  await mkdir(join(dir, "preview-crop-2.jpg"), { recursive: true });

  const result = await inspectCommand({
    projectDir: dir,
    preset: "refine",
    runSheet: async () =>
      sheetResult({
        preset: "refine",
        issues: [
          { type: "caption_orphan", severity: "P1", message: "a", timeMs: 100, selector: "#a", cropIndex: 0 },
          { type: "caption_orphan", severity: "P1", message: "b", timeMs: 200, selector: "#b", cropIndex: 1 },
        ],
        detailCrops: [
          { timeMs: 100, selector: "#a", clip: { x: 0, y: 0, width: 40, height: 20 }, image: Buffer.from("crop-a") },
          { timeMs: 200, selector: "#b", clip: { x: 0, y: 0, width: 40, height: 20 }, image: Buffer.from("crop-b") },
        ],
      }),
  });

  assert.equal(result.detailCrops?.length, 1, "只有成功落盘的那张进结果");
  assert.equal(result.detailCrops?.[0]?.cropIndex, 0);
  assert.equal(result.issues?.[0]?.cropIndex, 0, "写成功的问题保留序号");
  assert.equal(result.issues?.[1]?.cropIndex, undefined, "写失败的问题不能再指向一张不存在的图");
  assert.equal(await readFile(join(dir, "preview-crop-1.jpg"), "utf8"), "crop-a");
  await assert.rejects(readFile(join(dir, "preview-crop-3.jpg"), "utf8"), "上一轮多余的局部截图要清掉");
});

test("inspect：preset 与 sampling / timesMs / groups 互斥，在截图前就报错", async () => {
  const dir = await tempDir("ff-cli-preset-conflict-");
  let called = false;
  const runSheet = async (): Promise<SheetResult> => {
    called = true;
    return sheetResult();
  };

  await assert.rejects(() => inspectCommand({ projectDir: dir, preset: "standard", frames: 4, runSheet }), /preset 与顶层/);
  await assert.rejects(() => inspectCommand({ projectDir: dir, preset: "standard", timesMs: [0], runSheet }), /preset 与顶层/);
  await assert.rejects(
    () => inspectCommand({ projectDir: dir, preset: "standard", groups: [{ name: "a" }], runSheet }),
    /preset 与 groups/,
  );
  assert.equal(called, false, "参数冲突时不应真的去截图");
});
