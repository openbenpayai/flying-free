/**
 * HTML → MP4 导出编排（render-design-v0 §7）。
 *
 * 流程：依赖预检 → 打开页面（冻结虚拟时间）→ 定时长 → 逐帧截图写进 ffmpeg 管道 → ffprobe 实测 → 原子改名。
 * UI 导出与模型的 `render_video` 工具都调这一个函数，区别只在谁播进度、谁能取消。
 *
 * v0 的范围：单 page 串行出帧（设计稿的"多 page 并行 + 有序缓冲"留到后面）；不做 `build_page` 重建；
 * 时长来源见 `planDuration`；页面实现了 `window.__ff.meta.audio` 时才混音。
 */
import { existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInside } from "../shared/path-guard.ts";
import { PAGE_FILE, defaultVideoFile } from "../artifacts.ts";
import { ChromePage, type PageInfo, type PageTimingBreakdown } from "./chrome.ts";
import { preflight, type RenderDeps } from "./deps.ts";
import { probe, startEncoder, type AudioSpec, type Encoder, type ProbeResult } from "./ffmpeg.ts";
import { createJpegMatcher } from "./image-compare.ts";
import { type RenderDiagnostics } from "./metrics.ts";
import {
  chooseWorkers,
  consistencyCheckpoints,
  enterParallel,
  leaveParallel,
  renderFrames,
  type FrameSchedulerStats,
  type WorkersChoice,
} from "./schedule.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";

export const EXPORT_FPS = 30;
export const DEFAULT_DURATION_MS = 5_000;
export const MAX_DURATION_MS = 300_000;
const ANIMATION_TAIL_MS = 500;
const IDLE_TIMEOUT_MS = 90_000;

export type Canvas = "16:9" | "9:16" | "1:1" | "4:5";
export const CANVAS_PRESETS: Record<Canvas, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};
export const isCanvas = (value: unknown): value is Canvas => typeof value === "string" && value in CANVAS_PRESETS;

export type ExportPhase = "preflight" | "render" | "encode" | "probe";
export interface ExportProgress {
  phase: ExportPhase;
  done: number;
  total: number;
  text: string;
}

export type DurationSource = "ff" | "data-duration" | "animations" | "default";

export type TechnicalCheckStatus = "pass" | "warning" | "fail";

export interface TechnicalCheckItem {
  id: string;
  status: TechnicalCheckStatus;
  message: string;
}

export interface TechnicalCheck {
  status: TechnicalCheckStatus;
  video: {
    width: number;
    height: number;
    fps: number;
    durationMs: number;
    codec: string;
  };
  audio: {
    present: boolean;
    codec?: string;
    sampleRateHz?: number;
    channels?: number;
  };
  checks: TechnicalCheckItem[];
}

/** 导出分阶段耗时（毫秒）：总耗时 = 各阶段之和的近似值。 */
export interface ExportTimings {
  openMs: number;
  renderMs: number;
  encodeMs: number;
  probeMs: number;
  /** 诊断数据（P0 起新增，全部可选）：旧消费者按不到就当没有 */
  diagnostics?: RenderDiagnostics;
}

export interface ExportResult {
  /** 项目内相对路径 */
  mp4: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  totalFrames: number;
  bytes: number;
  durationSource: DurationSource;
  warnings: string[];
  elapsedMs: number;
  /** 分阶段耗时：定位慢在哪一步（打开页面 / 逐帧渲染 / 编码 / 核对） */
  timings?: ExportTimings;
  /** 导出开始时捕获的完整依赖指纹；成片与质量记录以此关联版本 */
  fingerprint: string;
  /** ffprobe 实测的技术检查：分辨率、帧率、时长与音轨 */
  technicalCheck: TechnicalCheck;
}

export type ExportErrorCode =
  | "missing_deps"
  | "no_page"
  | "missing_audio"
  | "duration_limit"
  | "render_failed"
  | "encode_failed"
  | "technical_check_failed"
  | "aborted";

export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly hint: string | undefined;

  constructor(code: ExportErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "ExportError";
    this.code = code;
    this.hint = hint;
  }
}

