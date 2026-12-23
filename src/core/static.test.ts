import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { inspectCommand, renderCommand, type InspectResult } from "./commands.ts";
import { readStaticPageInfo } from "./page-static.ts";
import { buildCommand, checkCommand, lintCommand, timelineCommand } from "./static.ts";
import { summarizeQualityIssues } from "./summary.ts";
import type { SheetOptions, SheetResult } from "../render/sheet.ts";
import type { QualityIssue } from "../quality/report.ts";

const tmp = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const writeFiles = async (root: string, files: Record<string, string>): Promise<void> => {
  for (const [relative, content] of Object.entries(files)) {
    const file = join(root, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
};

const treeOf = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), relative);
      else out.push(relative);
    }
  };
  await walk(root, "");
  return out.sort();
};

const qualityIssue = (over: Partial<QualityIssue> = {}): QualityIssue => ({
  layer: "timeline",
  check: "caption-timing",
  code: "caption_too_short",
  severity: "error",
  message: "字幕 c1 只显示 120ms，低于可读下限 300ms",
  captionId: "c1",
  ...over,
});

const fakeSheet = async (over: Partial<SheetResult> = {}): Promise<SheetResult> => ({
  entry: "page.html",
  width: 1280,
  height: 720,
  frames: 3,
  timesMs: [0, 2500, 5000],
  durationMs: 5000,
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
  image: Buffer.from("sheet"),
  ...over,
});

const fakeInspectResult = async (projectDir: string, options: Partial<Parameters<typeof inspectCommand>[0]> = {}): Promise<InspectResult> =>
  await inspectCommand({ projectDir, frames: 3, runSheet: () => fakeSheet(), ...options });

test("readStaticPageInfo：只读取 meta 顶层 durationMs，不会把音频时长当成作品时长", () => {
  const audioFirst = readStaticPageInfo(
    `<!doctype html><html><body><script>window.__ff = { meta: { audio: { voice: [{ id: "v1", path: "assets/voice.mp3", durationMs: 1200 }] }, durationMs: 4200 } };</script></body></html>`,
  );
  assert.equal(audioFirst.durationMs, 4200);
  assert.deepEqual(audioFirst.audioPaths, ["assets/voice.mp3"]);

  const audioOnly = readStaticPageInfo(
    `<!doctype html><html><body><script>window.__ff = { meta: { audio: { voice: [{ id: "v1", path: "assets/voice.mp3", durationMs: 1200 }] } } };</script></body></html>`,
  );
  assert.equal(audioOnly.durationMs, undefined, "音频时长不能冒充作品时长");
  assert.deepEqual(audioOnly.audioPaths, ["assets/voice.mp3"]);

  const attrOnly = readStaticPageInfo(
    `<!doctype html><html data-duration-ms="5000"><body><script>window.__ff = { meta: { audio: { voice: [{ path: "assets/voice.mp3", durationMs: 900 }] } } };</script></body></html>`,
  );
  assert.equal(attrOnly.durationMs, 5000, "meta 里只有音频时长时回退到 data-duration-ms");
});

test("lint：单页静态检查发现音频引用与字幕越界，不修改任何工程文件", async () => {
  const dir = await tmp("ff-lint-page-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "demo", title: "示例", createdAt: 1, updatedAt: 1, canvas: "16:9" }),
    "page.html": `<!doctype html><html data-duration-ms="5000"><body>
      <script>window.__ff = { meta: { durationMs: 5000, audio: { voice: [{ id: "v1", path: "assets/missing.mp3", startMs: 0 }] } } };</script>
    </body></html>`,
    "captions/captions.json": JSON.stringify({
      version: 1,
      cues: [{ id: "c1", text: "越界的字幕", startMs: 4900, endMs: 5200 }],
    }),
  });
  const before = await treeOf(dir);
  const result = await lintCommand({ projectDir: dir });
  const after = await treeOf(dir);
  assert.deepEqual(after, before, "lint 不能写入任何工程文件");

  assert.equal(result.command, "lint");
  assert.equal(result.status, "fail");
  assert.equal(result.ok, false);
  assert.equal(result.mode, "page");
  assert.ok(result.errorCount >= 2);
  const codes = result.issues.map((issue) => issue.code);
  assert.ok(codes.includes("page_audio_missing"));
  assert.ok(codes.includes("caption_out_of_bounds"));
  // 摘要模式不返回完整 QualityIssue 的 details 字段
  assert.ok(result.issues.every((issue) => !("details" in issue)));
});

