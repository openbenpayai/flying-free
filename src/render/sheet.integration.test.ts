/**
 * 真跑一次自检拼图：headless Chrome。
 * 依赖缺失、或 Chrome 在受限环境里起不来时跳过（不伪装通过）。
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findChrome } from "./deps.ts";
import { LAYOUT_AUDIT_SCRIPT, previewSheet } from "./sheet.ts";
import { ChromePage, closeAllBrowsers } from "./chrome.ts";

after(async () => {
  await closeAllBrowsers().catch(() => undefined);
});
import { pathToFileURL } from "node:url";

const PAGE = `<!doctype html><meta charset="utf-8"><html data-duration-ms="2000"><style>
html,body{margin:0;background:#101014;overflow:hidden}
.box{position:absolute;top:60px;width:120px;height:120px;background:#4ade80;animation:move 2s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
</style><div class="box"></div><script>console.error("boom")</script></html>`;

test("真实自检：2 秒动画 → 4 帧拼图（JPEG），带出页面报错；项目目录不变", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  if (!findChrome()) return t.skip("缺少 Chrome");

  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-real-"));
  await writeFile(join(dir, "page.html"), PAGE);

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
  assert.deepEqual((await readdir(dir)).sort(), ["page.html"], "自检是只读的");
});

test("布局审计脚本：完全不碰 canvas 绘制上下文（不会让页面后续拿不到 WebGL）", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const chromePath = findChrome();
  if (!chromePath) return t.skip("缺少 Chrome");

  // 页面在审计跑完后才初始化 canvas。若审计期间取过 2d / 触发过后备存储，
  // 这里就会拿到与"干净页面"不同的结果。
  const dir = await mkdtemp(join(tmpdir(), "ff-audit-real-"));
  await writeFile(
    join(dir, "page.html"),
    `<!doctype html><html data-duration-ms="2000"><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#000;overflow:hidden}
</style><canvas id="c" width="300" height="200"></canvas>
<script>
// 用一个"同尺寸对照 canvas"比较：审计若动过 #c，两者行为会不一致
window.__afterAudit = () => {
  const c = document.getElementById("c");
  const twin = document.createElement("canvas");
  twin.width = c.width;
  twin.height = c.height;
  const kindOf = (el) => {
    // 先试 webgl（不建 2d）；拿不到再试 2d。两者对 #c 与 twin 必须一致。
    const gl = el.getContext("webgl") || el.getContext("experimental-webgl");
    if (gl) return "webgl";
    return el.getContext("2d") ? "2d" : "none";
  };
  return { target: kindOf(c), twin: kindOf(twin) };
};
</script></html>`,
  );

  let page;
  try {
    page = await ChromePage.open(pathToFileURL(join(dir, "page.html")).href, { chromePath, width: 800, height: 600 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/沙箱|sandbox|启动失败|超时/.test(message)) return t.skip(`Chrome 在当前环境起不来：${message.slice(0, 120)}`);
    throw error;
  }
  try {
    const issues = await page.evaluate<{ code: string }[]>(LAYOUT_AUDIT_SCRIPT);
    assert.ok(Array.isArray(issues));
    const result = await page.evaluate<{ target: string; twin: string }>("window.__afterAudit()");
    assert.equal(
      result.target,
      result.twin,
      `审计动过 canvas：#c 得到 ${result.target}，未被动过的对照 canvas 得到 ${result.twin}`,
    );
  } finally {
    await page.close();
  }
});

test("布局审计脚本：只用 ::before 画文字的画面不算空白帧", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const chromePath = findChrome();
  if (!chromePath) return t.skip("缺少 Chrome");

  const dir = await mkdtemp(join(tmpdir(), "ff-audit-pseudo-"));
  await writeFile(
    join(dir, "page.html"),
    `<!doctype html><html data-duration-ms="2000"><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#0b0b12}
.stage{position:relative;width:100vw;height:100vh}
.stage::before{content:"伪元素画的标题";position:absolute;top:40%;left:0;right:0;text-align:center;color:#fff;font:700 64px/1.2 sans-serif}
</style><div class="stage"></div></html>`,
  );

  let page;
  try {
    page = await ChromePage.open(pathToFileURL(join(dir, "page.html")).href, { chromePath, width: 800, height: 600 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/沙箱|sandbox|启动失败|超时/.test(message)) return t.skip(`Chrome 在当前环境起不来：${message.slice(0, 120)}`);
    throw error;
  }
  try {
    const issues = await page.evaluate<{ code: string }[]>(LAYOUT_AUDIT_SCRIPT);
    const blank = issues.filter((issue) => issue.code === "possible_blank_frame");
    assert.deepEqual(blank, [], "伪元素里的文字也是可见内容，不该报空白帧");
  } finally {
    await page.close();
  }
});
