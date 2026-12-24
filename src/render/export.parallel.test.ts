import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageDriver } from "./export.ts";
import { ExportError, exportVideo, type ExportProgress, type RenderBackend } from "./export.ts";
import type { PageInfo } from "./chrome.ts";
import type { Encoder, ProbeResult } from "./ffmpeg.ts";

const FPS = 30;

interface PageBehavior {
  failAtFrame?: number;
  mismatchAtFrame?: number;
  /** 第 N 次截图后报告「截图重试」 */
  stabilityAfterShot?: number;
  /** 截图前钩子（模拟导出期间源文件变更） */
  onFrame?: (frame: number) => void | Promise<void>;
}

interface ParallelFakeOptions {
  info?: Partial<PageInfo>;
  /** 第 N 次 open 返回的 info 覆盖（例如第二个页面时长不一致） */
  openInfos?: Array<Partial<PageInfo> | undefined>;
  /** 按 open 序号（0 起）指定页面行为 */
  behaviors?: Record<number, PageBehavior>;
  /** 不声明并行能力（验证测试替身默认串行） */
  parallel?: boolean;
  /** 第 N 次 encode 写入抛错（模拟 ffmpeg 中途退出） */
  failWriteAtGlobal?: number;
}

interface PageRecord {
  seeks: number[];
  advances: number[];
  shots: number[];
  closed: boolean;
}

const parallelFakeBackend = (options: ParallelFakeOptions = {}) => {
  const pages: PageRecord[] = [];
  const viewports: Array<{ width: number; height: number }> = [];
  const writes: Array<{ encoder: number; frame: number; text: string }> = [];
  let opened = 0;
  let closed = 0;
  let killed = 0;
  let finished = 0;
  let encodeCalls = 0;
  let globalWrites = 0;
  let inFlightWrites = 0;
  let maxInFlightWrites = 0;
  let lastContext: { fps: number; durationMs: number } | undefined;

  const backend: RenderBackend = {
    ...(options.parallel === false ? {} : { parallel: true as const }),
    open: async (_url, viewport) => {
      const index = opened;
      opened += 1;
      viewports.push(viewport);
      const record: PageRecord = { seeks: [], advances: [], shots: [], closed: false };
      pages.push(record);
      const behavior = options.behaviors?.[index] ?? {};
      let currentMs = 0;
      let issue: string | undefined;
      let shotCount = 0;
      const driver: PageDriver = {
        blockedRequests: [],
        info: async () => ({
          animationEndMs: 0,
          ...options.info,
          ...options.openInfos?.[index],
        }),
        seek: async (ms) => {
          currentMs = ms;
          record.seeks.push(ms);
        },
        advance: async (ms) => {
          record.advances.push(ms);
        },
        screenshot: async () => {
          const frame = Math.round((currentMs * FPS) / 1000);
          await behavior.onFrame?.(frame);
          if (behavior.failAtFrame === frame) throw new Error("页面崩了");
          record.shots.push(frame);
          shotCount += 1;
          if (behavior.stabilityAfterShot !== undefined && shotCount - 1 >= behavior.stabilityAfterShot) {
            issue = "截图重试导致虚拟时间偏移";
          }
          const suffix = behavior.mismatchAtFrame === frame ? "-different" : "";
          return Buffer.from(`frame-${frame}${suffix}`);
        },
        close: async () => {
          if (record.closed) return;
          record.closed = true;
          closed += 1;
        },
        stabilityIssue: () => issue,
      };
      return driver;
    },
    encode: ({ output, fps, durationMs }): Encoder => {
      const encoderIndex = encodeCalls;
      encodeCalls += 1;
      lastContext = { fps, durationMs };
      let frames = 0;
      return {
        write: async (image) => {
          inFlightWrites += 1;
          maxInFlightWrites = Math.max(maxInFlightWrites, inFlightWrites);
          await Promise.resolve();
          globalWrites += 1;
          const text = image.toString();
          const match = /^frame-(\d+)/.exec(text);
          writes.push({ encoder: encoderIndex, frame: Number(match?.[1] ?? -1), text });
          if (options.failWriteAtGlobal !== undefined && globalWrites === options.failWriteAtGlobal) {
            inFlightWrites -= 1;
            throw new Error("ffmpeg 编码失败（退出码 1）：write failed");
          }
          frames += 1;
          inFlightWrites -= 1;
        },
        finish: async () => {
          finished += 1;
          await writeFile(output, `mp4:${frames}`);
        },
        kill: () => {
          killed += 1;
        },
      };
    },
    probe: async (file): Promise<ProbeResult> => {
      const context = lastContext;
      const viewport = viewports.at(-1) ?? { width: 640, height: 360 };
      const frames = Number((await readFile(file, "utf8")).split(":")[1]);
      return {
        width: viewport.width,
        height: viewport.height,
        codec: "h264",
        fps: context?.fps ?? FPS,
        durationMs: context?.durationMs ?? frames * (1000 / FPS),
        bytes: 2048,
        audio: { present: false },
      };
    },
  };
  return {
    backend,
    pages,
    writes,
    counts: () => ({ opened, closed, killed, finished, encodeCalls, globalWrites, maxInFlightWrites }),
  };
};

