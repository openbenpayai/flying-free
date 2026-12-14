import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageInfo } from "./chrome.ts";
import { frameTimes, previewSheet, sheetHtml, sheetLayout, type SheetOpen } from "./sheet.ts";

const pageInfo = (over: Partial<PageInfo> = {}): PageInfo => ({ animationEndMs: 0, ...over });

/** 每次 open 给一个假页面：第 1 个是被检查的页面，第 2 个是拼图页（重开画幅时中间会多一个）。 */
const makeOpen = (configs: { info?: PageInfo; blocked?: string[]; errors?: string[] }[] = []) => {
  const calls: { url: string; viewport: { width: number; height: number } }[] = [];
  const advances: number[] = [];
  const seeks: number[] = [];
  const opened: string[] = [];
  const open: SheetOpen = async (url, viewport) => {
    const index = calls.length;
    calls.push({ url, viewport });
    opened.push(url);
    const config = configs[Math.min(index, configs.length - 1)] ?? {};
    return {
      blockedRequests: config.blocked ?? [],
      pageErrors: config.errors ?? [],
      info: async () => config.info ?? pageInfo(),
      seek: async (ms: number) => void seeks.push(ms),
      advance: async (ms: number) => void advances.push(ms),
      screenshot: async () => Buffer.from(`shot-${index}`),
      close: async () => undefined,
    };
  };
  return { open, calls, advances, seeks, opened };
};

const project = async (files: Record<string, string> = { "index.html": "<!doctype html>" }): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-"));
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
  return dir;
};

/* ───────── 纯函数 ───────── */

test("frameTimes：含首帧与末帧；只截 1 帧就是 t=0", () => {
  assert.deepEqual(frameTimes(1, 30_000), [0]);
  assert.deepEqual(frameTimes(3, 30_000), [0, 15_000, 30_000]);
  assert.deepEqual(frameTimes(6, 10_000), [0, 2000, 4000, 6000, 8000, 10_000]);
});

test("sheetLayout：列数取 √N 向上取整，每格保持页面画幅比例", () => {
  const six = sheetLayout(6, { width: 1920, height: 1080 });
  assert.equal(six.cols, 3);
  assert.equal(six.rows, 2);
  assert.equal(six.width, 1600);
  assert.equal(six.imageHeight, Math.round((six.cellWidth * 1080) / 1920));
  assert.equal(six.height, 12 * 2 + 2 * (six.imageHeight + 22) + 8);

  const one = sheetLayout(1, { width: 1080, height: 1920 });
  assert.equal(one.cols, 1);
  assert.equal(one.rows, 1);
  assert.ok(one.imageHeight > one.cellWidth, "竖屏页的格子应该是竖的");

  const twelve = sheetLayout(12, { width: 1920, height: 1080 });
  assert.equal(twelve.cols, 4);
  assert.equal(twelve.rows, 3);
});

test("sheetHtml：每格一张截图 + 时刻标签；标题与文件名都转义", () => {
  const html = sheetHtml(
    [
      { file: "shot-0.jpg", label: "t=0.0s" },
      { file: "shot-1.jpg", label: "t=1.5s" },
    ],
    sheetLayout(2, { width: 1920, height: 1080 }),
    'a"b<c>.html',
  );
  assert.match(html, /src="shot-0\.jpg"/);
  assert.match(html, /src="shot-1\.jpg"/);
  assert.match(html, /t=1\.5s/);
  assert.ok(!html.includes('a"b<c>.html'), "标题没有转义");
  assert.match(html, /&quot;/);
});

/* ───────── previewSheet ───────── */

test("previewSheet：按成片时长等间隔截帧 → 拼图页截一张；只读，不往项目里写东西", async () => {
  const dir = await project();
  const { open, calls, advances } = makeOpen([{ info: pageInfo({ explicitDurationMs: 30_000 }) }]);

  const result = await previewSheet({ projectDir: dir, frames: 3, open });

  assert.deepEqual(result.timesMs, [0, 15_000, 30_000]);
  assert.deepEqual(advances, [15_000, 15_000], "只在两帧之间推进虚拟时间");
  assert.equal(result.durationMs, 30_000);
  assert.equal(result.durationSource, "data-duration");
  assert.equal(result.width, 1920);
  assert.equal(result.height, 1080);
  assert.equal(result.frames, 3);
  assert.equal(result.entry, "index.html");
  assert.deepEqual(result.image, Buffer.from("shot-1"), "返回的是拼图页的截图");

  assert.equal(calls.length, 2);
  assert.ok(calls[0]?.url.endsWith("/index.html"));
  assert.ok(calls[1]?.url.endsWith("/sheet.html"));
  const layout = sheetLayout(3, { width: 1920, height: 1080 });
  assert.deepEqual(calls[1]?.viewport, { width: layout.width, height: layout.height });

  assert.deepEqual((await readdir(dir)).sort(), ["index.html"], "项目目录里没有多出任何文件");
});

test("previewSheet：默认 6 帧；外网拦截与页面报错原样带出", async () => {
  const dir = await project();
  const { open } = makeOpen([
    { info: pageInfo(), blocked: ["https://cdn.example.com/x.css"], errors: ["ReferenceError: foo is not defined"] },
  ]);

  const result = await previewSheet({ projectDir: dir, open });

  assert.equal(result.frames, 6);
  assert.equal(result.durationSource, "default");
  assert.equal(result.durationMs, 5000);
  assert.deepEqual(result.blockedRequests, ["https://cdn.example.com/x.css"]);
  assert.deepEqual(result.pageErrors, ["ReferenceError: foo is not defined"]);
});

test("previewSheet：页面用 window.__ff.meta 声明画幅且没指定画幅 → 按页面的来（与导出一致）", async () => {
  const dir = await project({ "page.html": "<!doctype html>" });
  const declared = pageInfo({ ffMeta: { width: 1080, height: 1920, durationMs: 8000 } });
  const { open, calls } = makeOpen([{ info: declared }, { info: declared }]);

  const result = await previewSheet({ projectDir: dir, entry: "page.html", open });

  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.durationSource, "ff");
  assert.equal(calls.length, 3, "页面重开一次 + 拼图页");
  assert.deepEqual(calls[1]?.viewport, { width: 1080, height: 1920 });

  // 显式给了画幅就不看页面声明
  const fixed = makeOpen([{ info: declared }, { info: declared }]);
  const again = await previewSheet({ projectDir: dir, entry: "page.html", canvas: "16:9", open: fixed.open });
  assert.equal(again.width, 1920);
  assert.equal(fixed.calls.length, 2);
});

test("previewSheet：帧数越界 / 页面不存在 / 已取消 → 报错且不起 Chrome", async () => {
  const dir = await project();
  const { open, calls } = makeOpen();

  await assert.rejects(previewSheet({ projectDir: dir, frames: 13, open }), /帧数要在 1–12 之间/);
  await assert.rejects(previewSheet({ projectDir: dir, frames: 0, open }), /帧数要在 1–12 之间/);
  await assert.rejects(previewSheet({ projectDir: dir, entry: "missing.html", open }), /项目里还没有 missing\.html/);
  await assert.rejects(previewSheet({ projectDir: dir, entry: "../outside.html", open }), /越出项目目录|相对路径/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(previewSheet({ projectDir: dir, signal: controller.signal, open }), /已取消/);

  assert.equal(calls.length, 0);
});
