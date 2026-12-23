import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageInfo } from "./chrome.ts";
import { preflight } from "./deps.ts";
import {
  buildTechnicalCheck,
  CANVAS_PRESETS,
  ExportError,
  exportVideo,
  planDuration,
  resolveCanvas,
  type ExportProgress,
  type PageDriver,
  type RenderBackend,
} from "./export.ts";
import { parseFrameRate, parseProbeOutput, type Encoder, type ProbeResult } from "./ffmpeg.ts";

const project = async (files: Record<string, string> = { "page.html": "<!doctype html>" }): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-export-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
};

interface FakeOptions {
  info?: Partial<PageInfo>;
  blocked?: string[];
  failAt?: number;
  encodeFail?: boolean;
  onFrame?: (frame: number) => void | Promise<void>;
  probe?: (file: string, measured: ProbeResult) => ProbeResult | Promise<ProbeResult>;
}

const fakeBackend = (options: FakeOptions = {}) => {
  const log: string[] = [];
  const frames: Buffer[] = [];
  let opened = 0;
  let closed = 0;
  let killed = 0;
  let finished = 0;
  let clock = 0;
  const viewports: Array<{ width: number; height: number }> = [];
  const encoded = new Map<string, { fps: number; durationMs: number; hasAudio: boolean }>();

  const backend: RenderBackend = {
    open: async (_url, viewport) => {
      opened += 1;
      viewports.push(viewport);
      const driver: PageDriver = {
        blockedRequests: options.blocked ?? [],
        info: async () => ({ animationEndMs: 0, ...options.info }),
        seek: async (ms) => {
          log.push(`seek:${ms}`);
        },
        advance: async (ms) => {
          clock += ms;
          log.push(`advance:${ms}`);
        },
        screenshot: async () => {
          const frame = frames.length;
          await options.onFrame?.(frame);
          if (options.failAt === frame) throw new Error("页面崩了");
          frames.push(Buffer.from(`frame-${frame}@${clock}`));
          return frames[frames.length - 1] as Buffer;
        },
        close: async () => {
          closed += 1;
        },
      };
      return driver;
    },
    encode: ({ output, fps, durationMs, audio }) => {
      log.push(`encode:${fps}:${durationMs}:${audio ? audio.voice.length + (audio.music ? 1 : 0) : 0}`);
      encoded.set(output, { fps, durationMs, hasAudio: audio !== undefined });
      const encoder: Encoder = {
        write: async (frame) => {
          frames[frames.length - 1] = frame;
        },
        finish: async () => {
          finished += 1;
          if (options.encodeFail) throw new Error("ffmpeg 编码失败（退出码 1）：codec not found");
          await writeFile(output, `mp4:${frames.length}`);
        },
        kill: () => {
          killed += 1;
        },
      };
      return encoder;
    },
    probe: async (file): Promise<ProbeResult> => {
      const context = encoded.get(file);
      const viewport = viewports.at(-1) ?? { width: 1920, height: 1080 };
      const frames = Number((await readFile(file, "utf8")).split(":")[1]);
      const measured: ProbeResult = {
        width: viewport.width,
        height: viewport.height,
        codec: "h264",
        fps: context?.fps ?? 30,
        durationMs: context?.durationMs ?? frames * (1000 / 30),
        bytes: 4096,
        audio: context?.hasAudio
          ? { present: true, codec: "aac", sampleRateHz: 48000, channels: 2 }
          : { present: false },
      };
      return options.probe === undefined ? measured : options.probe(file, measured);
    },
  };
  return { backend, log, frames, viewports, counts: () => ({ opened, closed, killed, finished, clock }) };
};

const run = async (options: Parameters<typeof exportVideo>[0]) => exportVideo(options);

/* ───────── 纯函数 ───────── */