const makeParallelFake = (_projectDir: string, options: ParallelFakeOptions = {}) => parallelFakeBackend(options);

const project = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-export-parallel-"));
  await writeFile(join(dir, "page.html"), "<!doctype html>");
  return dir;
};

const withWorkers = async <T>(value: string | undefined, action: () => Promise<T>): Promise<T> => {
  const previous = process.env.FF_RENDER_WORKERS;
  if (value === undefined) delete process.env.FF_RENDER_WORKERS;
  else process.env.FF_RENDER_WORKERS = value;
  try {
    return await action();
  } finally {
    if (previous === undefined) delete process.env.FF_RENDER_WORKERS;
    else process.env.FF_RENDER_WORKERS = previous;
  }
};

const framesOfEncoder = (
  writes: ReadonlyArray<{ encoder: number; frame: number; text: string }>,
  encoder: number,
): number[] =>
  writes
    .filter((write) => write.encoder === encoder)
    .map((write) => write.frame);

const assertMonotonic = (progress: readonly ExportProgress[]): void => {
  const renderProgress = progress.filter((item) => item.phase === "render");
  for (let index = 1; index < renderProgress.length; index += 1) {
    const previous = (renderProgress[index - 1] as ExportProgress).done;
    const current = (renderProgress[index] as ExportProgress).done;
    assert.ok(current >= previous, `进度倒退：${previous} → ${current}`);
  }
};

test("双页并行（强制 2）：单编码器按帧号有序写入，两页都完整 seek / advance，抽检帧双页各截一次", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, { info: { ffMeta: { durationMs: 2000 } } });
  const progress: ExportProgress[] = [];
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
      onProgress: (item) => progress.push(item),
    }),
  );
  assert.equal(result.totalFrames, 60);
  assert.equal(result.fps, 30);
  assert.equal(result.width, 640);
  assert.equal(await readFile(join(dir, "out.mp4"), "utf8"), "mp4:60");
  assert.deepEqual(await readdir(dir), ["out.mp4", "page.html"]);

  const counts = fake.counts();
  assert.equal(counts.opened, 2);
  assert.equal(counts.closed, 2);
  assert.equal(counts.killed, 0);
  assert.equal(counts.finished, 1);
  assert.equal(counts.encodeCalls, 1);
  assert.equal(counts.maxInFlightWrites, 1, "同一编码器写入必须串行");
  // 60 帧按 0..59 顺序写入同一个编码器
  assert.deepEqual(framesOfEncoder(fake.writes, 0), Array.from({ length: 60 }, (_, index) => index));
  assert.equal(fake.writes.length, 60);

  // 两页都从第 0 帧走完整时间轴（不跳过任何 seek / advance）
  assert.equal(fake.pages.length, 2);
  for (const page of fake.pages) {
    assert.equal(page.seeks.length, 60);
    assert.equal(Math.round((page.seeks[0] ?? -1) * 1000) / 1000, 0);
    assert.ok(Math.abs((page.seeks[59] ?? 0) - (59 * 1000) / 30) < 1e-6);
    assert.equal(page.advances.length, 59);
  }
  // 60 个所属帧 + 5 个抽检帧各多截一次
  assert.equal((fake.pages[0] as PageRecord).shots.length + (fake.pages[1] as PageRecord).shots.length, 65);

  const diagnostics = result.timings?.diagnostics;
  assert.equal(diagnostics?.parallel?.workers, 2);
  assert.equal(diagnostics?.parallel?.verifiedCheckpoints, 5);
  assert.equal(diagnostics?.parallel?.fallback, undefined);
  assert.equal(diagnostics?.frames?.frames, 60);
  assert.equal(diagnostics?.frames?.retries, 0);
  assert.ok((diagnostics?.frames?.fps ?? 0) > 0);
  assertMonotonic(progress);
  assert.equal(progress.filter((item) => item.phase === "render").at(-1)?.done, 60);
  assert.equal(progress.some((item) => item.text.includes("兼容模式")), false);
});

