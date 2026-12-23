/**
 * Viewer 尺寸判定：作品实际规格优先于项目声明画幅。
 * - 成片：MP4 真实宽高 → 导出记录 → 声明画幅 → 16:9；
 * - 页面：`window.__ff.meta` 声明 → 与页面内容匹配的自检记录 → 声明画幅 → 16:9；
 * - 侧栏卡片：完全没有作品 / 草稿 / 文件的空项目不出现。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordExport } from "../mcp/state.ts";
import { buildViewerCard, buildViewerState } from "./state.ts";

const box = (type: string, body: Buffer): Buffer => {
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, "latin1");
  body.copy(out, 8);
  return out;
};

const tkhd = (width: number, height: number): Buffer => {
  const payload = Buffer.alloc(84);
  payload.writeInt32BE(0x00010000, 40);
  payload.writeInt32BE(0x00010000, 52);
  payload.writeUInt32BE(width * 65536, 76);
  payload.writeUInt32BE(height * 65536, 80);
  return box("tkhd", payload);
};

const mp4Bytes = (width: number, height: number): Buffer =>
  Buffer.concat([
    box("ftyp", Buffer.from("isom0000isom", "latin1")),
    box("moov", box("trak", tkhd(width, height))),
  ]);

const projectOf = async (meta: Record<string, unknown>): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-state-"));
  await writeFile(join(dir, ".project.json"), JSON.stringify({ id: "demo", title: "演示", ...meta }));
  return dir;
};

test("竖屏成片按真实 1080×1920 展示，不再套用声明的 16:9", async () => {
  const dir = await projectOf({ canvas: "16:9" });
  await writeFile(join(dir, "solar.mp4"), mp4Bytes(1080, 1920));
  const state = await buildViewerState(dir, "demo");
  assert.ok(state);
  assert.equal(state.declaredCanvas, "16:9");
  assert.equal(state.canvas, "9:16");
  assert.equal(state.width, 1080);
  assert.equal(state.height, 1920);
  assert.deepEqual(state.videoSize, { width: 1080, height: 1920 });
  assert.equal(state.pageSize, null);
});

test("成片读不到真实宽高时回退导出记录，再回退项目声明画幅", async () => {
  const dir = await projectOf({ canvas: "16:9" });
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>demo</h1>");
  // 无法解析的视频文件（没有 moov / tkhd）
  await writeFile(join(dir, "demo.mp4"), Buffer.from("not a real mp4"));
  await recordExport(dir, { mp4: "demo.mp4", durationMs: 20000, width: 1080, height: 1350 });
  const fromRecord = await buildViewerState(dir, "demo");
  assert.equal(fromRecord?.canvas, "4:5");
  assert.equal(fromRecord?.width, 1080);
  assert.equal(fromRecord?.height, 1350);
  assert.deepEqual(fromRecord?.videoSize, { width: 1080, height: 1350 });

  // 导出记录与当前成片不匹配（成片改名且仍解析不出真实宽高）：回退项目声明画幅 16:9
  await rename(join(dir, "demo.mp4"), join(dir, "renamed.mp4"));
  const state = await buildViewerState(dir, "demo");
  assert.equal(state?.video, "renamed.mp4");
  assert.deepEqual(state?.videoSize, { width: 1920, height: 1080 });
  assert.equal(state?.canvas, "16:9");
});

test("页面声明尺寸优先于自检记录与项目画幅；自检记录过期后回退", async () => {
  const dir = await projectOf({ canvas: "4:5" });
  const html = `<!doctype html><script>window.__ff = { meta: { width: 1080, height: 1920 } };</script>`;
  await writeFile(join(dir, "page.html"), html);
  const declared = await buildViewerState(dir, "demo");
  assert.equal(declared?.canvas, "9:16");
  assert.equal(declared?.width, 1080);
  assert.equal(declared?.height, 1920);
  assert.deepEqual(declared?.pageSize, { width: 1080, height: 1920 });

  // 页面没有声明尺寸：用与内容匹配的自检记录
  const plain = "<!doctype html><h1>plain</h1>";
  await writeFile(join(dir, "page.html"), plain);
  await mkdir(join(dir, ".ff"), { recursive: true });
  await writeFile(
    join(dir, ".ff", "quality.json"),
    JSON.stringify({
      version: 1,
      checks: {
        "page.html": {
          entry: "page.html",
          hash: createHash("sha1").update(plain).digest("hex"),
          checkedAt: Date.now(),
          errors: 0,
          blockedRequests: 0,
          warnings: 0,
          width: 1920,
          height: 1080,
          durationMs: 20000,
          frames: 600,
        },
      },
    }),
  );
  const checked = await buildViewerState(dir, "demo");
  assert.deepEqual(checked?.pageSize, { width: 1920, height: 1080 });
  assert.equal(checked?.canvas, "16:9");

  // 页面内容再改：旧自检记录失效，回退到项目声明的 4:5
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>changed</h1>");
  const stale = await buildViewerState(dir, "demo");
  assert.deepEqual(stale?.pageSize, { width: 1080, height: 1350 });
  assert.equal(stale?.canvas, "4:5");
});

test("空项目不出现在侧栏卡片里（有页面 / 成片 / 草稿 / 文件才显示）", async () => {
  const empty = await projectOf({});
  assert.equal(await buildViewerCard(empty, "demo"), null);

  const withPage = await projectOf({});
  await writeFile(join(withPage, "page.html"), "<!doctype html><h1>x</h1>");
  assert.ok(await buildViewerCard(withPage, "demo"));
});

test("多规格成片独立列出：各规格标签 / 尺寸 / 过期状态互不影响，旧成片也纳入列表", async () => {
  const dir = await projectOf({ canvas: "16:9", title: "多规格演示" });
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>V1</h1>");
  await writeFile(join(dir, "多规格演示-16x9-1080p.mp4"), mp4Bytes(1920, 1080));
  await writeFile(join(dir, "多规格演示-9x16-4k.mp4"), mp4Bytes(2160, 3840));
  await recordExport(dir, { mp4: "多规格演示-16x9-1080p.mp4", durationMs: 12000, width: 1920, height: 1080, spec: "16x9-1080p" });
  await recordExport(dir, { mp4: "多规格演示-9x16-4k.mp4", durationMs: 12000, width: 2160, height: 3840, spec: "9x16-4k" });

  const state = await buildViewerState(dir, "demo");
  assert.ok(state);
  assert.deepEqual(
    state.exports.map((item) => ({ specKey: item.specKey, ratio: item.ratio, resolution: item.resolution, width: item.width, height: item.height, stale: item.stale })),
    [
      { specKey: "16x9-1080p", ratio: "16:9", resolution: "1080p", width: 1920, height: 1080, stale: false },
      { specKey: "9x16-4k", ratio: "9:16", resolution: "4k", width: 2160, height: 3840, stale: false },
    ],
  );
  assert.equal(state.exports[0]?.label, "16:9 横屏 · 1080P");
  assert.equal(state.exports[1]?.label, "9:16 竖屏 · 4K");

  // 页面改动后所有规格的成片都标记过期
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>V2</h1>");
  const stale = await buildViewerState(dir, "demo");
  assert.deepEqual(stale?.exports.map((item) => item.stale), [true, true]);

  // 没有导出记录的手工成片也出现在 exports 里（按实际宽高推断规格）
  const legacy = await projectOf({ canvas: "16:9" });
  await writeFile(join(legacy, "page.html"), "<!doctype html><h1>x</h1>");
  await writeFile(join(legacy, "legacy.mp4"), mp4Bytes(1080, 1920));
  const legacyState = await buildViewerState(legacy, "demo");
  assert.deepEqual(legacyState?.exports.map((item) => item.specKey), ["9x16-1080p"]);
});
