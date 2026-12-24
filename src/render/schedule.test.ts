import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableMemoryBytes,
  chooseWorkers,
  consistencyCheckpoints,
  DEFAULT_BUFFER_BYTES,
  DEFAULT_BUFFER_FRAMES,
  enterParallel,
  FrameMismatchError,
  leaveParallel,
  parallelInFlightCount,
  renderFrames,
  type FrameTarget,
} from "./schedule.ts";

const GiB = 1024 ** 3;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const imageAt = (ms: number): Buffer => Buffer.from(`t=${round3(ms)}`);

interface FakePageOptions {
  seekDelayMs?: number;
  advanceDelayMs?: number;
  shotDelayMs?: number;
  imageFor?: (ms: number) => Buffer;
  /** 第 N 次截图后报告「截图重试」不稳定 */
  issueAfterShot?: number;
}

class FakePage implements FrameTarget {
  clock = 0;
  currentMs = 0;
  seeks: number[] = [];
  advances: number[] = [];
  shots: Array<{ atMs: number; image: Buffer }> = [];
  private readonly options: FakePageOptions;
  private shotIndex = 0;
  private issue: string | undefined;

  constructor(options: FakePageOptions = {}) {
    this.options = options;
  }

  async seek(ms: number): Promise<void> {
    if (this.options.seekDelayMs) await delay(this.options.seekDelayMs);
    this.currentMs = ms;
    this.seeks.push(ms);
  }

  async advance(ms: number): Promise<void> {
    if (this.options.advanceDelayMs) await delay(this.options.advanceDelayMs);
    this.clock += ms;
    this.advances.push(ms);
  }

  async screenshot(): Promise<Buffer> {
    if (this.options.shotDelayMs) await delay(this.options.shotDelayMs);
    const image = (this.options.imageFor ?? imageAt)(this.currentMs);
    this.shots.push({ atMs: this.currentMs, image });
    if (this.options.issueAfterShot !== undefined && this.shotIndex >= this.options.issueAfterShot) {
      this.issue = "截图重试导致虚拟时间偏移";
    }
    this.shotIndex += 1;
    return image;
  }

  stabilityIssue(): string | undefined {
    return this.issue;
  }
}

/* ───────── 调度规则 ───────── */

test("chooseWorkers：少于 150 帧一律串行（auto），150 帧起资源充足才双页", () => {
  const ample = { env: {}, parallelism: 8, freeMemBytes: 8 * GiB, parallelInFlight: 0 };
  const short = chooseWorkers({ ...ample, totalFrames: 149 });
  assert.equal(short.workers, 1);
  assert.match(short.reason ?? "", /149.*150/);
  const enough = chooseWorkers({ ...ample, totalFrames: 150 });
  assert.deepEqual(enough, { workers: 2 });
});

test("chooseWorkers：并行度不足 4 / 可用内存不足 2GiB / 同进程已有双页 → 串行", () => {
  const base = { env: {}, totalFrames: 600, parallelism: 8, freeMemBytes: 8 * GiB, parallelInFlight: 0 };
  const lowCpu = chooseWorkers({ ...base, parallelism: 3 });
  assert.equal(lowCpu.workers, 1);
  assert.match(lowCpu.reason ?? "", /并行度 3/);
  const lowMem = chooseWorkers({ ...base, freeMemBytes: 2 * GiB - 1 });
  assert.equal(lowMem.workers, 1);
  assert.match(lowMem.reason ?? "", /内存/);
  const busy = chooseWorkers({ ...base, parallelInFlight: 1 });
  assert.equal(busy.workers, 1);
  assert.match(busy.reason ?? "", /已有双页导出/);
});

test("chooseWorkers：FF_RENDER_WORKERS=1 / 2 强制指定；全局在途计数生效", () => {
  assert.deepEqual(
    chooseWorkers({ totalFrames: 600, env: { FF_RENDER_WORKERS: "1" }, parallelism: 8, freeMemBytes: 8 * GiB }),
    { workers: 1, reason: "FF_RENDER_WORKERS=1" },
  );
  // 强制 2 不受帧数 / 并行度 / 内存影响
  assert.deepEqual(
    chooseWorkers({ totalFrames: 10, env: { FF_RENDER_WORKERS: "2" }, parallelism: 1, freeMemBytes: 0 }),
    { workers: 2 },
  );
  assert.equal(parallelInFlightCount(), 0);
  enterParallel();
  assert.equal(parallelInFlightCount(), 1);
  try {
    const blocked = chooseWorkers({ totalFrames: 600, env: {}, parallelism: 8, freeMemBytes: 8 * GiB });
    assert.equal(blocked.workers, 1);
    assert.match(blocked.reason ?? "", /已有双页导出/);
  } finally {
    leaveParallel();
  }
  assert.equal(parallelInFlightCount(), 0);
  assert.deepEqual(
    chooseWorkers({ totalFrames: 600, env: { FF_RENDER_WORKERS: "auto" }, parallelism: 8, freeMemBytes: 8 * GiB }),
    { workers: 2 },
  );
});