test("resolveCanvas：预设 / 自定义 / 越界", () => {
  assert.deepEqual(resolveCanvas("9:16"), { width: 1080, height: 1920 });
  assert.deepEqual(resolveCanvas(), CANVAS_PRESETS["16:9"]);
  assert.deepEqual(resolveCanvas({ width: 800, height: 600 }), { width: 800, height: 600 });
  for (const size of [{ width: 100, height: 1080 }, { width: 1920, height: 5000 }, { width: 1920.5, height: 1080 }]) {
    assert.throws(() => resolveCanvas(size), (error: unknown) => error instanceof ExportError && error.code === "render_failed");
  }
});

test("planDuration：协议 > data-duration > 动画结束 + 0.5s > 默认 5s；取整到整帧；超过 300s 明确报错", () => {
  const of = (info: Partial<PageInfo>) => planDuration({ animationEndMs: 0, ...info });
  assert.deepEqual(of({ ffMeta: { durationMs: 2000 }, explicitDurationMs: 9000, animationEndMs: 8000 }), {
    durationMs: 2000,
    totalFrames: 60,
    source: "ff",
  });
  assert.deepEqual(of({ explicitDurationMs: 1001, animationEndMs: 8000 }), { durationMs: 1033, totalFrames: 31, source: "data-duration" });
  assert.deepEqual(of({ animationEndMs: 2000 }), { durationMs: 2500, totalFrames: 75, source: "animations" });
  assert.deepEqual(of({}), { durationMs: 5000, totalFrames: 150, source: "default" });
  assert.equal(of({ ffMeta: { durationMs: 299_000 } }).durationMs, 299_000);
  assert.throws(
    () => of({ ffMeta: { durationMs: 300_001 } }),
    (error: unknown) => error instanceof ExportError && error.code === "duration_limit",
  );
  assert.equal(of({ explicitDurationMs: 10 }).totalFrames, 30, "低于 1 秒按 1 秒");
});

test("ffprobe 解析：小数帧率、回退帧率、视频 / 音频流与文件大小回退", () => {
  assert.equal(parseFrameRate("30000/1001"), 30000 / 1001);
  assert.equal(parseFrameRate("30"), 30);
  assert.equal(parseFrameRate("0/0"), undefined);
  assert.equal(parseFrameRate("not-a-number"), undefined);

  const parsed = parseProbeOutput(
    JSON.stringify({
      streams: [
        {
          codec_type: "video",
          codec_name: "h264",
          width: 1920,
          height: 1080,
          avg_frame_rate: "0/0",
          r_frame_rate: "24/1",
        },
        { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 },
      ],
      format: { duration: "5.250", size: "0" },
    }),
    9876,
  );
  assert.equal(parsed.fps, 24);
  assert.equal(parsed.durationMs, 5250);
  assert.equal(parsed.bytes, 9876);
  assert.deepEqual(parsed.audio, { present: true, codec: "aac", sampleRateHz: 48000, channels: 2 });
});

test("buildTechnicalCheck：分辨率 / 帧率 / 时长 / 音轨分别给出 pass、warning 与 fail", () => {
  const base: ProbeResult = {
    width: 1920,
    height: 1080,
    codec: "h264",
    fps: 30,
    durationMs: 5000,
    bytes: 1000,
    audio: { present: false },
  };
  const input = {
    expectedWidth: 1920,
    expectedHeight: 1080,
    expectedFps: 30,
    expectedDurationMs: 5000,
    hasDeclaredAudio: false,
    measured: base,
  };

  const pass = buildTechnicalCheck(input);
  assert.equal(pass.status, "pass");
  assert.equal(pass.checks.find((check) => check.id === "audio-track")?.status, "pass");

  const warnings = buildTechnicalCheck({
    ...input,
    expectedDurationMs: 4000,
    measured: {
      ...base,
      durationMs: 5000,
      audio: { present: true, codec: "aac", sampleRateHz: 44100, channels: 2 },
    },
  });
  assert.equal(warnings.status, "warning");
  assert.equal(warnings.checks.find((check) => check.id === "video-duration")?.status, "warning");
  assert.equal(warnings.checks.find((check) => check.id === "audio-track")?.status, "warning");
  assert.equal(warnings.checks.find((check) => check.id === "audio-sample-rate")?.status, "warning");

  const noAudio = buildTechnicalCheck({ ...input, hasDeclaredAudio: true });
  assert.equal(noAudio.status, "fail");
  assert.equal(noAudio.checks.find((check) => check.id === "audio-track")?.status, "fail");

  const badVideo = buildTechnicalCheck({
    ...input,
    measured: { ...base, width: 1280, fps: 0, durationMs: 0 },
  });
  assert.equal(badVideo.status, "fail");
  assert.equal(badVideo.checks.find((check) => check.id === "video-resolution")?.status, "fail");
  assert.equal(badVideo.checks.find((check) => check.id === "video-fps")?.status, "fail");
  assert.equal(badVideo.checks.find((check) => check.id === "video-duration")?.status, "fail");
});

