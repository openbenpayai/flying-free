/**
 * ffmpeg 编码与 ffprobe 实测（render-design-v0 §7.2）。
 * 帧从 stdin 的 image2pipe 进去；一条命令完成编码（+ 有配音 / 配乐时混音），只编码一次。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";

export interface AudioSpec {
  /** 配音轨：项目内绝对路径 + 起始时间 */
  voice: Array<{
    path: string;
    startMs: number;
    durationMs?: number;
    gainDb?: number;
    fadeInMs?: number;
    fadeOutMs?: number;
  }>;
  music?: {
    path: string;
    gainDb: number;
    /** 有旁白时压低多少 dB（负数）；省略不闪避 */
    duckDb?: number;
    fadeInMs?: number;
    fadeOutMs?: number;
  };
  sounds?: Array<{
    path: string;
    startMs: number;
    durationMs?: number;
    gainDb?: number;
    fadeInMs?: number;
    fadeOutMs?: number;
  }>;
}

const FINISH_TIMEOUT_MS = 120_000;

export interface EncoderOptions {
  ffmpeg: string;
  output: string;
  fps: number;
  durationMs: number;
  audio?: AudioSpec;
}

export interface Encoder {
  /** 写一帧；ffmpeg 忙时等背压。 */
  write(frame: Buffer): Promise<void>;
  /** 关 stdin 并等 ffmpeg 退出；非 0 退出码抛错（带 stderr 尾巴）。 */
  finish(): Promise<void>;
  kill(): void;
}

const seconds = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(3);

const dbToLinear = (db: number): number => 10 ** (db / 20);

const fadeFilters = (durationMs: number | undefined, fadeInMs = 0, fadeOutMs = 0): string[] => {
  const filters: string[] = [];
  if (fadeInMs > 0) filters.push(`afade=t=in:st=0:d=${seconds(fadeInMs)}`);
  if (fadeOutMs > 0 && durationMs !== undefined && durationMs > fadeOutMs) {
    filters.push(`afade=t=out:st=${seconds(durationMs - fadeOutMs)}:d=${seconds(fadeOutMs)}`);
  }
  return filters;
};

/** 用旁白区间为配乐生成音量包络，避免引入第二遍混音与 sidechain 复杂度。 */
const musicVolumeFilter = (
  music: NonNullable<AudioSpec["music"]>,
  voice: AudioSpec["voice"],
): string => {
  const base = dbToLinear(music.gainDb);
  const duck = music.duckDb !== undefined && music.duckDb < 0 ? dbToLinear(music.duckDb) : 1;
  const voiced = music.duckDb !== undefined && music.duckDb < 0
    ? voice.filter((track) => track.durationMs !== undefined && track.durationMs > 0)
    : [];
  if (voiced.length === 0) return `volume=volume='${base.toFixed(4)}':eval=frame`;
  const ranges = voiced
    .map((track) => `between(t,${seconds(track.startMs)},${seconds(track.startMs + (track.durationMs ?? 0))})`)
    .join("+");
  return `volume=volume='${base.toFixed(4)}*if(gt(${ranges},0),${duck.toFixed(4)},1)':eval=frame`;
};

export const buildFfmpegArgs = (options: EncoderOptions): string[] => {
  const { fps, durationMs, audio } = options;
  const args = ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "pipe:0"];
  const tracks: Array<{ path: string; filter: string }> = [];
  for (const voice of audio?.voice ?? []) {
    const filters = [
      ...(voice.gainDb === undefined ? [] : [`volume=${voice.gainDb}dB`]),
      ...fadeFilters(voice.durationMs, voice.fadeInMs, voice.fadeOutMs),
      `adelay=${Math.max(0, Math.round(voice.startMs))}:all=1`,
    ];
    tracks.push({ path: voice.path, filter: filters.join(",") });
  }
  for (const sound of audio?.sounds ?? []) {
    const filters = [
      ...(sound.gainDb === undefined ? [] : [`volume=${sound.gainDb}dB`]),
      ...fadeFilters(sound.durationMs, sound.fadeInMs, sound.fadeOutMs),
      `adelay=${Math.max(0, Math.round(sound.startMs))}:all=1`,
    ];
    tracks.push({ path: sound.path, filter: filters.join(",") });
  }
  if (audio?.music) {
    const filters = [
      musicVolumeFilter(audio.music, audio.voice),
      ...(audio.music.fadeInMs && audio.music.fadeInMs > 0 ? [`afade=t=in:st=0:d=${seconds(audio.music.fadeInMs)}`] : []),
      ...(audio.music.fadeOutMs && audio.music.fadeOutMs > 0
        ? [`afade=t=out:st=${seconds(Math.max(0, durationMs - audio.music.fadeOutMs))}:d=${seconds(audio.music.fadeOutMs)}`]
        : []),
    ];
    tracks.push({ path: audio.music.path, filter: filters.join(",") });
  }
  for (const track of tracks) args.push("-i", track.path);
  if (tracks.length > 0) {
    const labels = tracks.map((_, index) => `[${index + 1}:a]${tracks[index]?.filter}[a${index}]`);
    const mix = `${tracks.map((_, index) => `[a${index}]`).join("")}amix=inputs=${tracks.length}:normalize=0:duration=longest,apad,loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.84[aout]`;
    args.push("-filter_complex", `${labels.join(";")};${mix}`, "-map", "0:v", "-map", "[aout]", "-t", (durationMs / 1000).toFixed(3));
  } else {
    args.push("-map", "0:v");
  }
  args.push(
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "18",
    "-pix_fmt", "yuv420p",
    "-r", String(fps),
    ...(tracks.length > 0 ? ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"] : []),
    "-movflags", "+faststart",
    options.output,
  );
  return args;
};