test("consistencyCheckpoints：首帧 / 25% / 50% / 75% / 末帧 + 每个场景切换首帧", () => {
  assert.deepEqual(consistencyCheckpoints(1), [0]);
  assert.deepEqual(consistencyCheckpoints(301), [0, 75, 150, 225, 300]);
  // 899 帧：25% = 224.75 → 225，50% = 449.5 → 450，75% = 674.25 → 674
  assert.deepEqual(consistencyCheckpoints(900), [0, 225, 450, 674, 899]);
  // 30fps 下 6000ms = 第 180 帧、12000ms = 第 360 帧
  assert.deepEqual(consistencyCheckpoints(900, { fps: 30, sceneStartMs: [0, 6000, 12000] }), [
    0, 180, 225, 360, 450, 674, 899,
  ]);
  // 场景起点超出末帧：夹到末帧；负数忽略；与基础抽检点去重
  assert.deepEqual(consistencyCheckpoints(30, { fps: 30, sceneStartMs: [-10, 1000, 0, 999_999] }), [
    0, 7, 15, 22, 29,
  ]);
});

test("availableMemoryBytes：按平台估算可回收内存（返回正数）", () => {
  const bytes = availableMemoryBytes();
  assert.ok(Number.isFinite(bytes) && bytes > 0, `可用内存估算应大于 0（实际 ${bytes}）`);
});

test("默认缓冲上限常量：8 帧 / 64MiB", () => {
  assert.equal(DEFAULT_BUFFER_FRAMES, 8);
  assert.equal(DEFAULT_BUFFER_BYTES, 64 * 1024 ** 2);
});

/* ───────── 出帧循环 ───────── */

