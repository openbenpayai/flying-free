/**
 * 真实 Chrome + FFmpeg：双页并行与串行逐帧一致、强制双页抽检、BrowserManager 隔离与空闲回收。
 * 依赖缺失或 Chrome 在受限环境起不来时跳过（不伪装通过）。
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { browserManager, ChromePage, closeAllBrowsers } from "./chrome.ts";
import { findChrome, preflight, type RenderDeps } from "./deps.ts";
import { exportVideo, systemBackend, type ExportResult, type RenderBackend } from "./export.ts";

after(async () => {
  await closeAllBrowsers().catch(() => undefined);
});

// 固定确定性样例：纯 CSS 动画（无加载期计时器；动画在 prepare 阶段被冻结，逐帧 seek 完全确定）
const PAGE = `<!doctype html><html data-duration-ms="1000"><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:linear-gradient(135deg,#0b1020,#1e293b);font-family:sans-serif}
.box{position:absolute;top:100px;left:0;width:120px;height:120px;background:#4ade80;border-radius:16px;animation:move 1s linear forwards}
.label{position:absolute;top:10px;left:10px;color:#f8fafc;font-size:20px}
.bar{position:absolute;left:40px;bottom:40px;width:560px;height:12px;border-radius:6px;background:#334155;transform-origin:left;animation:grow 1s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
@keyframes grow{from{transform:scaleX(.05)}to{transform:scaleX(1)}}
</style><div class="box"></div><div class="label">FRAME</div><div class="bar"></div></html>`;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const captureBackend = (deps: RenderDeps, frames: Buffer[]): RenderBackend => {
  const real = systemBackend(deps, { noSandbox: process.env.FF_CHROME_NO_SANDBOX === "1" });
  return {
    parallel: true,
    open: (url, viewport, signal) => real.open(url, viewport, signal),
    probe: (file) => real.probe(file),
    encode: (options) => {
      const encoder = real.encode(options);
      const local: Buffer[] = [];
      return {
        write: async (image) => {
          local.push(Buffer.from(image));
          await encoder.write(image);
        },
        finish: async () => {
          await encoder.finish();
          // 只保留最终成功编码器写入的帧（若中途回退，前一次编码器已被杀、不计入）
          frames.splice(0, frames.length, ...local);
        },
        kill: () => encoder.kill(),
      };
    },
  };
};

test("真实导出：强制双页与串行逐帧（编码前截图）完全一致，并记录双页诊断", { timeout: 240_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const deps = preflight({ fresh: true });
  if (!deps.ok || !deps.deps) return t.skip(`缺少依赖：${deps.missing.map((item) => item.name).join("、")}`);

  const run = async (workers: "1" | "2"): Promise<{ result: ExportResult; frames: Buffer[] }> => {
    const previousWorkers = process.env.FF_RENDER_WORKERS;
    const previousShotTimeout = process.env.FF_SHOT_TIMEOUT_MS;
    process.env.FF_RENDER_WORKERS = workers;
    // 并发跑测试套件时给截图更宽的超时，避免负载抖动触发长尾重试（重试 micro-nudge 会改变串行时间轴）
    process.env.FF_SHOT_TIMEOUT_MS = "30000";
    try {
      const dir = await mkdtemp(join(tmpdir(), "ff-export-dual-"));
      await writeFile(join(dir, "page.html"), PAGE);
      const frames: Buffer[] = [];
      const result = await exportVideo({
        projectDir: dir,
        canvas: { width: 640, height: 360 },
        backend: captureBackend(deps.deps as RenderDeps, frames),
      });
      return { result, frames };
    } finally {
      if (previousWorkers === undefined) delete process.env.FF_RENDER_WORKERS;
      else process.env.FF_RENDER_WORKERS = previousWorkers;
      if (previousShotTimeout === undefined) delete process.env.FF_SHOT_TIMEOUT_MS;
      else process.env.FF_SHOT_TIMEOUT_MS = previousShotTimeout;
    }
  };

  let serial: { result: ExportResult; frames: Buffer[] };
  let dual: { result: ExportResult; frames: Buffer[] };
  try {
    serial = await run("1");
    dual = await run("2");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/沙箱|sandbox|启动失败|超时|连不上/.test(message)) {
      return t.skip(`Chrome 在当前环境起不来：${message.slice(0, 120)}`);
    }
    throw error;
  }

  assert.equal(serial.result.totalFrames, 30);
  assert.equal(dual.result.totalFrames, 30);
  assert.equal(serial.frames.length, 30);
  assert.equal(dual.frames.length, 30);
  const serialDiag = serial.result.timings?.diagnostics;
  const dualDiag = dual.result.timings?.diagnostics;
  for (let frame = 0; frame < 30; frame += 1) {
    const left = serial.frames[frame] as Buffer;
    const right = dual.frames[frame] as Buffer;
    if (left.equals(right)) continue;
    let firstDiff = -1;
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      if (left[index] !== right[index]) {
        firstDiff = index;
        break;
      }
    }
    assert.fail(
      `第 ${frame} 帧双页截图与串行不一致（长度 ${left.length}/${right.length}，首个差异字节 ${firstDiff}，` +
        `serialRetries=${serialDiag?.frames?.retries} dualRetries=${dualDiag?.frames?.retries} ` +
        `dualWorkers=${dualDiag?.parallel?.workers} fallback=${String(dualDiag?.parallel?.fallback ?? "无")}）`,
    );
  }
  assert.equal(serial.result.technicalCheck.status, "pass");
  assert.equal(dual.result.technicalCheck.status, "pass");

  assert.equal(serialDiag?.parallel?.workers, 1);
  assert.equal(serialDiag?.frames?.retries, 0, "串行基准不应发生截图重试（否则时间轴已偏移）");
  // 负载高时截图重试会触发保护性回退（串行重渲一次）——这时也应产出与串行一致的画面
  const fellBack = dualDiag?.parallel?.fallback !== undefined;
  assert.equal(dualDiag?.parallel?.workers, fellBack ? 1 : 2);
  if (fellBack) {
    assert.ok(String(dualDiag?.parallel?.fallback).length > 0);
  } else {
    assert.ok((dualDiag?.parallel?.verifiedCheckpoints ?? 0) >= 5, "双页应对首帧 / 25% / 50% / 75% / 末帧抽检");
  }
  assert.equal(dualDiag?.frames?.frames, 30);
  assert.equal(typeof dualDiag?.frames?.retries, "number");
  assert.equal(dualDiag?.browser?.model, "shared");
  assert.equal(dualDiag?.frames?.shotP95Ms !== undefined && dualDiag.frames.shotP95Ms >= 0, true);

  await closeAllBrowsers();
});

test("BrowserManager：复用同一浏览器、上下文隔离、关闭一页不影响另一页、空闲回收", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const chromePath = findChrome();
  if (!chromePath) return t.skip("缺少 Chrome");

  const dir = await mkdtemp(join(tmpdir(), "ff-browser-manager-"));
  await writeFile(join(dir, "page.html"), PAGE);
  const url = pathToFileURL(join(dir, "page.html")).href;
  const previousIdle = process.env.FF_BROWSER_IDLE_MS;
  process.env.FF_BROWSER_IDLE_MS = "120";
  let pageA: ChromePage | undefined;
  let pageB: ChromePage | undefined;
  try {
    try {
      pageA = await ChromePage.request(url, { chromePath, width: 320, height: 240 });
      pageB = await ChromePage.request(url, { chromePath, width: 320, height: 240 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/沙箱|sandbox|启动失败|超时|连不上/.test(message)) {
        return t.skip(`Chrome 在当前环境起不来：${message.slice(0, 120)}`);
      }
      throw error;
    }
    assert.deepEqual(browserManager().stats(), { browsers: 1, refs: 2 }, "两个页面复用同一个浏览器进程");

    // 每次任务独立 BrowserContext：localStorage 不共享
    const setA = await pageA.evaluate<string>(
      `(() => { localStorage.setItem("ff-isolation", "A"); return localStorage.getItem("ff-isolation"); })()`,
    );
    assert.equal(setA, "A");
    const readB = await pageB.evaluate<string | null>(`localStorage.getItem("ff-isolation")`);
    assert.equal(readB, null, "不同任务不应共享存储状态");

    // 关闭 / 取消一页只释放自己的上下文，另一页仍可截图
    await pageA.close();
    assert.deepEqual(browserManager().stats(), { browsers: 1, refs: 1 });
    const shot = await pageB.screenshot({ quality: 60 });
    assert.deepEqual([...shot.subarray(0, 3)], [0xff, 0xd8, 0xff]);

    await pageB.close();
    assert.equal(browserManager().stats().refs, 0);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && browserManager().stats().browsers > 0) await delay(50);
    assert.equal(browserManager().stats().browsers, 0, "空闲超时后应回收浏览器进程");
  } finally {
    if (previousIdle === undefined) delete process.env.FF_BROWSER_IDLE_MS;
    else process.env.FF_BROWSER_IDLE_MS = previousIdle;
    await pageA?.close().catch(() => undefined);
    await pageB?.close().catch(() => undefined);
    await closeAllBrowsers().catch(() => undefined);
  }
});