export const startEncoder = (options: EncoderOptions): Encoder => {
  const child: ChildProcess = spawn(options.ffmpeg, buildFfmpegArgs(options), { stdio: ["pipe", "ignore", "pipe"] });
  const stderr: string[] = [];
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString());
    if (stderr.length > 40) stderr.shift();
  });
  let exited: { code: number | null } | undefined;
  const exitInfo = (): { code: number | null } | undefined => exited;
  const closed = new Promise<{ code: number | null }>((resolve) => {
    child.on("close", (code) => {
      exited = { code };
      resolve({ code });
    });
    child.on("error", (error) => {
      exited = { code: null };
      stderr.push(error.message);
      resolve({ code: null });
    });
  });
  // stdin 出错（ffmpeg 已退出）时不能变成未处理的异常
  child.stdin?.on("error", () => undefined);

  const tail = (): string => stderr.join("").trim().slice(-600);
  /**
   * 立刻终止编码进程。不能只发 SIGTERM：ffmpeg 在「从 stdin 管道读帧」时收到 SIGTERM
   * 可能一直卡在阻塞读上不退出（父进程的 stdio 管道也就一直吊着事件循环）。
   * 先关 stdin 再 SIGKILL，确保取消 / 回退时不留进程和管道。
   */
  const terminate = (): void => {
    try {
      child.stdin?.destroy();
    } catch {
      // 已关闭
    }
    try {
      child.kill("SIGKILL");
    } catch {
      // 已退出
    }
  };

  return {
    write: async (frame) => {
      const before = exitInfo();
      if (before) throw new Error(`ffmpeg 已退出（${before.code}）：${tail()}`);
      if (child.stdin?.write(frame)) return;
      // 背压：等 drain；但 ffmpeg 中途退出时不会再有 drain，必须一起等进程结束，否则永远挂住
      await Promise.race([
        new Promise<void>((resolve) => child.stdin?.once("drain", resolve)),
        closed.then(() => undefined),
      ]);
      const after = exitInfo();
      if (after) throw new Error(`ffmpeg 已退出（${after.code}）：${tail()}`);
    },
    finish: async () => {
      child.stdin?.end();
      const timer = setTimeout(terminate, FINISH_TIMEOUT_MS);
      const { code } = await closed;
      clearTimeout(timer);
      if (code !== 0) throw new Error(`ffmpeg 编码失败（退出码 ${code}）：${tail()}`);
    },
    kill: () => {
      if (!exited) terminate();
    },
  };
};

export interface ProbeResult {
  width: number;
  height: number;
  codec: string;
  fps: number;
  durationMs: number;
  bytes: number;
  audio: {
    present: boolean;
    codec?: string;
    sampleRateHz?: number;
    channels?: number;
  };
}

interface RawProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
}

/** 解析 ffprobe 的帧率分数（如 30000/1001）；0/0 或非法值返回 undefined。 */
export const parseFrameRate = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const parts = value.split("/");
  const numerator = Number(parts[0]);
  const denominator = parts.length > 1 ? Number(parts[1]) : 1;
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    return undefined;
  }
  return numerator / denominator;
};

export const parseProbeOutput = (raw: string, fileSize?: number): ProbeResult => {
  const parsed = JSON.parse(raw) as {
    streams?: RawProbeStream[];
    format?: { duration?: string; size?: string };
  };
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video?.width || !video?.height) throw new Error("ffprobe 没有读到视频流");
  const fps = parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate) ?? 0;
  const audioStream = streams.find((stream) => stream.codec_type === "audio");
  const durationSeconds = Number(parsed.format?.duration);
  const durationMs =
    Number.isFinite(durationSeconds) && durationSeconds > 0 ? Math.round(durationSeconds * 1000) : 0;
  const formatSize = Number(parsed.format?.size);
  const bytes = Number.isFinite(formatSize) && formatSize > 0 ? formatSize : fileSize ?? 0;
  const sampleRate = Number(audioStream?.sample_rate);
  const channels = audioStream?.channels;
  return {
    width: video.width,
    height: video.height,
    codec: video.codec_name ?? "unknown",
    fps,
    durationMs,
    bytes,
    audio: audioStream
      ? {
          present: true,
          codec: audioStream.codec_name ?? "unknown",
          sampleRateHz: Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0,
          channels: typeof channels === "number" && channels > 0 ? channels : 0,
        }
      : { present: false },
  };
};

/** ffprobe 实测成片规格。 */
export const probe = async (ffprobe: string, file: string): Promise<ProbeResult> => {
  const child = spawn(ffprobe, [
    "-v", "error",
    "-show_entries",
    "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,sample_rate,channels:format=duration,size",
    "-of", "json",
    file,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => {
    child.on("close", resolve);
    child.on("error", () => resolve(null));
  });
  if (code !== 0) throw new Error(`ffprobe 失败（退出码 ${code}）：${err.trim().slice(-300)}`);
  const info = await stat(file);
  return parseProbeOutput(out, info.size);
};