test("lint：时间范围非法的字幕不会被读取阶段静默丢弃，必须报错", async () => {
  const dir = await tmp("ff-lint-invalid-caption-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "caps", title: "字幕", createdAt: 1, updatedAt: 1 }),
    "page.html": '<!doctype html><html data-duration-ms="5000"><body><h1>ok</h1></body></html>',
    "captions/captions.json": JSON.stringify({
      version: 1,
      cues: [
        { id: "bad-order", text: "结束早于开始", startMs: 3000, endMs: 1000 },
        { id: "negative", text: "负起点", startMs: -200, endMs: 800 },
      ],
    }),
  });
  const result = await lintCommand({ projectDir: dir });
  assert.equal(result.ok, false);
  assert.equal(result.status, "fail");
  const invalidIds = result.issues
    .filter((issue) => issue.code === "caption_out_of_bounds")
    .map((issue) => ("captionId" in issue ? issue.captionId : undefined));
  assert.deepEqual(invalidIds.sort(), ["bad-order", "negative"]);
});

test("lint：合法单页静态检查通过，无 Chrome / 无写入需求", async () => {
  const dir = await tmp("ff-lint-ok-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "ok", title: "通过", createdAt: 1, updatedAt: 1 }),
    "page.html": `<!doctype html><html data-duration-ms="5000"><body>
      <script>window.__ff = { meta: { durationMs: 5000, audio: { voice: [{ id: "v1", path: "assets/voice.mp3", startMs: 0 }] } } };</script>
    </body></html>`,
    "assets/voice.mp3": "fake-audio",
  });
  const result = await lintCommand({ projectDir: dir });
  assert.equal(result.status, "pass");
  assert.equal(result.ok, true);
  assert.equal(result.issueCount, 0);
  assert.deepEqual(result.issues, []);
});

test("lint：页面音频路径越出项目目录时报错，不读取项目外文件", async () => {
  const dir = await tmp("ff-lint-traversal-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "traversal", title: "越界", createdAt: 1, updatedAt: 1 }),
    "page.html": `<!doctype html><html data-duration-ms="5000"><body>
      <script>window.__ff = { meta: { durationMs: 5000, audio: { voice: [{ id: "v1", path: "../outside.mp3", startMs: 0 }] } } };</script>
    </body></html>`,
  });
  const result = await lintCommand({ projectDir: dir });
  assert.equal(result.ok, false);
  const issue = result.issues.find((item) => item.code === "page_audio_path_invalid");
  assert.ok(issue, "越出项目目录的音频路径应报明确错误");
  assert.match(issue.message, /越出项目目录/);
});

test("lint：多场景工程检查场景源码、素材清单、音频文件与时间轴冲突", async () => {
  const dir = await tmp("ff-lint-composition-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "combo", title: "多幕", createdAt: 1, updatedAt: 1 }),
    "composition.json": JSON.stringify({
      version: 1,
      title: "多幕",
      durationMode: "fixed",
      fixedDurationMs: 1000,
      scenes: [
        {
          id: "intro",
          name: "开场",
          source: "scenes/intro.html",
          durationMs: 1000,
          narration: ["n1", "missing-voice"],
          assets: [],
          tailMs: 300,
        },
      ],
      music: { path: "assets/bgm.mp3", gainDb: -18, duckDb: -9, fadeInMs: 0, fadeOutMs: 0 },
      sounds: [{ id: "boom", path: "assets/boom.wav", atMs: 900, gainDb: -6, fadeInMs: 0, fadeOutMs: 0, durationMs: 500 }],
    }),
    "assets/narration.json": JSON.stringify({
      version: 1,
      gapMs: 120,
      segments: [{ id: "n1", file: "assets/voice-n1.mp3", durationMs: 900, text: "这是一句会溢出固定时长的旁白" }],
    }),
    "assets/voice-n1.mp3": "fake-audio-content",
    "assets/manifest.json": JSON.stringify({
      version: 1,
      assets: [{ id: "n1", path: "assets/voice-n1.mp3", kind: "audio", sha256: "deadbeef", bytes: 1 }],
    }),
    "captions/captions.json": JSON.stringify({
      version: 1,
      cues: [
        { id: "c1", text: "第一条字幕内容很长需要更久的阅读时间", startMs: 0, endMs: 320 },
        { id: "c2", text: "重叠字幕", startMs: 300, endMs: 1300 },
      ],
    }),
  });
  const before = await treeOf(dir);
  const result = await lintCommand({ projectDir: dir, detail: "full" });
  assert.deepEqual(await treeOf(dir), before, "lint 不写工程文件");
  assert.equal(result.mode, "composition");
  assert.equal(result.status, "fail");
  const codes = result.issues.map((issue) => issue.code);
  assert.ok(codes.includes("missing_scene_source"), "缺场景源码");
  assert.ok(codes.includes("source_audio_missing"), "缺旁白 / 配乐 / 音效文件");
  assert.ok(codes.includes("narration_overflow"), "固定时长旁白溢出冲突");
  assert.ok(codes.includes("missing_narration"), "引用不存在的旁白");
  assert.ok(codes.includes("sound_out_of_bounds"), "音效越界");
  assert.ok(codes.includes("caption_overlap"), "字幕重叠");
  assert.ok(codes.includes("asset_hash_mismatch"), "素材哈希不一致");
  assert.ok(result.timeline !== undefined, "full 模式附带完整 timeline");
});

