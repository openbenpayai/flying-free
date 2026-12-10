/**
 * ffmpeg 编码与 ffprobe 实测（render-design-v0 §7.2）。
 * 帧从 stdin 的 image2pipe 进去；一条命令完成编码（+ 有配音 / 配乐时混音），只编码一次。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";

export interface AudioSpec {
  /** 配音轨：项目内绝对路径 + 起始时间 */
  voice: Array<{ path: string; startMs: number }>;
  music?: { path: string; gainDb: number };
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

export const buildFfmpegArgs = (options: EncoderOptions): string[] => {
  const { fps, durationMs, audio } = options;
  const args = ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "pipe:0"];
  const tracks: Array<{ path: string; filter: string }> = [];
  for (const voice of audio?.voice ?? []) {
    tracks.push({ path: voice.path, filter: `adelay=${Math.max(0, Math.round(voice.startMs))}:all=1` });
  }
  if (audio?.music) {
    tracks.push({ path: audio.music.path, filter: `volume=${audio.music.gainDb}dB` });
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
      const timer = setTimeout(() => child.kill(), FINISH_TIMEOUT_MS);
      const { code } = await closed;
      clearTimeout(timer);
      if (code !== 0) throw new Error(`ffmpeg 编码失败（退出码 ${code}）：${tail()}`);
    },
    kill: () => {
      if (!exited) child.kill();
    },
  };
};

export interface ProbeResult {
  width: number;
  height: number;
  durationMs: number;
  bytes: number;
}

/** ffprobe 实测成片规格。 */
export const probe = async (ffprobe: string, file: string): Promise<ProbeResult> => {
  const child = spawn(ffprobe, [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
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
  const parsed = JSON.parse(out) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const stream = parsed.streams?.[0];
  if (!stream?.width || !stream?.height) throw new Error("ffprobe 没有读到视频流");
  const info = await stat(file);
  return {
    width: stream.width,
    height: stream.height,
    durationMs: Math.round(Number(parsed.format?.duration ?? 0) * 1000),
    bytes: info.size,
  };
};