test("preflight：给出缺失项与可执行的安装建议；全在时返回路径", () => {
  const none = preflight({ env: {}, exists: () => false });
  assert.equal(none.ok, false);
  assert.deepEqual(none.missing.map((item) => item.name), ["ffmpeg", "ffprobe", "chrome"]);
  assert.match(none.missing[0]?.hint ?? "", /brew install ffmpeg/);

  const all = preflight({
    env: { FF_FFMPEG_PATH: "/x/ffmpeg", FF_FFPROBE_PATH: "/x/ffprobe", FF_CHROME_PATH: "/x/chrome" },
    exists: (path) => path.startsWith("/x/"),
  });
  assert.equal(all.ok, true);
  assert.deepEqual(all.deps, { ffmpeg: "/x/ffmpeg", ffprobe: "/x/ffprobe", chrome: "/x/chrome" });

  const brew = preflight({ env: {}, exists: (path) => path === "/opt/homebrew/bin/ffmpeg" || path === "/opt/homebrew/bin/ffprobe" });
  assert.deepEqual(brew.missing.map((item) => item.name), ["chrome"]);
});

/* ───────── 编排 ───────── */

test("逐帧：先截当前帧再推进时钟；帧数与时长一致；成片原子改名", async () => {
  const dir = await project();
  const fake = fakeBackend({ info: { ffMeta: { durationMs: 1000 } } });
  const progress: ExportProgress[] = [];
  const result = await run({ projectDir: dir, backend: fake.backend, onProgress: (item) => progress.push(item) });

  assert.equal(result.totalFrames, 30);
  assert.equal(fake.frames.length, 30);
  assert.equal(fake.frames[0]?.toString(), "frame-0@0", "第 0 帧是 t=0");
  assert.ok(Math.abs(Number(fake.frames[29]?.toString().split("@")[1]) - (29 * 1000) / 30) < 1e-6, "第 29 帧是 t = 29/30 秒");
  assert.equal(fake.log.filter((line) => line.startsWith("advance:")).length, 29, "最后一帧之后不再推进");
  assert.equal(await readFile(join(dir, "成片.mp4"), "utf8"), "mp4:30");
  assert.deepEqual(await readdir(dir), ["page.html", "成片.mp4"], "不留临时文件");

  assert.deepEqual(progress.map((item) => item.phase), ["preflight", ...Array.from({ length: 30 }, () => "render"), "encode", "probe"]);
  assert.equal(progress.at(-3)?.done, 30);
  assert.equal(fake.counts().closed, 1);
  assert.equal(fake.counts().killed, 0);
  assert.equal(result.technicalCheck.status, "pass");
  assert.equal(result.technicalCheck.video.width, 1920);
  assert.equal(result.technicalCheck.audio.present, false);
});