test("串行出帧：按帧号递增写一次；逐帧 seek + advance；不开启抽检", async () => {
  const page = new FakePage();
  const written: Array<{ frame: number; text: string }> = [];
  const stats = await renderFrames({
    pages: [page],
    totalFrames: 10,
    fps: 10,
    verifyFrames: [0, 5],
    write: async (frame, image) => {
      written.push({ frame, text: image.toString() });
    },
  });
  assert.deepEqual(
    written.map((item) => item.frame),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.deepEqual(
    written.map((item) => item.text),
    [0, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((ms) => `t=${ms}`),
  );
  assert.deepEqual(page.seeks, [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  assert.equal(page.advances.length, 9, "最后一帧之后不再推进");
  assert.equal(page.shots.length, 10, "单页不重复截图");
  assert.equal(stats.workers, 1);
  assert.equal(stats.frames, 10);
  assert.equal(stats.shotCount, 10);
  assert.equal(stats.peakBufferedFrames, 1);
});

test("双页交错：乱序完成仍按帧号有序写入；两页都完整 seek + advance；抽检帧双页各截一次", async () => {
  const slowPage = new FakePage({ shotDelayMs: 4 });
  const fastPage = new FakePage({ shotDelayMs: 0 });
  const written: Array<{ frame: number; text: string }> = [];
  const stats = await renderFrames({
    pages: [slowPage, fastPage],
    totalFrames: 6,
    fps: 10,
    verifyFrames: [0, 3, 5],
    write: async (frame, image) => {
      await delay(1);
      written.push({ frame, text: image.toString() });
    },
  });
  assert.deepEqual(
    written.map((item) => item.frame),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    written.map((item) => item.text),
    [0, 100, 200, 300, 400, 500].map((ms) => `t=${ms}`),
  );
  // 两个页面都要完整走完时间轴（不跳过任何 seek / advance）
  assert.deepEqual(slowPage.seeks, [0, 100, 200, 300, 400, 500]);
  assert.deepEqual(fastPage.seeks, [0, 100, 200, 300, 400, 500]);
  assert.equal(slowPage.advances.length, 5);
  assert.equal(fastPage.advances.length, 5);
  // 慢页负责偶数帧 + 抽检帧 3/5 → 在 0/2/3/4/5 截图；快页负责奇数帧 + 抽检帧 0 → 在 0/1/3/5 截图
  assert.deepEqual(slowPage.shots.map((shot) => shot.atMs), [0, 200, 300, 400, 500]);
  assert.deepEqual(fastPage.shots.map((shot) => shot.atMs), [0, 100, 300, 500]);
  // 6 个所属帧 + 3 个抽检帧各多截一次
  assert.equal(stats.shotCount, 9);
  assert.equal(stats.workers, 2);
  assert.equal(stats.frames, 6);
});

test("双页一致性抽检：注入容差比较器时，可忽略的像素差异不算不一致", async () => {
  const pageA = new FakePage();
  const pageB = new FakePage({
    imageFor: (ms) => (round3(ms) === 200 ? Buffer.from("t=200-noise") : imageAt(ms)),
  });
  const written: number[] = [];
  const stats = await renderFrames({
    pages: [pageA, pageB],
    totalFrames: 6,
    fps: 10,
    verifyFrames: [2],
    imagesMatch: async (a, b) => {
      // 模拟 PSNR 容差：只有第 2 帧的轻噪声放行
      return a.toString().startsWith("t=200") && b.toString().startsWith("t=200");
    },
    write: async (frame) => {
      written.push(frame);
    },
  });
  assert.deepEqual(written, [0, 1, 2, 3, 4, 5]);
  assert.equal(stats.toleratedDiffs, 1);
});

test("双页背压：写帧很慢时有序缓冲不超过设定帧数且仍按序写完全部帧", async () => {
  const pages = [new FakePage(), new FakePage({ seekDelayMs: 1 })];
  const written: number[] = [];
  const stats = await renderFrames({
    pages,
    totalFrames: 24,
    fps: 30,
    bufferFrames: 4,
    write: async (frame) => {
      await delay(5);
      written.push(frame);
    },
  });
  assert.deepEqual(written, Array.from({ length: 24 }, (_, index) => index));
  assert.ok(stats.peakBufferedFrames <= 4, `缓冲峰值 ${stats.peakBufferedFrames} 超过上限 4`);
  assert.ok(stats.peakBufferedFrames >= 2, `慢写入下应出现排队（实际峰值 ${stats.peakBufferedFrames}）`);
});

test("双页背压：字节上限同样生效（允许必需帧单帧超出）", async () => {
  const pages = [
    new FakePage({ imageFor: () => Buffer.alloc(20, 0x61) }),
    new FakePage({ imageFor: () => Buffer.alloc(20, 0x61) }),
  ];
  const written: number[] = [];
  const stats = await renderFrames({
    pages,
    totalFrames: 12,
    fps: 30,
    bufferFrames: 8,
    bufferBytes: 50,
    write: async (frame) => {
      await delay(4);
      written.push(frame);
    },
  });
  assert.deepEqual(written, Array.from({ length: 12 }, (_, index) => index));
  assert.ok(stats.peakBufferedFrames <= 3, `字节上限下不应堆超过 3 帧（实际 ${stats.peakBufferedFrames}）`);
  assert.ok(stats.peakBufferedBytes <= 50 + 20, `峰值字节 ${stats.peakBufferedBytes} 超过上限 + 单帧`);
});

test("双页一致性抽检：同一帧两页画面不一致 → FrameMismatchError（携带帧号）", async () => {
  const pageA = new FakePage();
  const pageB = new FakePage({
    imageFor: (ms) => (round3(ms) === 200 ? Buffer.from("t=999") : imageAt(ms)),
  });
  await assert.rejects(
    renderFrames({
      pages: [pageA, pageB],
      totalFrames: 6,
      fps: 10,
      verifyFrames: [2],
      write: async () => undefined,
    }),
    (error: unknown) => {
      assert.ok(error instanceof FrameMismatchError);
      assert.deepEqual(error.frames, [2]);
      return true;
    },
  );
});

test("双页稳定性：截图重试触发回退错误；串行模式不因重试失败", async () => {
  const unstable = new FakePage({ issueAfterShot: 0 });
  const healthy = new FakePage();
  await assert.rejects(
    renderFrames({
      pages: [unstable, healthy],
      totalFrames: 8,
      fps: 10,
      write: async () => undefined,
    }),
    /截图重试导致虚拟时间偏移/,
  );

  const serialPage = new FakePage({ issueAfterShot: 0 });
  const written: number[] = [];
  const stats = await renderFrames({
    pages: [serialPage],
    totalFrames: 5,
    fps: 10,
    write: async (frame) => {
      written.push(frame);
    },
  });
  assert.deepEqual(written, [0, 1, 2, 3, 4]);
  assert.equal(stats.workers, 1);
});

test("取消：预取消立即拒绝；中途取消立刻停下，不再写后续帧", async () => {
  const pre = new AbortController();
  pre.abort();
  let wrote = 0;
  await assert.rejects(
    renderFrames({
      pages: [new FakePage(), new FakePage()],
      totalFrames: 20,
      fps: 30,
      signal: pre.signal,
      write: async () => {
        wrote += 1;
      },
    }),
    /导出已取消/,
  );
  assert.equal(wrote, 0);

  const controller = new AbortController();
  const written: number[] = [];
  await assert.rejects(
    renderFrames({
      pages: [new FakePage({ shotDelayMs: 1 }), new FakePage({ shotDelayMs: 1 })],
      totalFrames: 50,
      fps: 30,
      signal: controller.signal,
      write: async (frame) => {
        written.push(frame);
        if (frame === 3) controller.abort();
      },
    }),
    /导出已取消/,
  );
  assert.ok(written.length < 50);
  assert.deepEqual(written.slice(0, 4), [0, 1, 2, 3]);
});

test("写入失败：错误原样抛出，所有页面与写入循环正常收尾（不挂死）", async () => {
  const written: number[] = [];
  await assert.rejects(
    renderFrames({
      pages: [new FakePage(), new FakePage({ shotDelayMs: 1 })],
      totalFrames: 30,
      fps: 30,
      write: async (frame) => {
        written.push(frame);
        if (frame === 4) throw new Error("模拟写入失败");
      },
    }),
    /模拟写入失败/,
  );
  assert.deepEqual(written, [0, 1, 2, 3, 4]);
});
