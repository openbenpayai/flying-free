/**
 * 帧调度（P3）：把「一页串行出帧」和「两页交错出帧」收进同一个有序缓冲区。
 *
 * 两种模式对编码器的承诺完全一样：**按帧号递增、每帧只写一次**，所以 ffmpeg 那条命令
 * 与背压逻辑都不用改，成片格式、音画同步也不变。
 *
 * 双页不是把视频切成两段：两个页面都从第 0 帧走完整个时间轴（虚拟时间一帧也不跳过），
 * 只是各自只截属于自己的帧。这样页面里依赖计时器累积状态的动画仍然与串行结果一致，
 * 并行省下来的只是最贵的截图那一步。
 *
 * 没有「逐帧同步屏障」：允许两页独立向前推进；只有写编码器那一步是严格有序的。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, freemem, platform } from "node:os";
import { TimingSamples } from "./metrics.ts";

/** 少于这个帧数（5 秒 30fps）就不值得开第二个页面。 */
export const MIN_PARALLEL_FRAMES = 150;
const MIN_PARALLELISM = 4;
const MIN_FREE_MEM_BYTES = 2 * 1024 ** 3;
/** 有序缓冲上限：按帧数与字节数双保险，领先页面到线就停。 */
export const DEFAULT_BUFFER_FRAMES = 8;
export const DEFAULT_BUFFER_BYTES = 64 * 1024 ** 2;

/** macOS：读取 vm_stat 的可回收分页（free + inactive + speculative + purgeable）。 */
const darwinAvailableMemoryBytes = (): number | undefined => {
  try {
    const output = execFileSync("vm_stat", [], { encoding: "utf8", timeout: 2000 });
    const pageMatch = /page size of (\d+) bytes/.exec(output);
    const pageSize = pageMatch ? Number(pageMatch[1]) : 16_384;
    const pages = (name: string): number => {
      const match = new RegExp(`^${name}:\\s+(\\d+)\\.?`, "m").exec(output);
      return match ? Number(match[1]) : 0;
    };
    const total = pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable");
    return Number.isFinite(total) && total > 0 ? total * pageSize : undefined;
  } catch {
    return undefined;
  }
};

/**
 * 「可用内存」而不是单看 free：macOS 上 `os.freemem()` 只算 Pages free（常常只有百来 MB），
 * 未使用的内存大多在 inactive 队列里仍可立即回收；Linux 用 MemAvailable。
 */
export const availableMemoryBytes = (): number => {
  try {
    if (platform() === "darwin") {
      const estimated = darwinAvailableMemoryBytes();
      if (estimated !== undefined) return estimated;
    } else if (platform() === "linux") {
      const info = readFileSync("/proc/meminfo", "utf8");
      const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(info);
      if (match) return Number(match[1]) * 1024;
    }
  } catch {
    // 回退到 os.freemem()
  }
  return freemem();
};

export interface FrameTarget {
  seek(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
  screenshot(): Promise<Buffer>;
  /** 可选：页面自报不稳定（例如截图重试 micro-nudge 过虚拟时间）；双页时触发回退 */
  stabilityIssue?(): string | undefined;
}

export interface FrameSchedulerOptions {
  /** 1 个 = 串行；2 个 = 双页交错 */
  pages: readonly FrameTarget[];
  totalFrames: number;
  fps: number;
  /** 按帧号递增调用，同一帧只会出现一次 */
  write(frame: number, image: Buffer): Promise<void>;
  signal?: AbortSignal;
  /** 每写入一帧回调一次（播进度 / 喂看门狗） */
  touch?: () => void;
  /** 双页一致性抽检帧：这些帧两个页面都截图并比较 */
  verifyFrames?: readonly number[];
  /** 抽检帧的比较方式；默认逐字节相等（真 Chrome 后端可注入容差比较器过滤栅格化噪声） */
  imagesMatch?: (a: Buffer, b: Buffer) => boolean | Promise<boolean>;
  bufferFrames?: number;
  bufferBytes?: number;
}

export interface FrameSchedulerStats {
  frames: number;
  workers: number;
  /** 各页面累计（双页时大于墙钟，不能与墙钟相加） */
  pageMs: number;
  seekMs: number;
  advanceMs: number;
  shotMs: number;
  writeMs: number;
  shotCount: number;
  shotAvgMs: number;
  shotP50Ms: number;
  shotP95Ms: number;
  shotMaxMs: number;
  /** 有序缓冲峰值：帧数与字节数（验证背压上限） */
  peakBufferedFrames: number;
  peakBufferedBytes: number;
  /** 抽检中字节不同但经容差比较判定为一致（可忽略栅格化差异）的帧数 */
  toleratedDiffs: number;
}

/** 双页对同一时刻画出不同画面：交给上层回退串行，不是致命错误。 */
export class FrameMismatchError extends Error {
  readonly frames: number[];