test("场景切换首帧也进入双页抽检", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: {
      ffMeta: { durationMs: 2000 },
      scenes: [
        { id: "s1", startMs: 0, endMs: 400 },
        { id: "s2", startMs: 400, endMs: 2000 },
      ],
    },
  });
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
    }),
  );
  // 基础 [0,15,30,44,59] + 400ms 对应的第 12 帧 = 6 个抽检帧
  assert.equal(result.timings?.diagnostics?.parallel?.verifiedCheckpoints, 6);
  for (const page of fake.pages) {
    assert.ok(page.shots.includes(12), `页面应在第 12 帧（场景切换首帧）多截一次`);
  }
  assert.equal(
    (fake.pages[0] as PageRecord).shots.length + (fake.pages[1] as PageRecord).shots.length,
    60 + 6,
  );
});

test("双页画面不一致：杀编码器、清临时文件、复核指纹后串行回退一次；进度不倒退并提示兼容模式", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    // 第二次打开的是双页的第二页：在抽检帧 15 画出不同画面
    behaviors: { 1: { mismatchAtFrame: 15 } },
  });
  const progress: ExportProgress[] = [];
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
      onProgress: (item) => progress.push(item),
    }),
  );
  assert.equal(result.totalFrames, 60);
  assert.equal(await readFile(join(dir, "out.mp4"), "utf8"), "mp4:60");
  assert.deepEqual(await readdir(dir), ["out.mp4", "page.html"]);
  const counts = fake.counts();
  assert.equal(counts.opened, 3, "主页面 + 第二页 + 回退重开的主页面");
  assert.equal(counts.closed, 3);
  assert.equal(counts.killed, 1);
  assert.equal(counts.finished, 1);
  assert.equal(counts.encodeCalls, 2);

  // 回退后的串行编码器写了完整 60 帧
  assert.deepEqual(framesOfEncoder(fake.writes, 1), Array.from({ length: 60 }, (_, index) => index));
  // 回退重开的页面走完整时间轴，串行模式不再重复抽检
  const serialPage = fake.pages[2] as PageRecord;
  assert.equal(serialPage.seeks.length, 60);
  assert.equal(serialPage.shots.length, 60);

  const diagnostics = result.timings?.diagnostics;
  assert.equal(diagnostics?.parallel?.workers, 1);
  assert.match(String(diagnostics?.parallel?.fallback ?? ""), /不一致/);
  assert.equal(diagnostics?.parallel?.verifiedCheckpoints, undefined);
  assert.equal(diagnostics?.frames?.frames, 60);

  assertMonotonic(progress);
  assert.ok(progress.some((item) => item.text.includes("正在使用兼容模式重新渲染")));
  assert.equal(progress.filter((item) => item.phase === "render").at(-1)?.done, 60);
});

test("回退重开前复核项目指纹：失败期间源文件被改动则停止，不混用两个版本", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    behaviors: {
      1: {
        mismatchAtFrame: 15,
        onFrame: async (frame) => {
          if (frame === 15) await writeFile(join(dir, "page.html"), "<!doctype html><!-- changed -->");
        },
      },
    },
  });
  await assert.rejects(
    withWorkers("2", () =>
      exportVideo({
        projectDir: dir,
        output: "out.mp4",
        canvas: { width: 640, height: 360 },
        backend: fake.backend,
      }),
    ),
    (error: unknown) => {
      return error instanceof ExportError && error.code === "render_failed" && /作品在导出期间被修改/.test(error.message);
    },
  );
  const counts = fake.counts();
  assert.equal(counts.opened, 2, "指纹复核失败后不再重开页面串行重渲");
  assert.equal(counts.closed, 2);
  assert.equal(counts.encodeCalls, 1);
  assert.equal(counts.finished, 0);
  assert.deepEqual(await readdir(dir), ["page.html"], "临时文件已清理且没有产出成片");
  assert.match(await readFile(join(dir, "page.html"), "utf8"), /changed/);
});

test("双页启动后时间轴元数据不一致：同样回退串行并成功导出", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    openInfos: [undefined, { ffMeta: { durationMs: 3000 } }],
  });
  const progress: ExportProgress[] = [];
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
      onProgress: (item) => progress.push(item),
    }),
  );
  assert.equal(result.totalFrames, 60);
  assert.equal(await readFile(join(dir, "out.mp4"), "utf8"), "mp4:60");
  const counts = fake.counts();
  assert.equal(counts.opened, 3);
  assert.equal(counts.closed, 3);
  assert.equal(counts.killed, 1);
  assert.equal(counts.finished, 1);
  assert.equal(counts.encodeCalls, 2);
  assert.match(String(result.timings?.diagnostics?.parallel?.fallback ?? ""), /时间轴不一致/);
  assert.deepEqual(framesOfEncoder(fake.writes, 1), Array.from({ length: 60 }, (_, index) => index));
  assertMonotonic(progress);
});