/** 页面驱动：真实现是 `ChromePage`，测试里换假的。 */
export interface PageDriver {
  readonly blockedRequests: string[];
  info(): Promise<PageInfo>;
  /** 把动画时间轴定位到 ms（CSS 动画不跟虚拟时间走，必须显式定位） */
  seek(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
  /** 可选诊断：真 Chrome 给出启动 / 上下文 / 导航 / 截图耗时；测试替身可以不给。 */
  diagnostics?(): PageTimingBreakdown;
  /** 可选：页面自报不稳定（例如截图重试 micro-nudge 过虚拟时间）；双页时触发回退串行。 */
  stabilityIssue?(): string | undefined;
}

export interface RenderBackend {
  open(url: string, viewport: { width: number; height: number }, signal?: AbortSignal): Promise<PageDriver>;
  encode(options: { output: string; fps: number; durationMs: number; audio?: AudioSpec }): Encoder;
  probe(file: string): Promise<ProbeResult>;
  /** 是否支持同时打开第二个独立页面做双页并行（测试替身默认不支持 → 串行） */
  parallel?: boolean;
  /** 双页抽检帧的像素比较（真 Chrome 过滤可忽略的栅格化微差）；省略时逐字节比较 */
  framesMatch?: (a: Buffer, b: Buffer) => boolean | Promise<boolean>;
}

export interface SystemBackendOptions {
  noSandbox?: boolean;
  /** 默认复用同进程的 Chrome 进程（每次任务独立上下文）；false 强制一次性实例 */
  reuse?: boolean;
}

export const systemBackend = (deps: RenderDeps, options: SystemBackendOptions = {}): RenderBackend => ({
  parallel: true,
  framesMatch: createJpegMatcher(deps.ffmpeg),
  open: async (url, viewport, signal) => {
    const open = options.reuse === false ? ChromePage.open : ChromePage.request;
    return open(url, {
      chromePath: deps.chrome,
      width: viewport.width,
      height: viewport.height,
      ...(signal === undefined ? {} : { signal }),
      ...(options.noSandbox === undefined ? {} : { noSandbox: options.noSandbox }),
    });
  },
  encode: (options) => startEncoder({ ffmpeg: deps.ffmpeg, ...options }),
  probe: (file) => probe(deps.ffprobe, file),
});

export const resolveCanvas = (canvas?: Canvas | { width: number; height: number }): { width: number; height: number } => {
  const size = canvas === undefined ? CANVAS_PRESETS["16:9"] : typeof canvas === "string" ? CANVAS_PRESETS[canvas] : canvas;
  const { width, height } = size;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || height < 320 || width > 3840 || height > 3840) {
    throw new ExportError("render_failed", `画幅不合法：${width}×${height}（宽高都要是 320–3840 的整数）`);
  }
  return { width, height };
};

/** 时长：页面协议 → 显式 data-duration-ms → 所有有限动画的最晚结束 + 0.5s → 默认 5s。取整到整帧。 */
export const planDuration = (info: PageInfo, fps = EXPORT_FPS): { durationMs: number; totalFrames: number; source: DurationSource } => {
  const explicit = info.ffMeta?.durationMs && info.ffMeta.durationMs > 0 ? info.ffMeta.durationMs : undefined;
  const attr = info.explicitDurationMs && info.explicitDurationMs > 0 ? info.explicitDurationMs : undefined;
  let raw: number;
  let source: DurationSource;
  if (explicit !== undefined) {
    raw = explicit;
    source = "ff";
  } else if (attr !== undefined) {
    raw = attr;
    source = "data-duration";
  } else if (info.animationEndMs > 0) {
    raw = info.animationEndMs + ANIMATION_TAIL_MS;
    source = "animations";
  } else {
    raw = DEFAULT_DURATION_MS;
    source = "default";
  }
  if (raw > MAX_DURATION_MS) {
    throw new ExportError(
      "duration_limit",
      `作品时长 ${Math.round(raw / 1000)} 秒超过 ${MAX_DURATION_MS / 1000} 秒（5 分钟）导出上限；不会截断，请拆分作品或缩短分幕。`,
    );
  }
  const clamped = Math.max(raw, 1000);
  const totalFrames = Math.max(1, Math.ceil((clamped * fps) / 1000));
  return { durationMs: Math.round((totalFrames * 1000) / fps), totalFrames, source };
};