test("默认输出按意图命名：brief.json 的 title 优先于 .project.json", async () => {
  const dir = await project({
    "page.html": "<!doctype html>",
    "brief.json": JSON.stringify({ title: "年度报告 · 三个数字" }),
    ".project.json": JSON.stringify({ title: "别的标题" }),
  });
  const fake = fakeBackend({ info: { ffMeta: { durationMs: 1000 } } });
  const result = await run({ projectDir: dir, backend: fake.backend });
  assert.equal(result.mp4, "年度报告 · 三个数字.mp4");
  assert.equal(await readFile(join(dir, "年度报告 · 三个数字.mp4"), "utf8"), "mp4:30");
});

test("画幅：默认 16:9；显式预设；页面声明的画布优先于默认（会重开一次）", async () => {
  const dir = await project();
  const plain = fakeBackend();
  assert.equal((await run({ projectDir: dir, backend: plain.backend })).width, 1920);
  assert.deepEqual(plain.viewports, [{ width: 1920, height: 1080 }]);

  const vertical = fakeBackend();
  await run({ projectDir: dir, backend: vertical.backend, canvas: "9:16" });
  assert.deepEqual(vertical.viewports, [{ width: 1080, height: 1920 }]);

  const declared = fakeBackend({ info: { ffMeta: { width: 1080, height: 1350, durationMs: 1000 } } });
  const result = await run({ projectDir: dir, backend: declared.backend });
  assert.deepEqual(declared.viewports, [{ width: 1920, height: 1080 }, { width: 1080, height: 1350 }]);
  assert.equal(declared.counts().closed, 2);
  assert.equal(result.totalFrames, 30);

  const explicitWins = fakeBackend({ info: { ffMeta: { width: 1080, height: 1350, durationMs: 1000 } } });
  await run({ projectDir: dir, backend: explicitWins.backend, canvas: "1:1" });
  assert.deepEqual(explicitWins.viewports, [{ width: 1080, height: 1080 }]);
});

test("警告：拦截了外部地址；时长是默认值", async () => {
  const dir = await project();
  const fake = fakeBackend({ blocked: ["https://cdn.example.com/font.woff2", "https://a.com/x.js"] });
  const result = await run({ projectDir: dir, backend: fake.backend, fps: 1 });
  assert.equal(result.durationSource, "default");
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0] ?? "", /2 个外部地址.*cdn\.example\.com/);
  assert.match(result.warnings[1] ?? "", /默认 5 秒/);
});

test("没有入口页面：no_page，不启动浏览器", async () => {
  const dir = await project({});
  const fake = fakeBackend();
  await assert.rejects(run({ projectDir: dir, backend: fake.backend }), (error: unknown) => error instanceof ExportError && error.code === "no_page");
  assert.equal(fake.counts().opened, 0);
});

test("输出路径越界被拒", async () => {
  const dir = await project();
  const fake = fakeBackend();
  await assert.rejects(run({ projectDir: dir, backend: fake.backend, output: "../outside.mp4" }));
  assert.equal(fake.counts().opened, 0);
});