test("双页中途页面崩溃：回退串行一次并成功导出", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    behaviors: { 1: { failAtFrame: 9 } },
  });
  const progress: ExportProgress[] = [];
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
      onProgress: (item) => progress.push(item),
    }),
  );
  assert.equal(result.totalFrames, 60);
  assert.equal(await readFile(join(dir, "out.mp4"), "utf8"), "mp4:60");
  const counts = fake.counts();
  assert.equal(counts.opened, 3);
  assert.equal(counts.closed, 3);
  assert.equal(counts.killed, 1);
  assert.equal(counts.finished, 1);
  assert.match(String(result.timings?.diagnostics?.parallel?.fallback ?? ""), /页面崩了/);
  assert.deepEqual(framesOfEncoder(fake.writes, 1), Array.from({ length: 60 }, (_, index) => index));
  assertMonotonic(progress);
  assert.ok(progress.some((item) => item.text.includes("正在使用兼容模式重新渲染")));
});

test("双页截图重试导致虚拟时间偏移：触发回退串行（不在并行里带病继续）", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    behaviors: { 0: { stabilityAfterShot: 0 } },
  });
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
    }),
  );
  assert.equal(result.totalFrames, 60);
  assert.match(String(result.timings?.diagnostics?.parallel?.fallback ?? ""), /截图重试/);
  assert.equal(fake.counts().finished, 1);
});

test("双页取消：不自动回退重试，清理编码器与页面后报 aborted", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, { info: { ffMeta: { durationMs: 10_000 } } });
  const controller = new AbortController();
  const progress: ExportProgress[] = [];
  await assert.rejects(
    withWorkers("2", () =>
      exportVideo({
        projectDir: dir,
        output: "out.mp4",
        canvas: { width: 640, height: 360 },
        backend: fake.backend,
        signal: controller.signal,
        onProgress: (item) => {
          progress.push(item);
          if (item.phase === "render" && item.done >= 3) controller.abort();
        },
      })),
    (error: unknown) => {
      return error instanceof ExportError && error.code === "aborted";
    },
  );
  const counts = fake.counts();
  assert.equal(counts.opened, 2);
  assert.equal(counts.closed, 2);
  assert.equal(counts.killed, 1);
  assert.equal(counts.encodeCalls, 1);
  assert.equal(progress.some((item) => item.text.includes("兼容模式")), false);
  assert.ok(progress.filter((item) => item.phase === "render").length < 300);
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("双页编码器写入失败：不自动回退重试，清理后报错", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    failWriteAtGlobal: 6,
  });
  const progress: ExportProgress[] = [];
  await assert.rejects(
    withWorkers("2", () =>
      exportVideo({
        projectDir: dir,
        output: "out.mp4",
        canvas: { width: 640, height: 360 },
        backend: fake.backend,
        onProgress: (item) => progress.push(item),
      })),
    (error: unknown) => {
      return error instanceof ExportError && error.code === "render_failed" && /write failed/.test(error.message);
    },
  );
  const counts = fake.counts();
  assert.equal(counts.opened, 2);
  assert.equal(counts.closed, 2);
  assert.equal(counts.killed, 1);
  assert.equal(counts.encodeCalls, 1);
  assert.equal(progress.some((item) => item.text.includes("兼容模式")), false);
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("测试替身未声明 parallel：即使 FF_RENDER_WORKERS=2 也按串行路径执行", async () => {
  const dir = await project();
  const fake = makeParallelFake(dir, {
    info: { ffMeta: { durationMs: 2000 } },
    parallel: false,
  });
  const result = await withWorkers("2", () =>
    exportVideo({
      projectDir: dir,
      output: "out.mp4",
      canvas: { width: 640, height: 360 },
      backend: fake.backend,
    }),
  );
  const counts = fake.counts();
  assert.equal(counts.opened, 1);
  assert.equal(counts.closed, 1);
  assert.equal(counts.encodeCalls, 1);
  assert.equal(result.timings?.diagnostics?.parallel?.workers, 1);
  assert.match(String(result.timings?.diagnostics?.parallel?.serialReason ?? ""), /后端不支持双页并行/);
  assert.equal(result.timings?.diagnostics?.parallel?.verifiedCheckpoints, undefined);
  assert.equal((fake.pages[0] as PageRecord).shots.length, 60);
  assert.equal(result.timings?.diagnostics?.browser, undefined);
});