test("timeline：只读输出场景起止 / 旁白 / 字幕与冲突；无 composition 时明确提示", async () => {
  const emptyDir = await tmp("ff-timeline-empty-");
  const empty = await timelineCommand({ projectDir: emptyDir });
  assert.equal(empty.hasComposition, false);
  assert.equal(empty.ok, true);
  assert.match(empty.message ?? "", /composition\.json/);
  assert.equal(empty.sceneCount, 0);

  const dir = await tmp("ff-timeline-");
  await writeFiles(dir, {
    "composition.json": JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [
        { id: "a", name: "第一幕", source: "scenes/a.html", durationMs: 2000, narration: ["n1"], assets: [], tailMs: 300 },
        { id: "b", name: "第二幕", source: "scenes/b.html", durationMs: 3000, narration: [], assets: [], tailMs: 300 },
      ],
      sounds: [],
    }),
    "assets/narration.json": JSON.stringify({
      version: 1,
      gapMs: 120,
      segments: [{ id: "n1", file: "assets/voice-n1.mp3", durationMs: 1200, text: "旁白" }],
    }),
    "captions/captions.json": JSON.stringify({
      version: 1,
      cues: [{ id: "c1", text: "第一幕字幕", startMs: 0, endMs: 2400, sceneId: "a" }],
    }),
  });
  const result = await timelineCommand({ projectDir: dir });
  assert.equal(result.hasComposition, true);
  assert.equal(result.ok, true);
  assert.equal(result.status, "pass");
  assert.equal(result.sceneCount, 2);
  assert.equal(result.durationMs, 5000);
  assert.deepEqual(
    result.scenes.map((scene) => [scene.id, scene.startMs, scene.endMs]),
    [
      ["a", 0, 2000],
      ["b", 2000, 5000],
    ],
  );
  assert.equal(result.counts.voice, 1);
  assert.equal(result.voice[0]?.startMs, 0);
  assert.equal(result.voice[0]?.endMs, 1200);
  assert.equal(result.captions[0]?.text, "第一幕字幕");
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.timeline, undefined, "默认摘要不返回完整 timeline");

  const full = await timelineCommand({ projectDir: dir, detail: "full" });
  assert.ok(full.timeline !== undefined);
  assert.equal(full.timeline?.scenes.length, 2);

  // 存在时间轴冲突时 success 与 ok 必须一致为 false，避免 Agent 只看 success 误判为通过
  await writeFiles(dir, {
    "captions/captions.json": JSON.stringify({
      version: 1,
      cues: [{ id: "c-bad", text: "越界字幕", startMs: 0, endMs: 9999 }],
    }),
  });
  const conflicted = await timelineCommand({ projectDir: dir });
  assert.equal(conflicted.ok, false);
  assert.equal(conflicted.success, false);
  assert.equal(conflicted.status, "fail");
  assert.ok(conflicted.conflicts.some((conflict) => conflict.code === "invalid_caption"));
});

test("build：dry-run 不写入任何工程数据，正式组装生成 page.html，冲突时不覆盖原页面", async () => {
  const dir = await tmp("ff-build-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "combo", title: "多幕", createdAt: 1, updatedAt: 1 }),
    "composition.json": JSON.stringify({
      version: 1,
      title: "多幕",
      durationMode: "extend",
      scenes: [
        { id: "a", name: "第一幕", source: "scenes/a.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 },
      ],
      sounds: [],
    }),
    "scenes/a.html": "<div>scene a</div>",
  });
  const before = await treeOf(dir);
  const dry = await buildCommand({ projectDir: dir, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.page, null);
  assert.equal(dry.sceneCount, 1);
  assert.equal(dry.durationMs, 2000);
  assert.deepEqual(await treeOf(dir), before, "dry-run 不能写入任何工程数据");

  const built = await buildCommand({ projectDir: dir });
  assert.equal(built.ok, true);
  assert.equal(built.page, "page.html");
  const html = await readFile(join(dir, "page.html"), "utf8");
  assert.match(html, /id="ff-scene-a"/);

  // 引入冲突：旁白不存在，不能覆盖现有页面
  await writeFile(
    join(dir, "composition.json"),
    JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [
        { id: "a", name: "第一幕", source: "scenes/a.html", durationMs: 2000, narration: ["nope"], assets: [], tailMs: 300 },
      ],
      sounds: [],
    }),
  );
  const failed = await buildCommand({ projectDir: dir });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, "fail");
  assert.ok(failed.conflicts.some((conflict) => conflict.code === "missing_narration"));
  assert.equal(await readFile(join(dir, "page.html"), "utf8"), html, "冲突时不能覆盖原页面");
});

