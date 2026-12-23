/**
 * 成片命名（`artifacts.ts`）：标题清洗、默认文件名（brief.title → 项目标题 → 成片.mp4）、
 * 根目录已有 mp4 的识别（忽略隐藏 / 临时文件）。
 */
import assert from "node:assert/strict";
import { mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultVideoFile, findVideoFile, isPreviewArtifact, videoFileName, videoTitleOf } from "./artifacts.ts";

const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), "ff-artifacts-"));

test("videoTitleOf：清洗路径分隔符与非法字符、去掉 .mp4 后缀、空标题退回「成片」、超长截断", () => {
  assert.equal(videoTitleOf("年度报告"), "年度报告");
  assert.equal(videoTitleOf(" 年度报告 · 三个数字 "), "年度报告 · 三个数字");
  assert.equal(videoTitleOf("../a/b:c*?"), "a b c");
  assert.equal(videoTitleOf("年度报告.mp4"), "年度报告");
  assert.equal(videoTitleOf(" ... "), "成片");
  assert.equal(videoTitleOf(undefined), "成片");
  assert.equal(videoTitleOf("x".repeat(60)), "x".repeat(40));
  assert.equal(videoFileName("年度报告"), "年度报告.mp4");
  assert.equal(videoFileName("年度报告", "16x9-1080p"), "年度报告-16x9-1080p.mp4");
  assert.equal(videoFileName("年度报告", "../bad"), "年度报告-bad.mp4");
});

test("defaultVideoFile：brief.json 的 title 优先，其次 .project.json，坏 JSON 退回项目标题", async () => {
  const dir = await tempDir();
  assert.equal(await defaultVideoFile(dir), "成片.mp4");

  await writeFile(join(dir, ".project.json"), JSON.stringify({ title: "项目标题" }));
  assert.equal(await defaultVideoFile(dir), "项目标题.mp4");

  await writeFile(join(dir, "brief.json"), JSON.stringify({ title: "年度报告" }));
  assert.equal(await defaultVideoFile(dir), "年度报告.mp4");

  await writeFile(join(dir, "brief.json"), "{ 坏 JSON");
  assert.equal(await defaultVideoFile(dir), "项目标题.mp4");
  assert.equal(await defaultVideoFile(dir, "16x9-1080p"), "项目标题-16x9-1080p.mp4");
});

test("findVideoFile：根目录 mp4 里取最新的；隐藏 / 临时文件不算", async () => {
  const dir = await tempDir();
  assert.equal(await findVideoFile(dir), null);

  await writeFile(join(dir, ".export-temp.mp4"), "tmp");
  assert.equal(await findVideoFile(dir), null, "隐藏 / 临时文件不算成片");

  await writeFile(join(dir, "成片.mp4"), "old");
  assert.equal(await findVideoFile(dir), "成片.mp4");

  await writeFile(join(dir, "年度报告.mp4"), "new");
  const later = new Date(Date.now() + 60_000);
  await utimes(join(dir, "年度报告.mp4"), later, later);
  assert.equal(await findVideoFile(dir), "年度报告.mp4");
});

test("isPreviewArtifact：自检产物（拼图 / 定点 / 局部截图 / 封面）不算作品内容", () => {
  for (const name of [
    "preview.jpg",
    "preview-detail.jpg",
    "preview-crop-1.jpg",
    "preview-crop-12.jpg",
    "preview-group-2.jpg",
    "preview-detail-same-3.jpg",
    "cover.jpg",
  ]) {
    assert.equal(isPreviewArtifact(name), true, `${name} 应视为自检产物`);
  }
  for (const name of ["page.html", "brief.json", "assets/voice.mp3", "preview-crop-x.jpg", "preview.jpg.bak"]) {
    assert.equal(isPreviewArtifact(name), false, `${name} 不应被视为自检产物`);
  }
});