/**
 * 双页启动后的一致性校验：画幅、帧数、时长必须完全一致。
 * 不一致就不该并行——那等于把两条不同的时间轴混进同一条成片。
 */
export const timelineMismatch = (a: PageInfo, b: PageInfo, fps: number): string | undefined => {
  const sizeOf = (info: PageInfo): string => `${info.ffMeta?.width ?? 0}×${info.ffMeta?.height ?? 0}`;
  if (sizeOf(a) !== sizeOf(b)) return `画幅 ${sizeOf(a)} 与 ${sizeOf(b)} 不一致`;
  const planA = planDuration(a, fps);
  const planB = planDuration(b, fps);
  if (planA.totalFrames !== planB.totalFrames) return `帧数 ${planA.totalFrames} 与 ${planB.totalFrames} 不一致`;
  if (planA.durationMs !== planB.durationMs) return `时长 ${planA.durationMs}ms 与 ${planB.durationMs}ms 不一致`;
  if (planA.source !== planB.source) return `时长来源 ${planA.source} 与 ${planB.source} 不一致`;
  return undefined;
};

export interface TechnicalCheckInput {
  expectedWidth: number;
  expectedHeight: number;
  expectedFps: number;
  expectedDurationMs: number;
  hasDeclaredAudio: boolean;
  measured: ProbeResult;
}

export const buildTechnicalCheck = (input: TechnicalCheckInput): TechnicalCheck => {
  const { measured } = input;
  const checks: TechnicalCheckItem[] = [];
  const fps = Math.round(measured.fps * 1000) / 1000;
  const resolutionOk = measured.width === input.expectedWidth && measured.height === input.expectedHeight;
  checks.push({
    id: "video-resolution",
    status: resolutionOk ? "pass" : "fail",
    message: resolutionOk
      ? `分辨率 ${measured.width}×${measured.height}（${measured.codec}）`
      : `成片分辨率 ${measured.width}×${measured.height} 与目标 ${input.expectedWidth}×${input.expectedHeight} 不一致`,
  });
  if (measured.fps <= 0) {
    checks.push({ id: "video-fps", status: "fail", message: "未能从成片读取帧率" });
  } else {
    const fpsMismatch = Math.abs(measured.fps - input.expectedFps) / input.expectedFps > 0.01;
    checks.push({
      id: "video-fps",
      status: fpsMismatch ? "fail" : "pass",
      message: fpsMismatch
        ? `成片帧率 ${fps} fps 与目标 ${input.expectedFps} fps 不一致`
        : `帧率 ${fps} fps`,
    });
  }
  if (measured.durationMs <= 0) {
    checks.push({ id: "video-duration", status: "fail", message: "成片时长为 0 或无法读取" });
  } else {
    const tolerance = Math.max(100, input.expectedDurationMs * 0.02);
    const durationMismatch = Math.abs(measured.durationMs - input.expectedDurationMs) > tolerance;
    checks.push({
      id: "video-duration",
      status: durationMismatch ? "warning" : "pass",
      message: durationMismatch
        ? `成片时长 ${(measured.durationMs / 1000).toFixed(2)}s 与计划 ${(input.expectedDurationMs / 1000).toFixed(2)}s 不一致`
        : `时长 ${(measured.durationMs / 1000).toFixed(2)}s`,
    });
  }
  const { audio } = measured;
  if (!input.hasDeclaredAudio && !audio.present) {
    checks.push({ id: "audio-track", status: "pass", message: "页面未声明音频，成片无音轨" });
  } else if (!input.hasDeclaredAudio && audio.present) {
    checks.push({
      id: "audio-track",
      status: "warning",
      message: `页面未声明音频，但成片包含${audio.codec ?? "未知编码"}音轨`,
    });
  } else if (input.hasDeclaredAudio && !audio.present) {
    checks.push({ id: "audio-track", status: "fail", message: "页面声明了音频，但成片没有音轨" });
  } else {
    checks.push({
      id: "audio-track",
      status: "pass",
      message: `成片包含音频（${audio.codec ?? "未知编码"}${audio.channels ? `，${audio.channels} 声道` : ""}）`,
    });
  }
  if (audio.present) {
    const sampleRate = audio.sampleRateHz ?? 0;
    checks.push({
      id: "audio-sample-rate",
      status: sampleRate === 48000 ? "pass" : "warning",
      message:
        sampleRate === 48000
          ? "音频采样率 48000 Hz"
          : `音频采样率 ${sampleRate > 0 ? `${sampleRate} Hz` : "未知"}，不是预期的 48000 Hz`,
    });
  }
  const status: TechnicalCheckStatus = checks.some((check) => check.status === "fail")
    ? "fail"
    : checks.some((check) => check.status === "warning")
      ? "warning"
      : "pass";
  return {
    status,
    video: {
      width: measured.width,
      height: measured.height,
      fps,
      durationMs: measured.durationMs,
      codec: measured.codec,
    },
    audio: audio.present
      ? {
          present: true,
          codec: audio.codec ?? "unknown",
          sampleRateHz: audio.sampleRateHz ?? 0,
          channels: audio.channels ?? 0,
        }
      : { present: false },
    checks,
  };
};