test("check：默认 standard 一次调用完成静态 + 运行时检查，返回摘要与截图路径，full 带完整质量报告", async () => {
  const dir = await tmp("ff-check-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "demo", title: "示例", createdAt: 1, updatedAt: 1 }),
    "page.html": '<!doctype html><html data-duration-ms="5000"><body><h1>demo</h1></body></html>',
  });
  let capturedPreset: string | undefined;
  let calls = 0;
  const runInspect: typeof inspectCommand = async (options) => {
    calls += 1;
    capturedPreset = options.preset;
    return await inspectCommand({
      ...options,
      runSheet: () => fakeSheet(),
    });
  };
  const summary = await checkCommand({ projectDir: dir, runInspect });
  assert.equal(calls, 1, "不重复启动 Chrome");
  assert.ok(!(await treeOf(dir)).some((file) => file.includes(".ff/quality.json")), "CLI check 不写入正式质量记录");
  assert.equal(capturedPreset, "standard", "默认使用 standard 档");
  assert.equal(summary.command, "check");
  assert.equal(summary.status, "pass");
  assert.equal(summary.ok, true);
  assert.equal(summary.issueCount, 0);
  assert.equal(summary.coverageComplete, true);
  assert.equal(summary.visualReviewRequired, true);
  assert.equal(summary.screenshots.length, 1);
  assert.equal(summary.screenshots[0]?.output, "preview.jpg");
  assert.ok((await treeOf(dir)).includes("preview.jpg"), "截图由 inspect 正常写出，但不写正式记录");
  assert.equal(summary.quality, undefined, "摘要不附带完整 quality");

  const full = await checkCommand({ projectDir: dir, runInspect, detail: "full", preset: "quick" });
  assert.equal(full.status, "pass");
  assert.ok(full.quality !== undefined, "full 附带完整 quality 报告");
  assert.ok(full.audit !== undefined);
  assert.equal(calls, 2, "每个 check 只调用一次 inspect，不隐式重新组装");
  assert.equal(capturedPreset, "quick");

  await assert.rejects(() => checkCommand({ projectDir: dir, preset: "nope" }), /--preset/);
});

test("check：--entry 草稿只静态检查草稿入口，不因 page.html 缺失或失效误判", async () => {
  const dir = await tmp("ff-check-entry-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "draft-check", title: "草稿", createdAt: 1, updatedAt: 1 }),
    "drafts/A.html": '<!doctype html><html data-duration-ms="4000"><body><h1>draft A</h1></body></html>',
    "page.html": `<!doctype html><html data-duration-ms="5000"><body>
      <script>window.__ff = { meta: { durationMs: 5000, audio: { voice: [{ id: "v1", path: "assets/missing.mp3", startMs: 0 }] } } };</script>
    </body></html>`,
  });
  const result = await checkCommand({
    projectDir: dir,
    entry: "drafts/A.html",
    runInspect: async (options) =>
      await inspectCommand({
        ...options,
        runSheet: () => fakeSheet({ entry: options.entry ?? "page.html", durationMs: 4000 }),
      }),
  });
  assert.equal(result.entry, "drafts/A.html");
  assert.equal(result.status, "pass");
  assert.equal(result.ok, true);
  assert.equal(result.issueCount, 0, "不能把 page.html 的音频缺失算到草稿检查上");

  const lint = await lintCommand({ projectDir: dir, entry: "drafts/A.html" });
  assert.equal(lint.ok, true);
  assert.equal(lint.page, "drafts/A.html");
  assert.equal(lint.mode, "page");
});

