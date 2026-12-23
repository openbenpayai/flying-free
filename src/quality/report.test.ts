import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { SheetResult } from "../render/sheet.ts";
import { buildQualityReport, QUALITY_LAYERS, summarizeQualityReport } from "./report.ts";

const project = async (files: Record<string, string> = {}): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-quality-"));
  for (const [name, content] of Object.entries(files)) {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return dir;
};

const sheet = (over: Partial<SheetResult> = {}): SheetResult => ({
  entry: "page.html",
  width: 1920,
  height: 1080,
  frames: 6,
  timesMs: [0, 1000, 2000, 3000, 4000, 5000],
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

test("质量报告：兼容单页无问题时四层通过，但永远要求实际视觉复检", async () => {
  const dir = await project({ "page.html": "<!doctype html>" });
  const report = await buildQualityReport({ projectDir: dir, sheet: sheet() });

  assert.equal(report.overall, "pass");
  assert.equal(report.issueCount, 0);
  assert.equal(report.visualReviewRequired, true);
  assert.equal(report.visualReview.required, true);
  assert.deepEqual(
    QUALITY_LAYERS.map((layer) => report.layers[layer].status),
    ["pass", "pass", "pass", "pass"],
  );

  const audit = summarizeQualityReport(report);
  assert.deepEqual(audit, {
    overall: "pass",
    issueCount: 0,
    visualReviewRequired: true,
    layers: {
      engineering: { status: "pass", errors: 0, warnings: 0 },
      layout: { status: "pass", errors: 0, warnings: 0 },
      timeline: { status: "pass", errors: 0, warnings: 0 },
      render: { status: "pass", errors: 0, warnings: 0 },
    },
  });
});

test("质量报告：发现缺失场景 / 音频、非法素材清单与固定时长旁白溢出", async () => {
  const dir = await project({
    "composition.json": JSON.stringify({
      version: 1,
      durationMode: "fixed",
      fixedDurationMs: 1000,
      scenes: [
        {
          id: "intro",
          name: "开场",
          source: "scenes/intro.html",
          durationMs: 1000,
          narration: ["n1"],
          assets: [],
          tailMs: 300,
        },
      ],
      sounds: [],
    }),
    "assets/narration.json": JSON.stringify({
      version: 1,
      gapMs: 120,
      segments: [
        {
          id: "n1",
          file: "assets/voice-n1.mp3",
          durationMs: 900,
          text: "这段旁白需要比固定布局更长的时间",
        },
      ],
    }),
    "assets/manifest.json": "{",
  });
  const report = await buildQualityReport({
    projectDir: dir,
    sheet: sheet({
      durationMs: 1000,
      timesMs: [0, 1000],
      frames: 2,
      audioTracks: [
        {
          kind: "voice",
          id: "n1",
          sceneId: "intro",
          path: "assets/voice-n1.mp3",
          exists: false,
          startMs: 0,
          durationMs: 900,
        },
      ],
      missingAudio: ["assets/voice-n1.mp3"],
    }),
  });

  assert.equal(report.overall, "fail");
  assert.equal(report.layers.engineering.status, "fail");
  assert.equal(report.layers.timeline.status, "fail");
  assert.equal(report.layers.render.status, "fail");
  const engineeringCodes = report.issues
    .filter((issue) => issue.layer === "engineering")
    .map((issue) => issue.code);
  assert.ok(engineeringCodes.includes("missing_scene_source"));
  assert.ok(engineeringCodes.includes("invalid_asset_manifest"));
  assert.ok(engineeringCodes.includes("source_audio_missing"));
  assert.ok(report.issues.some((issue) => issue.code === "narration_overflow"));
  assert.ok(report.issues.some((issue) => issue.code === "page_audio_missing"));
});

test("质量报告：检查字幕越界、重叠、过短与阅读时间", async () => {
  const dir = await project({ "page.html": "<!doctype html>" });
  const report = await buildQualityReport({
    projectDir: dir,
    sheet: sheet({
      captions: [
        { id: "c1", text: "这是一句需要更长时间才能读完的字幕", startMs: 0, endMs: 320 },
        { id: "c2", text: "第二条字幕", startMs: 300, endMs: 5000 },
        { id: "c3", text: "太短", startMs: 5100, endMs: 5200 },
      ],
    }),
  });

  const codes = report.issues.filter((issue) => issue.layer === "timeline").map((issue) => issue.code);
  assert.ok(codes.includes("caption_reading_time"));
  assert.ok(codes.includes("caption_overlap"));
  assert.ok(codes.includes("caption_out_of_bounds"));
  assert.ok(codes.includes("caption_too_short"));
  assert.equal(report.layers.timeline.status, "fail");
  assert.equal(report.layers.timeline.warnings, 1);
});

test("质量报告：汇总布局裁切、运行时错误、外网请求、默认时长与缺失音频", async () => {
  const dir = await project({ "page.html": "<!doctype html>" });
  const layout = {
    code: "clipped_text" as const,
    timeMs: 0,
    selector: "main h1",
    text: "被裁切的标题",
  };
  const report = await buildQualityReport({
    projectDir: dir,
    sheet: sheet({
      durationSource: "default",
      layoutIssues: [layout, { ...layout, timeMs: 1000 }],
      layoutAuditError: "evaluate failed",
      pageErrors: ["ReferenceError: broken", "ReferenceError: broken"],
      blockedRequests: ["https://cdn.example.com/a.css", "https://cdn.example.com/a.css"],
      missingAudio: ["assets/missing.mp3", "assets/missing.mp3"],
    }),
  });

  assert.equal(report.layers.layout.errors, 1);
  assert.equal(report.layers.layout.warnings, 1);
  assert.equal(report.issues.filter((issue) => issue.code === "page_error").length, 1);
  assert.equal(report.issues.filter((issue) => issue.code === "blocked_request").length, 1);
  assert.equal(report.issues.filter((issue) => issue.code === "page_audio_missing").length, 1);
  assert.ok(report.issues.some((issue) => issue.code === "default_duration"));
  assert.ok(report.issues.some((issue) => issue.code === "clipped_text"));
  assert.ok(report.issues.some((issue) => issue.code === "layout_audit_failed"));
  assert.equal(report.layers.render.status, "fail");
});