export interface ExportOptions {
  projectDir: string;
  /** 入口页面，默认 `page.html` */
  entry?: string;
  /** 输出，项目内相对路径；默认按项目标题命名（如 `年度报告.mp4`） */
  output?: string;
  canvas?: Canvas | { width: number; height: number };
  fps?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  /** 测试用：换掉 Chrome / ffmpeg */
  backend?: RenderBackend;
}

export const exportVideo = async (options: ExportOptions): Promise<ExportResult> => {
  const startedAt = Date.now();
  const timings: ExportTimings = { openMs: 0, renderMs: 0, encodeMs: 0, probeMs: 0 };
  const fps = options.fps ?? EXPORT_FPS;
  // 在打开页面之前锁定依赖版本：导出期间继续改稿不会污染这份成片的版本关联。
  const projectFingerprint = await calculateProjectFingerprint(options.projectDir);

  // 看门狗：超过 IDLE_TIMEOUT_MS 没有任何进展就中止（Chrome / ffmpeg 卡死时不能无限等）
  const watchdog = new AbortController();
  let idleTimer = setTimeout(() => watchdog.abort(), IDLE_TIMEOUT_MS);
  const touch = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => watchdog.abort(), IDLE_TIMEOUT_MS);
  };
  const signal = options.signal ? AbortSignal.any([options.signal, watchdog.signal]) : watchdog.signal;
  const timedOut = (): boolean => watchdog.signal.aborted && options.signal?.aborted !== true;
  const report = (phase: ExportPhase, done: number, total: number, text: string): void => {
    touch();
    options.onProgress?.({ phase, done, total, text });
  };
  // 进入主 try 之前的提前失败也要清掉看门狗：否则 90 秒定时器会拖住长驻进程（如 MCP Server）
  function bail(error: unknown): never {
    clearTimeout(idleTimer);
    throw error;
  }

  let backend = options.backend;
  if (!backend) {
    const result = preflight();
    if (!result.ok || !result.deps) {
      bail(
        new ExportError(
          "missing_deps",
          `导出需要的外部依赖缺失：${result.missing.map((item) => item.name).join("、")}`,
          result.missing.map((item) => `${item.name}：${item.hint}`).join("\n"),
        ),
      );
    }
    backend = systemBackend(result.deps, { noSandbox: process.env.FF_CHROME_NO_SANDBOX === "1" });
  }

  const entry = options.entry ?? PAGE_FILE;
  const entryPath = join(options.projectDir, entry);
  if (!existsSync(entryPath)) {
    bail(new ExportError("no_page", `项目里还没有 ${entry}，先让 agent 生成页面再导出。`));
  }
  const { output, outputPath } = await (async (): Promise<{ output: string; outputPath: string }> => {
    const resolvedOutput = options.output ?? (await defaultVideoFile(options.projectDir));
    const resolvedPath = await resolveInside(options.projectDir, resolvedOutput);
    return { output: resolvedOutput, outputPath: resolvedPath };
  })().catch((error: unknown) => bail(error));
  const url = pathToFileURL(entryPath).href;

  report("preflight", 0, 0, "打开页面…");
  let viewport = resolveCanvas(options.canvas);
  let page: PageDriver | undefined;
  let encoder: Encoder | undefined;
  // 出错时按阶段归类：帧循环里失败是渲染问题，finish 之后是编码问题
  let stage: "open" | "render" | "encode" | "probe" = "open";
  const temporary = join(options.projectDir, `.export-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.mp4`);

  try {
    page = await backend.open(url, viewport, signal);
    touch();
    let info = await page.info();
    // 页面自己声明了画布（window.__ff.meta）且调用方没指定画幅：按页面的来
    const declared = { width: info.ffMeta?.width, height: info.ffMeta?.height };
    if (options.canvas === undefined && declared.width && declared.height) {
      const next = resolveCanvas({ width: declared.width, height: declared.height });
      if (next.width !== viewport.width || next.height !== viewport.height) {
        await page.close();
        viewport = next;
        page = await backend.open(url, viewport, signal);
        touch();
        info = await page.info();
      }
    }

    const plan = planDuration(info, fps);
    let audio: AudioSpec | undefined;
    const meta = info.ffMeta?.audio;
    if (meta && ((meta.voice?.length ?? 0) > 0 || meta.music || (meta.sounds?.length ?? 0) > 0)) {
      const voice = await Promise.all(
        (meta.voice ?? []).map(async (track) => {
          const path = await resolveInside(options.projectDir, track.path);
          if (!existsSync(path)) throw new ExportError("missing_audio", `配音文件不存在：${track.path}`);
          return {
            path,
            startMs: track.startMs,
            ...(track.durationMs === undefined ? {} : { durationMs: track.durationMs }),
            ...(track.gainDb === undefined ? {} : { gainDb: track.gainDb }),
            ...(track.fadeInMs === undefined ? {} : { fadeInMs: track.fadeInMs }),
            ...(track.fadeOutMs === undefined ? {} : { fadeOutMs: track.fadeOutMs }),
          };
        }),
      );
      let music: AudioSpec["music"];
      if (meta.music) {
        const path = await resolveInside(options.projectDir, meta.music.path);
        if (!existsSync(path)) throw new ExportError("missing_audio", `配乐文件不存在：${meta.music.path}`);
        music = {
          path,
          gainDb: meta.music.gainDb ?? -18,
          ...(meta.music.duckDb === undefined ? {} : { duckDb: meta.music.duckDb }),
          ...(meta.music.fadeInMs === undefined ? {} : { fadeInMs: meta.music.fadeInMs }),
          ...(meta.music.fadeOutMs === undefined ? {} : { fadeOutMs: meta.music.fadeOutMs }),
        };
      }
      const sounds = await Promise.all(
        (meta.sounds ?? []).map(async (track) => {
          const path = await resolveInside(options.projectDir, track.path);
          if (!existsSync(path)) throw new ExportError("missing_audio", `音效文件不存在：${track.path}`);
          return {
            path,
            startMs: track.startMs,
            ...(track.durationMs === undefined ? {} : { durationMs: track.durationMs }),
            ...(track.gainDb === undefined ? {} : { gainDb: track.gainDb }),
            ...(track.fadeInMs === undefined ? {} : { fadeInMs: track.fadeInMs }),
            ...(track.fadeOutMs === undefined ? {} : { fadeOutMs: track.fadeOutMs }),
          };
        }),
      );
      audio = {
        voice,
        ...(music === undefined ? {} : { music }),
        ...(sounds.length === 0 ? {} : { sounds }),
      };
    }

    timings.openMs = Date.now() - startedAt;
    stage = "render";
    const renderStartedAt = Date.now();
    // 只对声明支持并行的后端启用双页；测试替身不声明时永远按原来的串行路径走
    const choice: WorkersChoice =
      backend.parallel === true
        ? chooseWorkers({ totalFrames: plan.totalFrames })
        : { workers: 1, reason: "后端不支持双页并行" };
    let workers: 1 | 2 = choice.workers;
    const serialReason = choice.reason;
    let fallbackReason: string | undefined;
    let renderedShots = 0;
    let progressFloor = 0;
    let encodeFailed = false;
    const sceneStartMs = (info.scenes ?? []).map((scene) => scene.startMs).filter((ms) => ms > 0);
    const verifyFrames = consistencyCheckpoints(plan.totalFrames, { fps, sceneStartMs });

    const newEncoder = (): Encoder =>
      backend.encode({ output: temporary, fps, durationMs: plan.durationMs, ...(audio === undefined ? {} : { audio }) });

    /**
     * 跑一遍出帧。双页时第二个页面是独立上下文，结束后立即释放。
     * 出帧顺序、编码器写入和串行完全一致：双页只影响谁截图，不影响谁先写。
     */
    const renderPass = async (count: 1 | 2): Promise<FrameSchedulerStats> => {
      const extra: PageDriver[] = [];
      if (count === 2) {
        const second = await backend.open(url, viewport, signal);
        extra.push(second);
        let mismatch: string | undefined;
        try {
          mismatch = timelineMismatch(info, await second.info(), fps);
        } catch (error) {
          await second.close().catch(() => undefined);
          throw error;
        }
        if (mismatch !== undefined) {
          await second.close().catch(() => undefined);
          throw new Error(`双页时间轴不一致：${mismatch}`);
        }
      }
      const parallel = count === 2;
      if (parallel) enterParallel();
      try {
        return await renderFrames({
          pages: [page as PageDriver, ...extra],
          totalFrames: plan.totalFrames,
          fps,
          ...(signal === undefined ? {} : { signal }),
          ...(parallel ? { verifyFrames } : {}),
          ...(backend.framesMatch === undefined ? {} : { imagesMatch: backend.framesMatch }),
          touch,
          write: async (_frame, image) => {
            try {
              await (encoder as Encoder).write(image);
            } catch (error) {
              encodeFailed = true;
              throw error;
            }
            renderedShots += 1;
            const done = Math.min(plan.totalFrames, Math.max(progressFloor, renderedShots));
            report("render", done, plan.totalFrames, `渲染 ${done} / ${plan.totalFrames} 帧`);
          },
        });
      } finally {
        if (parallel) leaveParallel();
        await Promise.all(extra.map((driver) => driver.close().catch(() => undefined)));
      }
    };

    encoder = newEncoder();
    let stats: FrameSchedulerStats;
    try {
      stats = await renderPass(workers);
    } catch (error) {
      const cancelled = options.signal?.aborted === true || timedOut();
      // 取消、编码错误、本来就是串行：都不重试（编码错误重试只会再错一次）
      if (workers === 1 || cancelled || encodeFailed) throw error;
      // 双页失败（画面不一致 / 页面崩溃 / 抽检异常）：整段改用兼容模式串行重渲一次
      fallbackReason = error instanceof Error ? error.message : String(error);
      encoder.kill();
      await rm(temporary, { force: true }).catch(() => undefined);
      await page?.close().catch(() => undefined);
      // 回退重新打开作品前复核指纹：防止把两个版本混进同一条时间轴
      const recheck = await calculateProjectFingerprint(options.projectDir);
      if (recheck.fingerprint !== projectFingerprint.fingerprint) {
        throw new ExportError("render_failed", "作品在导出期间被修改，已停止回退渲染；请重新导出。");
      }
      workers = 1;
      progressFloor = Math.max(progressFloor, renderedShots);
      renderedShots = 0;
      page = await backend.open(url, viewport, signal);
      touch();
      encoder = newEncoder();
      report("render", progressFloor, plan.totalFrames, "正在使用兼容模式重新渲染…");
      stats = await renderPass(1);
    }

    timings.renderMs = Date.now() - renderStartedAt;
    const pageTiming = page?.diagnostics?.();
    const shotRetries = pageTiming?.shots.retries ?? 0;
    timings.diagnostics = {
      ...(pageTiming === undefined
        ? {}
        : {
            browser: {
              model: pageTiming.model,
              launchMs: pageTiming.launchMs,
              contextMs: pageTiming.contextMs,
              prepareMs: pageTiming.prepareMs,
            },
          }),
      frames: {
        frames: stats.frames,
        seekMs: stats.seekMs,
        advanceMs: stats.advanceMs,
        shotMs: stats.shotMs,
        writeMs: stats.writeMs,
        shotAvgMs: stats.shotAvgMs,
        shotP50Ms: stats.shotP50Ms,
        shotP95Ms: stats.shotP95Ms,
        shotMaxMs: stats.shotMaxMs,
        retries: shotRetries,
        ...(pageTiming === undefined ? {} : { shotCdpMs: pageTiming.shots.cdpMs, shotDecodeMs: pageTiming.shots.decodeMs }),
        fps: timings.renderMs > 0 ? Math.round((stats.frames / (timings.renderMs / 1000)) * 100) / 100 : 0,
      },
      parallel: {
        workers: stats.workers,
        wallMs: timings.renderMs,
        pageMs: stats.pageMs,
        ...(serialReason === undefined ? {} : { serialReason }),
        ...(fallbackReason === undefined ? {} : { fallback: fallbackReason }),
        ...(stats.workers > 1 ? { verifiedCheckpoints: verifyFrames.length, toleratedDiffs: stats.toleratedDiffs } : {}),
      },
    };
    report("encode", plan.totalFrames, plan.totalFrames, "编码中…");
    stage = "encode";
    const encodeStartedAt = Date.now();
    await encoder.finish();
    timings.encodeMs = Date.now() - encodeStartedAt;
    report("probe", 0, 0, "核对成片规格…");
    stage = "probe";
    const probeStartedAt = Date.now();
    const measured = await backend.probe(temporary);
    timings.probeMs = Date.now() - probeStartedAt;
    const technicalCheck = buildTechnicalCheck({
      expectedWidth: viewport.width,
      expectedHeight: viewport.height,
      expectedFps: fps,
      expectedDurationMs: plan.durationMs,
      hasDeclaredAudio: audio !== undefined,
      measured,
    });
    if (technicalCheck.status === "fail") {
      const failures = technicalCheck.checks
        .filter((check) => check.status === "fail")
        .map((check) => check.message)
        .join("；");
      throw new ExportError(
        "technical_check_failed",
        `成片技术检查未通过：${failures}`,
        "检查页面画幅 / 帧率设置与音频声明，修复后重新导出。",
      );
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await rename(temporary, outputPath);

    const warnings: string[] = [];
    if (page.blockedRequests.length > 0) {
      warnings.push(`页面引用了 ${page.blockedRequests.length} 个外部地址，导出时已拦截：${page.blockedRequests.slice(0, 3).join("、")}`);
    }
    if (plan.source === "default") warnings.push("页面没有声明时长，也没有有限时长的动画：按默认 5 秒导出。可在 <html data-duration-ms> 上指定。");
    return {
      mp4: output,
      width: measured.width,
      height: measured.height,
      fps: technicalCheck.video.fps > 0 ? technicalCheck.video.fps : fps,
      durationMs: measured.durationMs,
      totalFrames: plan.totalFrames,
      bytes: measured.bytes || (await stat(outputPath)).size,
      durationSource: plan.source,
      warnings,
      elapsedMs: Date.now() - startedAt,
      timings,
      fingerprint: projectFingerprint.fingerprint,
      technicalCheck,
    };
  } catch (error) {
    if (encoder) encoder.kill();
    await rm(temporary, { force: true }).catch(() => undefined);
    if (error instanceof ExportError) throw error;
    if (options.signal?.aborted) throw new ExportError("aborted", "导出已取消");
    if (timedOut()) throw new ExportError("render_failed", `导出超时：${IDLE_TIMEOUT_MS / 1000} 秒内没有任何进展`);
    const message = error instanceof Error ? error.message : String(error);
    throw new ExportError(stage === "encode" || stage === "probe" ? "encode_failed" : "render_failed", message);
  } finally {
    clearTimeout(idleTimer);
    await page?.close().catch(() => undefined);
  }
};