test("check：多场景工程里检查草稿入口时，不拿草稿去对齐 composition 的音频轨道", async () => {
  const dir = await tmp("ff-check-entry-composition-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "entry-combo", title: "组合", createdAt: 1, updatedAt: 1 }),
    "composition.json": JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [{ id: "a", name: "A", source: "scenes/a.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 }],
      music: { path: "assets/bgm.mp3", gainDb: -18, duckDb: -9, fadeInMs: 0, fadeOutMs: 0 },
      sounds: [],
    }),
    "scenes/a.html": "<div>A</div>",
    "assets/bgm.mp3": "fake-bgm",
    "drafts/A.html": '<!doctype html><html data-duration-ms="2000"><body><h1>draft</h1></body></html>',
  });
  const result = await checkCommand({
    projectDir: dir,
    entry: "drafts/A.html",
    runInspect: async (options) =>
      await inspectCommand({
        ...options,
        runSheet: () => fakeSheet({ entry: options.entry ?? "page.html", durationMs: 2000 }),
      }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "pass");
  assert.ok(
    !result.issues.some((issue) => issue.type === "audio_timeline_mismatch"),
    "草稿入口不应触发 page.html 与 composition 的音频对齐检查",
  );
});

test("check / inspect：复用 lint 已完成的工程静态审计，不重复采集工程问题", async () => {
  const dir = await tmp("ff-check-reuse-engineering-");
  await writeFiles(dir, {
    ".project.json": JSON.stringify({ id: "reuse", title: "复用", createdAt: 1, updatedAt: 1 }),
    "page.html": '<!doctype html><html data-duration-ms="5000"><body>ok</body></html>',
  });
  let captured: Parameters<typeof inspectCommand>[0] | undefined;
  const result = await checkCommand({
    projectDir: dir,
    runInspect: async (options) => {
      captured = options;
      return await inspectCommand({ ...options, runSheet: () => fakeSheet() });
    },
  });
  assert.ok(captured?.precomputedEngineering !== undefined, "check 应把 lint 产出的工程审计传给 inspect");
  assert.equal(result.ok, true);

  const injected = await inspectCommand({
    projectDir: dir,
    runSheet: () => fakeSheet(),
    precomputedEngineering: {
      compositionExists: false,
      issues: [
        {
          layer: "engineering",
          check: "asset-integrity",
          code: "injected_audit",
          severity: "warning",
          message: "来自预计算审计",
        },
      ],
    },
  });
  assert.ok(
    injected.quality.issues.some((issue) => issue.code === "injected_audit"),
    "inspect 应直接使用传入的工程审计结果",
  );
});

test("check：合并静态 lint 问题且不重复（项目配置损坏时 check 也能报出）", async () => {
  const dir = await tmp("ff-check-static-merge-");
  await writeFiles(dir, {
    ".project.json": "{ not json",
    "page.html": '<!doctype html><html data-duration-ms="5000"><body>ok</body></html>',
  });
  const result = await checkCommand({
    projectDir: dir,
    runInspect: async (options) =>
      await inspectCommand({
        ...options,
        runSheet: () => fakeSheet(),
      }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "fail");
  assert.ok(result.issues.some((issue) => issue.type === "invalid_project_meta"));
  const keys = result.issues.map((issue) => `${issue.type}|${issue.message}`);
  assert.equal(new Set(keys).size, keys.length, "merge 后不应有重复问题");

  // 同一份缺失场景问题在 lint 与 inspect 都会发现，合并后只能出现一次
  const combo = await tmp("ff-check-dedupe-");
  await writeFiles(combo, {
    ".project.json": JSON.stringify({ id: "combo", title: "combo", createdAt: 1, updatedAt: 1 }),
    "composition.json": JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [{ id: "a", name: "A", source: "scenes/missing.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 }],
      sounds: [],
    }),
  });
  const deduped = await checkCommand({
    projectDir: combo,
    runInspect: async (options) =>
      await inspectCommand({
        ...options,
        runSheet: () => fakeSheet({ durationMs: 5000 }),
      }),
  });
  assert.equal(
    deduped.issues.filter((issue) => issue.type === "missing_scene_source").length,
    1,
    "重复的静态问题应合并为一条",
  );
});

test("summarizeQualityIssues：合并重复问题并保留数量与定位信息", () => {
  const issues: QualityIssue[] = [
    qualityIssue(),
    qualityIssue(),
    qualityIssue({ selector: ".caption", frameMs: 1200 }),
  ];
  const summary = summarizeQualityIssues(issues);
  assert.equal(summary.length, 2);
  assert.equal(summary[0]?.count, 2);
  assert.equal(summary[0]?.captionId, "c1");
  assert.equal(summary[1]?.selector, ".caption");
  assert.equal(summary[1]?.timeMs, 1200);
});

test("只读命令与返回摘要不依赖 Chrome 相关导出命令（导入检查）", () => {
  assert.equal(typeof renderCommand, "function");
  assert.equal(typeof inspectCommand, "function");
});