  constructor(frames: number[]) {
    super(`双页画面不一致（第 ${frames.slice(0, 5).join("、")} 帧），已改用兼容模式重渲染`);
    this.name = "FrameMismatchError";
    this.frames = frames;
  }
}

export type WorkersChoice = { workers: 1 | 2; reason?: string };

/** 同一进程内已有双页导出：新任务让路，避免两个导出互相抢 CPU。 */
let parallelInFlight = 0;

export const parallelInFlightCount = (): number => parallelInFlight;

/**
 * 是否开双页。`FF_RENDER_WORKERS=1|2` 直接指定；`auto`（默认）按帧数、并行度、
 * 可用内存与「同进程是否已有双页导出」自动决定，其余情况都退回串行并给出原因。
 */
export const chooseWorkers = (
  input: {
    totalFrames: number;
    env?: NodeJS.ProcessEnv;
    parallelism?: number;
    freeMemBytes?: number;
    parallelInFlight?: number;
  } = { totalFrames: 0 },
): WorkersChoice => {
  const env = input.env ?? process.env;
  const requested = (env.FF_RENDER_WORKERS ?? "auto").trim();
  if (requested === "1") return { workers: 1, reason: "FF_RENDER_WORKERS=1" };
  if (requested === "2") return { workers: 2 };
  if (input.totalFrames < MIN_PARALLEL_FRAMES) {
    return { workers: 1, reason: `视频只有 ${input.totalFrames} 帧（少于 ${MIN_PARALLEL_FRAMES} 帧）` };
  }
  const parallelism = input.parallelism ?? availableParallelism();
  if (parallelism < MIN_PARALLELISM) return { workers: 1, reason: `可用并行度 ${parallelism} 不足 ${MIN_PARALLELISM}` };
  const freeMem = input.freeMemBytes ?? availableMemoryBytes();
  if (freeMem < MIN_FREE_MEM_BYTES) return { workers: 1, reason: "可用内存不足 2 GiB" };
  const inFlight = input.parallelInFlight ?? parallelInFlight;
  if (inFlight > 0) return { workers: 1, reason: "同一进程已有双页导出在进行" };
  return { workers: 2 };
};

export const enterParallel = (): void => {
  parallelInFlight += 1;
};

export const leaveParallel = (): void => {
  parallelInFlight = Math.max(0, parallelInFlight - 1);
};

/**
 * 双页抽检点：首帧、25%、50%、75%、末帧与每个场景切换首帧（去重后按帧号排序）。
 * 场景切换首帧由 `sceneStartMs` 给出：第 n 帧对应 `n / fps` 秒。
 */
export const consistencyCheckpoints = (
  totalFrames: number,
  options: { fps?: number; sceneStartMs?: readonly number[] } = {},
): number[] => {
  if (totalFrames <= 1) return [0];
  const last = totalFrames - 1;
  const fps = options.fps ?? 30;
  const points = new Set<number>([0, Math.round(last * 0.25), Math.round(last * 0.5), Math.round(last * 0.75), last]);
  for (const startMs of options.sceneStartMs ?? []) {
    if (!Number.isFinite(startMs) || startMs <= 0) continue;
    const frame = Math.ceil((startMs * fps) / 1000);
    points.add(Math.min(last, Math.max(0, frame)));
  }
  return [...points].sort((a, b) => a - b);
};

/**
 * 出帧主循环。所有页面共用一个有序缓冲：先算出来的帧先等着，轮到自己再写。
 *
 * 背压只挡「领先页面」：负责下一个必需帧的页面永远允许写入缓冲，
 * 否则两页都在等对方的时候缓冲区会锁死。
 */
export const renderFrames = async (options: FrameSchedulerOptions): Promise<FrameSchedulerStats> => {
  const { totalFrames, fps } = options;
  const workers = Math.max(1, Math.min(options.pages.length, totalFrames));
  const step = 1000 / fps;
  const maxFrames = Math.max(1, options.bufferFrames ?? DEFAULT_BUFFER_FRAMES);
  const maxBytes = Math.max(1, options.bufferBytes ?? DEFAULT_BUFFER_BYTES);
  // 只有一个页面时没有可比对的对象，抽检自然关掉
  const verify = new Set(workers > 1 ? (options.verifyFrames ?? []) : []);

  const seekSamples = new TimingSamples();
  const shotSamples = new TimingSamples();
  let advanceMs = 0;
  let writeMs = 0;
  let pageMs = 0;

  const pending = new Map<number, Buffer>();
  const verifications = new Map<number, Buffer[]>();
  const mismatched: number[] = [];
  let toleratedDiffs = 0;
  let bufferedBytes = 0;
  let peakBufferedFrames = 0;
  let peakBufferedBytes = 0;
  let nextFrame = 0;
  let failure: unknown;
  /** 给「下一个必需帧」留一个槽位，这样 pending 的帧数严格不超过 maxFrames */
  const bufferFrameLimit = Math.max(1, maxFrames - 1);
  /** 所有等待者（flush + 每个页面）都重新检查自己的条件，避免丢失唤醒 */
  let waiters: Array<() => void> = [];

  const notifyAll = (): void => {
    const current = waiters;
    waiters = [];
    for (const wake of current) wake();
  };
  const waitSignal = (): Promise<void> =>
    new Promise<void>((resolve) => {
      waiters.push(resolve);
    });

  const checkAbort = (): void => {
    if (options.signal?.aborted) throw new Error("导出已取消");
  };

  /** 同一抽检帧的两次截图必须一致；不一致就记下来，交给上层回退。 */
  const recordVerification = async (frame: number, image: Buffer): Promise<void> => {
    const list = verifications.get(frame) ?? [];
    list.push(image);
    verifications.set(frame, list);
    if (list.length < workers) return;
    const first = list[0] as Buffer;
    for (let index = 1; index < list.length; index += 1) {
      const other = list[index] as Buffer;
      let match = first.equals(other);
      try {
        if (!match && options.imagesMatch !== undefined) {
          match = await options.imagesMatch(first, other);
          if (match) toleratedDiffs += 1;
        }
      } catch {
        match = false;
      }
      if (!match) {
        mismatched.push(frame);
        failure ??= new FrameMismatchError(mismatched);
        notifyAll();
        return;
      }
    }
  };

  const flush = async (): Promise<void> => {
    try {
      while (nextFrame < totalFrames) {
        checkAbort();
        const image = pending.get(nextFrame);
        if (image === undefined) {
          if (failure !== undefined) throw failure;
          await waitSignal();
          continue;
        }
        pending.delete(nextFrame);
        bufferedBytes -= image.length;
        const startedAt = Date.now();
        await options.write(nextFrame, image);
        writeMs += Date.now() - startedAt;
        options.touch?.();
        nextFrame += 1;
        // 腾出空间后唤醒被背压挡住的页面
        notifyAll();
      }
    } catch (error) {
      failure ??= error;
      notifyAll();
      throw error;
    }
  };

  const produce = async (page: FrameTarget, workerIndex: number): Promise<void> => {
    const startedAt = Date.now();
    try {
      for (let frame = 0; frame < totalFrames; frame += 1) {
        checkAbort();
        if (failure !== undefined) throw failure;
        const owns = frame % workers === workerIndex;
        const sampled = verify.has(frame);
        // 两个页面都按原逐帧顺序 seek：页面自定义时间轴 / 计时器状态不能因为「不是自己的帧」分叉
        const seekStartedAt = Date.now();
        await page.seek(frame * step);
        seekSamples.add(Date.now() - seekStartedAt);
        if (owns || sampled) {
          const shotStartedAt = Date.now();
          const image = await page.screenshot();
          shotSamples.add(Date.now() - shotStartedAt);
          // 双页时任何一页截图重试过（推进了虚拟时间）都不再继续：交给上层回退串行
          if (workers > 1) {
            const issue = page.stabilityIssue?.();
            if (issue !== undefined) throw new Error(issue);
          }
          if (sampled) await recordVerification(frame, image);
          if (failure !== undefined) throw failure;
          if (owns && failure === undefined) {
            // 背压：领先页面到线就停；但下一个必需帧永远允许写入，避免互相等死。
            // 字节上限允许「必需帧」最多超出单帧大小（否则可能锁死）。
            while (
              frame !== nextFrame &&
              (pending.size >= bufferFrameLimit || bufferedBytes + image.length > maxBytes)
            ) {
              if (failure !== undefined) throw failure;
              checkAbort();
              await waitSignal();
            }
            if (failure !== undefined) throw failure;
            pending.set(frame, image);
            bufferedBytes += image.length;
            peakBufferedFrames = Math.max(peakBufferedFrames, pending.size);
            peakBufferedBytes = Math.max(peakBufferedBytes, bufferedBytes);
            notifyAll();
          }
        }
        // 每个页面都要走完整的虚拟时间，否则计时器状态会和串行结果分叉
        if (frame < totalFrames - 1) {
          const advanceStartedAt = Date.now();
          await page.advance(step);
          advanceMs += Date.now() - advanceStartedAt;
        }
      }
    } catch (error) {
      failure ??= error;
      notifyAll();
      throw error;
    } finally {
      pageMs += Date.now() - startedAt;
    }
  };

  const onAbort = (): void => notifyAll();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let results: PromiseSettledResult<void>[];
  try {
    results = await Promise.allSettled([
      flush(),
      ...options.pages.slice(0, workers).map((page, index) => produce(page, index)),
    ]);
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (rejected) throw rejected.reason;

  const summary = shotSamples.summary();
  return {
    frames: totalFrames,
    workers,
    pageMs: Math.round(pageMs),
    seekMs: Math.round(seekSamples.totalMs),
    advanceMs: Math.round(advanceMs),
    shotMs: Math.round(shotSamples.totalMs),
    writeMs: Math.round(writeMs),
    shotCount: summary.count,
    shotAvgMs: summary.avgMs,
    shotP50Ms: summary.p50Ms,
    shotP95Ms: summary.p95Ms,
    shotMaxMs: summary.maxMs,
    peakBufferedFrames,
    peakBufferedBytes,
    toleratedDiffs,
  };
};
