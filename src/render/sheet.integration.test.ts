/**
 * 真跑一次自检拼图：headless Chrome。
 * 依赖缺失、或 Chrome 在受限环境里起不来时跳过（不伪装通过）。
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findChrome } from "./deps.ts";
import { previewSheet } from "./sheet.ts";

const PAGE = `<!doctype html><meta charset="utf-8"><html data-duration-ms="2000"><style>
html,body{margin:0;background:#101014;overflow:hidden}
.box{position:absolute;top:60px;width:120px;height:120px;background:#4ade80;animation:move 2s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
</style><div class="box"></div><script>console.error("boom")</script></html>`;

test("真实自检：2 秒动画 → 4 帧拼图（JPEG），带出页面报错；项目目录不变", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  if (!findChrome()) return t.skip("缺少 Chrome");

  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-real-"));
  await writeFile(join(dir, "index.html"), PAGE);

  let result;
  try {
    result = await previewSheet({ projectDir: dir, frames: 4, canvas: { width: 640, height: 360 } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/沙箱|sandbox|启动失败|超时/.test(message)) return t.skip(`Chrome 在当前环境起不来：${message.slice(0, 120)}`);
    throw error;
  }

  assert.equal(result.frames, 4);
  assert.deepEqual(result.timesMs, [0, 667, 1333, 2000]);
  assert.equal(result.durationSource, "data-duration");
  assert.equal(result.width, 640);
  assert.equal(result.height, 360);
  assert.deepEqual([...result.image.subarray(0, 3)], [0xff, 0xd8, 0xff], "拼图是 JPEG");
  assert.ok(result.image.length > 2000, `拼图太小（${result.image.length} 字节），多半是空白页`);
  assert.ok(result.pageErrors.some((line) => line.includes("boom")), `没带出 console.error：${JSON.stringify(result.pageErrors)}`);
  assert.deepEqual(result.blockedRequests, []);
  assert.deepEqual((await readdir(dir)).sort(), ["index.html"], "自检是只读的");
});