test("渲染中途失败：结构化错误、关页面、杀 ffmpeg、删临时文件", async () => {
  const dir = await project();
  const fake = fakeBackend({ info: { explicitDurationMs: 1000 }, failAt: 7 });
  await assert.rejects(
    run({ projectDir: dir, backend: fake.backend }),
    (error: unknown) => error instanceof ExportError && error.code === "render_failed" && /页面崩了/.test(error.message),
  );
  assert.equal(fake.counts().closed, 1);
  assert.equal(fake.counts().killed, 1);
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("编码失败：encode_failed，带 ffmpeg 的 stderr", async () => {
  const dir = await project();
  const fake = fakeBackend({ info: { explicitDurationMs: 1000 }, encodeFail: true });
  await assert.rejects(
    run({ projectDir: dir, backend: fake.backend }),
    (error: unknown) => error instanceof ExportError && error.code === "encode_failed" && /codec not found/.test(error.message),
  );
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("技术检查失败：尺寸或帧率不符时拒绝改名、返回结构化错误并清理临时文件", async () => {
  const dir = await project();
  const fake = fakeBackend({
    info: { ffMeta: { durationMs: 1000 } },
    probe: (_file, measured) => ({ ...measured, width: 1280 }),
  });
  await assert.rejects(
    run({ projectDir: dir, backend: fake.backend }),
    (error: unknown) =>
      error instanceof ExportError &&
      error.code === "technical_check_failed" &&
      /分辨率/.test(error.message),
  );
  assert.equal(fake.counts().killed, 1);
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("技术检查失败：声明了音频但成片无音轨时拒绝交付", async () => {
  const dir = await project({ "page.html": "x", "assets/v1.mp3": "a" });
  const fake = fakeBackend({
    info: {
      ffMeta: {
        durationMs: 1000,
        audio: { voice: [{ path: "assets/v1.mp3", startMs: 0 }] },
      },
    },
    probe: (_file, measured) => ({ ...measured, audio: { present: false } }),
  });
  await assert.rejects(
    run({ projectDir: dir, backend: fake.backend }),
    (error: unknown) =>
      error instanceof ExportError &&
      error.code === "technical_check_failed" &&
      /声明了音频/.test(error.message),
  );
  assert.deepEqual((await readdir(dir)).sort(), ["assets", "page.html"]);
  assert.equal((await readdir(dir)).some((name) => name.endsWith(".mp4") || name.startsWith(".export-")), false);
});

test("取消：signal 触发后立刻停，清理干净", async () => {
  const dir = await project();
  const controller = new AbortController();
  const fake = fakeBackend({
    info: { explicitDurationMs: 10_000 },
    onFrame: (frame) => {
      if (frame === 3) controller.abort();
    },
  });
  await assert.rejects(
    run({ projectDir: dir, backend: fake.backend, signal: controller.signal }),
    (error: unknown) => error instanceof ExportError && error.code === "aborted",
  );
  assert.equal(fake.frames.length, 4);
  assert.equal(fake.counts().killed, 1);
  assert.equal(fake.counts().closed, 1);
  assert.deepEqual(await readdir(dir), ["page.html"]);
});

test("音频：__ff.meta.audio 的配音 / 配乐进 ffmpeg；文件缺失报 missing_audio", async () => {
  const dir = await project({ "page.html": "x", "assets/v1.mp3": "a", "assets/music.mp3": "b" });
  const fake = fakeBackend({
    info: {
      ffMeta: {
        durationMs: 1000,
        audio: { voice: [{ sceneId: "s1", path: "assets/v1.mp3", startMs: 300 }], music: { path: "assets/music.mp3", gainDb: -20 } },
      },
    },
  });
  const result = await run({ projectDir: dir, backend: fake.backend });
  assert.equal(result.totalFrames, 30);
  assert.match(fake.log.find((line) => line.startsWith("encode:")) ?? "", /:2$/, "两条音轨");

  const missing = fakeBackend({ info: { ffMeta: { durationMs: 1000, audio: { voice: [{ path: "assets/nope.mp3", startMs: 0 }] } } } });
  await assert.rejects(
    run({ projectDir: dir, backend: missing.backend }),
    (error: unknown) => error instanceof ExportError && error.code === "missing_audio" && /assets\/nope\.mp3/.test(error.message),
  );
  assert.equal(missing.counts().killed, 0, "还没开始编码，不用杀");
});

test("依赖缺失：missing_deps，hint 里是可执行的安装建议", async () => {
  const dir = await project();
  const saved = { ...process.env };
  for (const key of Object.keys(saved)) if (key.startsWith("FF_")) delete process.env[key];
  // 只在"真的一个都找不到"时断言（本机装了 ffmpeg / Chrome 就跳过）
  if (preflight({ fresh: true }).ok) return;
  await assert.rejects(
    run({ projectDir: dir }),
    (error: unknown) => error instanceof ExportError && error.code === "missing_deps" && /安装/.test(error.hint ?? ""),
  );
});
