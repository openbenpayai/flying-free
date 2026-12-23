/**
 * 旁白合成工作流：默认 Edge TTS，可选 MiniMax / 火山引擎豆包，macOS `say` 作为本地兜底。
 *
 * 每个分句独立输出到 assets/voice-<id>.mp3，并把实测时长、时间轴与合成参数写入
 * assets/narration.json。相同文案与参数默认复用已有文件，只传一个 id 即可单独重做某句。
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { registerGeneratedAssets } from "../assets/manager.ts";
import { detectDeps } from "../render/deps.ts";
import { resolveInside } from "../shared/path-guard.ts";

const execFileAsync = promisify(execFile);

export const VOICE_ENGINES = ["edge", "minimax", "doubao", "say"] as const;
export type VoiceEngine = (typeof VOICE_ENGINES)[number];
export type VoiceFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const DEFAULT_EDGE_VOICE = "zh-CN-YunxiNeural";
export const DEFAULT_MINIMAX_VOICE = "male-qn-jingying";
export const DEFAULT_DOUBAO_VOICE = "zh_male_wennuanahu_moon_bigtts";
export const DEFAULT_SAY_VOICE = "Reed";
export const DEFAULT_RATE = 0.95;
export const DEFAULT_GAP_MS = 120;

export interface VoiceSegmentInput {
  id?: string;
  text: string;
  /** 上屏字幕文案（可与朗读文本不同，如英文缩写、数字、单位）；省略时字幕用 text */
  caption?: string;
  /** 关联的 composition 场景 id；项目有 composition.json 时自动把该句加入该幕旁白引用 */
  sceneId?: string;
  voice?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  emotion?: string;
  model?: string;
  endpoint?: string;
}

export interface NarrationSegment {
  id: string;
  text: string;
  /** 上屏字幕文案（与朗读文本不同时才记录） */
  caption?: string;
  /** 所属场景 id（可选，用于无 composition 时按场景归属字幕） */
  sceneId?: string;
  file: string;
  engine: VoiceEngine;
  fallbackFrom?: VoiceEngine;
  voice: string;
  rate: number;
  pitch: number;
  volume: number;
  emotion?: string;
  model?: string;
  durationMs: number;
  startMs: number;
  endMs: number;
  bytes: number;
  sha256: string;
}

export interface NarrationManifest {
  version: 1;
  gapMs: number;
  segments: NarrationSegment[];
}

export class VoiceError extends Error {
  readonly code: string;
  readonly hint: string | undefined;

  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
    this.hint = hint;
  }
}

interface ProviderRequest {
  text: string;
  voice: string;
  rate: number;
  pitch: number;
  volume: number;
  emotion?: string;
  model?: string;
  endpoint?: string;
  env: NodeJS.ProcessEnv;
  fetch: VoiceFetch;
}

export interface VoiceRuntime {
  synthesizeEdge: (request: ProviderRequest) => Promise<Buffer>;
  synthesizeSay: (request: ProviderRequest, ffmpeg: string | undefined) => Promise<Buffer>;
  synthesizeMinimax: (request: ProviderRequest) => Promise<Buffer>;
  synthesizeDoubao: (request: ProviderRequest) => Promise<Buffer>;
  probeDuration: (ffprobe: string, file: string) => Promise<number>;
  normalizeFile: (ffmpeg: string, input: string, output: string) => Promise<void>;
  fetch: VoiceFetch;
}

export interface SynthesizeVoiceOptions {
  projectDir: string;
  segments: readonly VoiceSegmentInput[];
  engine?: string;
  voice?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  emotion?: string;
  model?: string;
  endpoint?: string;
  outputDir?: string;
  gapMs?: number;
  force?: boolean;
  normalize?: boolean;
  fallback?: boolean;
  env?: NodeJS.ProcessEnv;
  runtime?: Partial<VoiceRuntime>;
}

export interface SynthesizeVoiceResult {
  success: true;
  project: string;
  dir: string;
  manifest: string;
  manifestPath: string;
  gapMs: number;
  segments: NarrationSegment[];
  generated: string[];
  cached: string[];
  warnings: string[];
}

const isVoiceEngine = (value: string): value is VoiceEngine => (VOICE_ENGINES as readonly string[]).includes(value);

const envNumber = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

const normalizeVolume = (volume: number): string => {
  const percent = Math.round((volume - 1) * 100);
  return percent >= 0 ? `+${percent}%` : `${percent}%`;
};

const fetchJson = async (
  fetchFn: VoiceFetch,
  url: string,
  init: RequestInit,
  provider: string,
): Promise<Record<string, unknown>> => {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    throw new VoiceError(
      "voice_network",
      `${provider} 配音请求失败：${error instanceof Error ? error.message : String(error)}`,
      "检查网络与代理后再重试；需要完全离线时可改用 --engine say。",
    );
  }
  const body = await response.text();
  if (!response.ok) {
    throw new VoiceError("voice_provider", `${provider} 配音失败（HTTP ${response.status}）：${body.slice(0, 300)}`);
  }
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 统一走下面的格式错误
  }
  throw new VoiceError("voice_provider", `${provider} 返回了无法解析的 JSON：${body.slice(0, 300)}`);
};

const synthesizeEdge: VoiceRuntime["synthesizeEdge"] = async (request) => {
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: Number(request.env.EDGE_TTS_TIMEOUT_MS ?? 20_000),
    synthesisTimeoutMs: Number(request.env.EDGE_TTS_SYNTHESIS_TIMEOUT_MS ?? 90_000),
  });
  try {
    await tts.setMetadata(request.voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(request.text, {
      rate: request.rate,
      volume: normalizeVolume(request.volume),
      pitch: `${request.pitch >= 0 ? "+" : ""}${request.pitch}st`,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of audioStream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const audio = Buffer.concat(chunks);
    if (audio.length === 0) throw new Error("没有收到音频数据");
    return audio;
  } catch (error) {
    throw new VoiceError(
      "voice_provider",
      `Edge TTS 合成失败：${error instanceof Error ? error.message : String(error)}`,
      "检查网络后重试；也可使用 --no-fallback 关闭自动兜底。",
    );
  } finally {
    tts.close();
  }
};

const synthesizeMinimax: VoiceRuntime["synthesizeMinimax"] = async (request) => {
  const apiKey = request.env.MINIMAX_API_KEY?.trim();
  if (!apiKey) {
    throw new VoiceError("voice_config", "MiniMax 配音需要环境变量 MINIMAX_API_KEY", "密钥只从环境变量读取，不会写入项目文件。");
  }
  const endpoint = request.endpoint ?? request.env.MINIMAX_TTS_ENDPOINT ?? "https://api.minimax.chat/v1/t2a_v2";
  const url = new URL(endpoint);
  const groupId = request.env.MINIMAX_GROUP_ID?.trim();
  if (groupId && !url.searchParams.has("GroupId")) url.searchParams.set("GroupId", groupId);
  const payload = {
    model: request.model ?? request.env.MINIMAX_TTS_MODEL ?? "speech-02-hd",
    text: request.text,
    stream: false,
    voice_setting: {
      voice_id: request.voice,
      speed: request.rate,
      vol: request.volume,
      pitch: Math.round(request.pitch),
      ...(request.emotion === undefined ? {} : { emotion: request.emotion }),
    },
    audio_setting: {
      sample_rate: 32000,
      bitrate: 128000,
      format: "mp3",
      channel: 1,
    },
  };
  const body = await fetchJson(
    request.fetch,
    url.toString(),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "MiniMax",
  );
  const base = body.base_resp as { status_code?: number; status_msg?: string } | undefined;
  if (base?.status_code !== undefined && base.status_code !== 0) {
    throw new VoiceError("voice_provider", `MiniMax 配音失败：${base.status_msg ?? `status ${base.status_code}`}`);
  }
  const audio = (body.data as { audio?: unknown } | undefined)?.audio;
  if (typeof audio !== "string" || audio === "") throw new VoiceError("voice_provider", "MiniMax 响应里没有 data.audio");
  const buffer = /^[0-9a-f]+$/i.test(audio) && audio.length % 2 === 0 ? Buffer.from(audio, "hex") : Buffer.from(audio, "base64");
  if (buffer.length === 0) throw new VoiceError("voice_provider", "MiniMax 返回了空音频");
  return buffer;
};

const synthesizeDoubao: VoiceRuntime["synthesizeDoubao"] = async (request) => {
  const appId = request.env.DOUBAO_TTS_APP_ID?.trim() ?? request.env.VOLC_TTS_APP_ID?.trim();
  const token = request.env.DOUBAO_TTS_ACCESS_TOKEN?.trim() ?? request.env.VOLC_TTS_ACCESS_TOKEN?.trim();
  if (!appId || !token) {
    throw new VoiceError(
      "voice_config",
      "豆包语音需要在环境变量中配置 DOUBAO_TTS_APP_ID 与 DOUBAO_TTS_ACCESS_TOKEN",
      "也可使用兼容别名 VOLC_TTS_APP_ID / VOLC_TTS_ACCESS_TOKEN；密钥不会写入项目文件。",
    );
  }
  const endpoint = request.endpoint ?? request.env.DOUBAO_TTS_ENDPOINT ?? "https://openspeech.bytedance.com/api/v1/tts";
  const payload = {
    app: {
      appid: appId,
      token,
      cluster: request.env.DOUBAO_TTS_CLUSTER?.trim() ?? request.env.VOLC_TTS_CLUSTER?.trim() ?? "volcano_tts",
    },
    user: { uid: request.env.DOUBAO_TTS_UID?.trim() ?? "flying-free" },
    audio: {
      voice_type: request.voice,
      encoding: "mp3",
      speed_ratio: request.rate,
      volume_ratio: request.volume,
      pitch_ratio: Number((2 ** (request.pitch / 12)).toFixed(4)),
      ...(request.emotion === undefined ? {} : { emotion: request.emotion }),
    },
    request: {
      reqid: randomUUID(),
      text: request.text,
      text_type: "plain",
      operation: "query",
    },
  };
  const body = await fetchJson(
    request.fetch,
    endpoint,
    {
      method: "POST",
      headers: { Authorization: `Bearer;${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "豆包语音",
  );
  const code = typeof body.code === "number" ? body.code : -1;
  if (code !== 3000) {
    throw new VoiceError("voice_provider", `豆包语音失败（${code}）：${String(body.message ?? "未知错误")}`);
  }
  if (typeof body.data !== "string" || body.data === "") throw new VoiceError("voice_provider", "豆包语音响应里没有 data 音频");
  const buffer = Buffer.from(body.data, "base64");
  if (buffer.length === 0) throw new VoiceError("voice_provider", "豆包语音返回了空音频");
  return buffer;
};

const synthesizeSay: VoiceRuntime["synthesizeSay"] = async (request, ffmpeg) => {
  const sayPath = request.env.FF_SAY_PATH?.trim() || (process.platform === "darwin" && existsSync("/usr/bin/say") ? "/usr/bin/say" : undefined);
  if (!sayPath) {
    throw new VoiceError(
      "voice_unavailable",
      "系统 say 兜底不可用：当前平台没有 /usr/bin/say",
      "在 macOS 上可用 FF_SAY_PATH 指定 say；其他平台请使用 Edge / MiniMax / 豆包。",
    );
  }
  if (!ffmpeg) {
    throw new VoiceError("missing_ffmpeg", "系统 say 的音频转换需要 ffmpeg", "安装 ffmpeg，或用 FF_FFMPEG_PATH 指定路径。");
  }
  const work = await mkdtemp(join(tmpdir(), "flying-free-say-"));
  const aiff = join(work, "voice.aiff");
  try {
    await execFileAsync(sayPath, ["-v", request.voice, "-r", String(Math.round(190 * request.rate)), "-o", aiff, request.text], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const converted = await execFileAsync(
      ffmpeg,
      ["-v", "error", "-i", aiff, "-codec:a", "libmp3lame", "-b:a", "192k", "-f", "mp3", "pipe:1"],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
    );
    const audio = Buffer.isBuffer(converted.stdout) ? converted.stdout : Buffer.from(converted.stdout);
    if (audio.length === 0) throw new Error("ffmpeg 没有输出音频");
    return audio;
  } catch (error) {
    if (error instanceof VoiceError) throw error;
    throw new VoiceError("voice_provider", `系统 say 合成失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
};

const probeDuration: VoiceRuntime["probeDuration"] = async (ffprobe, file) => {
  try {
    const result = await execFileAsync(
      ffprobe,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file],
      { maxBuffer: 1024 * 1024 },
    );
    const durationMs = Math.round(Number(result.stdout.trim()) * 1000);
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error(`无效时长：${result.stdout.trim()}`);
    return durationMs;
  } catch (error) {
    throw new VoiceError(
      "voice_probe",
      `读取配音时长失败：${error instanceof Error ? error.message : String(error)}`,
      "检查 ffprobe 是否可执行，或用 FF_FFPROBE_PATH 指定路径。",
    );
  }
};

const normalizeFile: VoiceRuntime["normalizeFile"] = async (ffmpeg, input, output) => {
  try {
    await execFileAsync(
      ffmpeg,
      [
        "-y",
        "-v",
        "error",
        "-i",
        input,
        "-af",
        "loudnorm=I=-18:LRA=7:TP=-1.5",
        "-ar",
        "48000",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "192k",
        output,
      ],
      { maxBuffer: 8 * 1024 * 1024 },
    );
  } catch (error) {
    throw new VoiceError("voice_normalize", `旁白响度处理失败：${error instanceof Error ? error.message : String(error)}`);
  }
};

const defaultRuntime = (): VoiceRuntime => ({
  synthesizeEdge,
  synthesizeSay,
  synthesizeMinimax,
  synthesizeDoubao,
  probeDuration,
  normalizeFile,
  fetch: globalThis.fetch,
});

const validateSettings = (segment: Required<Pick<VoiceSegmentInput, "rate" | "pitch" | "volume">>): void => {
  if (!Number.isFinite(segment.rate) || segment.rate < 0.5 || segment.rate > 2) {
    throw new VoiceError("invalid_args", `rate 需在 0.5–2 之间（收到 ${segment.rate}）`);
  }
  if (!Number.isFinite(segment.pitch) || segment.pitch < -12 || segment.pitch > 12) {
    throw new VoiceError("invalid_args", `pitch 需在 -12–12 半音之间（收到 ${segment.pitch}）`);
  }
  if (!Number.isFinite(segment.volume) || segment.volume < 0 || segment.volume > 2) {
    throw new VoiceError("invalid_args", `volume 需在 0–2 之间（收到 ${segment.volume}）`);
  }
};

const sanitizeId = (value: string | undefined, fallback: string): string => {
  const id = (value ?? fallback).trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!id) throw new VoiceError("invalid_args", "segment id 不能为空，且至少包含一个字母、数字、下划线或连字符");
  return id;
};

const readManifest = async (file: string): Promise<NarrationManifest | undefined> => {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<NarrationManifest>;
    if (parsed.version !== 1 || !Array.isArray(parsed.segments)) return undefined;
    return {
      version: 1,
      gapMs: typeof parsed.gapMs === "number" ? parsed.gapMs : DEFAULT_GAP_MS,
      segments: parsed.segments,
    };
  } catch {
    return undefined;
  }
};

const hashRequest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const schedule = (segments: NarrationSegment[], gapMs: number): void => {
  let cursor = 0;
  for (const segment of segments) {
    segment.startMs = cursor;
    segment.endMs = cursor + segment.durationMs;
    cursor = segment.endMs + gapMs;
  }
};

const resolveEngine = (options: SynthesizeVoiceOptions, env: NodeJS.ProcessEnv): VoiceEngine => {
  const raw = (options.engine ?? env.FLYING_FREE_TTS_ENGINE ?? "edge").trim().toLowerCase();
  if (!isVoiceEngine(raw)) {
    throw new VoiceError("invalid_args", `不支持的配音引擎：${raw}`, `可选：${VOICE_ENGINES.join(" / ")}`);
  }
  return raw;
};

const defaultVoice = (engine: VoiceEngine): string => {
  if (engine === "edge") return DEFAULT_EDGE_VOICE;
  if (engine === "minimax") return DEFAULT_MINIMAX_VOICE;
  if (engine === "doubao") return DEFAULT_DOUBAO_VOICE;
  return DEFAULT_SAY_VOICE;
};

export const synthesizeVoice = async (options: SynthesizeVoiceOptions): Promise<SynthesizeVoiceResult> => {
  if (options.segments.length === 0) throw new VoiceError("invalid_args", "至少需要一个旁白分句");
  const env = options.env ?? process.env;
  const requestedEngine = resolveEngine(options, env);
  const outputDir = options.outputDir ?? "assets";
  let outputDirPath: string;
  let manifestPath: string;
  try {
    outputDirPath = await resolveInside(options.projectDir, outputDir);
    manifestPath = join(outputDirPath, "narration.json");
  } catch (error) {
    throw new VoiceError(
      "invalid_args",
      error instanceof Error ? error.message : String(error),
      "outputDir 必须是项目目录内的相对路径，例如 assets。",
    );
  }
  const gapMs = options.gapMs ?? envNumber(env, "FLYING_FREE_TTS_GAP_MS", DEFAULT_GAP_MS);
  if (!Number.isInteger(gapMs) || gapMs < 0 || gapMs > 5000) {
    throw new VoiceError("invalid_args", `gapMs 需为 0–5000 的整数（收到 ${gapMs}）`);
  }
  const baseRate = options.rate ?? envNumber(env, "FLYING_FREE_TTS_RATE", DEFAULT_RATE);
  const basePitch = options.pitch ?? envNumber(env, "FLYING_FREE_TTS_PITCH", 0);
  const baseVolume = options.volume ?? envNumber(env, "FLYING_FREE_TTS_VOLUME", 1);
  const baseVoice = options.voice ?? env.FLYING_FREE_TTS_VOICE ?? defaultVoice(requestedEngine);
  const baseEmotion = options.emotion ?? env.FLYING_FREE_TTS_EMOTION;
  const baseModel = options.model ?? env.FLYING_FREE_TTS_MODEL;
  const baseEndpoint = options.endpoint ?? env.FLYING_FREE_TTS_ENDPOINT;
  const normalize = options.normalize ?? env.FLYING_FREE_TTS_NORMALIZE !== "0";
  const fallback = options.fallback ?? env.FLYING_FREE_TTS_FALLBACK !== "0";
  const runtime: VoiceRuntime = { ...defaultRuntime(), ...options.runtime };

  const deps = detectDeps({ env });
  if (!deps.ffprobe) {
    throw new VoiceError(
      "missing_ffprobe",
      "生成旁白需要用 ffprobe 测量真实时长",
      "安装 ffmpeg（含 ffprobe），或用 FF_FFPROBE_PATH 指定路径。",
    );
  }
  if (normalize && !deps.ffmpeg) {
    throw new VoiceError("missing_ffmpeg", "旁白响度处理需要 ffmpeg", "安装 ffmpeg、用 FF_FFMPEG_PATH 指定路径，或关闭 normalize。");
  }

  await mkdir(outputDirPath, { recursive: true });
  const loaded = await readManifest(manifestPath);
  const existing = loaded?.segments ?? [];
  const ordered = [...existing];
  const byId = new Map(ordered.map((segment, index) => [segment.id, index]));
  const generated: string[] = [];
  const cached: string[] = [];
  const warnings: string[] = [];

  for (let index = 0; index < options.segments.length; index += 1) {
    const input = options.segments[index] as VoiceSegmentInput;
    const text = input.text.trim();
    if (!text) throw new VoiceError("invalid_args", `第 ${index + 1} 个旁白分句的 text 不能为空`);
    const rawCaption = typeof input.caption === "string" ? input.caption.trim() : "";
    // 字幕与朗读文本相同就不重复存，生成字幕时缺省用 text
    const caption = rawCaption && rawCaption !== text ? rawCaption : undefined;
    const sceneId = typeof input.sceneId === "string" && input.sceneId.trim() ? input.sceneId.trim() : undefined;
    if (sceneId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(sceneId)) {
      throw new VoiceError(
        "invalid_args",
        `第 ${index + 1} 个旁白分句的 sceneId 不合法：${sceneId}（需以字母或数字开头，只含字母数字下划线连字符）`,
      );
    }
    let id = input.id === undefined ? undefined : sanitizeId(input.id, "");
    if (id === undefined) {
      let next = ordered.length + 1;
      while (byId.has(`segment-${next}`)) next += 1;
      id = `segment-${next}`;
    }
    if (options.segments.slice(0, index).some((other) => other.id !== undefined && sanitizeId(other.id, "") === id)) {
      throw new VoiceError("invalid_args", `segment id 重复：${id}`);
    }

    const setting = {
      rate: input.rate ?? baseRate,
      pitch: input.pitch ?? basePitch,
      volume: input.volume ?? baseVolume,
    };
    validateSettings(setting);
    const voice = input.voice ?? baseVoice;
    const emotion = input.emotion ?? baseEmotion;
    const model = input.model ?? baseModel;
    const endpoint = input.endpoint ?? baseEndpoint;
    const key = hashRequest({ text, engine: requestedEngine, voice, ...setting, emotion, model, endpoint });
    const file = `${outputDir.replaceAll("\\", "/").replace(/\/+$/, "")}/voice-${id}.mp3`;
    const target = join(outputDirPath, `voice-${id}.mp3`);
    const previous = byId.has(id) ? ordered[byId.get(id) as number] : undefined;
    let targetExists = false;
    try {
      targetExists = (await stat(target)).isFile();
    } catch {
      targetExists = false;
    }
    if (!options.force && previous?.sha256 === key && previous.fallbackFrom === undefined && previous.file === file && targetExists) {
      // 音频复用，但字幕文案 / 场景归属可能改了：同步更新 manifest 里的元数据
      if (caption === undefined) delete previous.caption;
      else previous.caption = caption;
      if (sceneId === undefined) delete previous.sceneId;
      else previous.sceneId = sceneId;
      cached.push(id);
      continue;
    }

    const request: ProviderRequest = {
      text,
      voice,
      ...setting,
      ...(emotion === undefined ? {} : { emotion }),
      ...(model === undefined ? {} : { model }),
      ...(endpoint === undefined ? {} : { endpoint }),
      env,
      fetch: runtime.fetch,
    };
    const rawTemp = join(outputDirPath, `.voice-${id}-${randomUUID()}.raw.mp3`);
    const normalizedTemp = join(outputDirPath, `.voice-${id}-${randomUUID()}.mp3`);
    let actualEngine = requestedEngine;
    try {
      let audio: Buffer;
      try {
        if (requestedEngine === "edge") audio = await runtime.synthesizeEdge(request);
        else if (requestedEngine === "minimax") audio = await runtime.synthesizeMinimax(request);
        else if (requestedEngine === "doubao") audio = await runtime.synthesizeDoubao(request);
        else audio = await runtime.synthesizeSay(request, deps.ffmpeg);
      } catch (error) {
        if (!fallback || requestedEngine === "say") throw error;
        try {
          audio = await runtime.synthesizeSay(
            { ...request, voice: env.FLYING_FREE_TTS_FALLBACK_VOICE ?? DEFAULT_SAY_VOICE },
            deps.ffmpeg,
          );
          actualEngine = "say";
          warnings.push(`${id}：${requestedEngine} 不可用，已用系统 say 兜底。`);
        } catch {
          throw error;
        }
      }
      await writeFile(rawTemp, audio);
      let finalTemp = rawTemp;
      if (normalize) {
        await runtime.normalizeFile(deps.ffmpeg as string, rawTemp, normalizedTemp);
        finalTemp = normalizedTemp;
      }
      const durationMs = await runtime.probeDuration(deps.ffprobe, finalTemp);
      const info = await stat(finalTemp);
      await rename(finalTemp, target);
      if (finalTemp !== rawTemp) await rm(rawTemp, { force: true }).catch(() => undefined);

      const segment: NarrationSegment = {
        id,
        text,
        ...(caption === undefined ? {} : { caption }),
        ...(sceneId === undefined ? {} : { sceneId }),
        file,
        engine: actualEngine,
        ...(actualEngine === "say" && requestedEngine !== "say" ? { fallbackFrom: requestedEngine } : {}),
        voice: actualEngine === "say" && requestedEngine !== "say" ? (env.FLYING_FREE_TTS_FALLBACK_VOICE ?? DEFAULT_SAY_VOICE) : voice,
        ...setting,
        ...(emotion === undefined ? {} : { emotion }),
        ...(model === undefined ? {} : { model }),
        durationMs,
        startMs: 0,
        endMs: durationMs,
        bytes: info.size,
        sha256: key,
      };
      const at = byId.get(id);
      if (at === undefined) {
        byId.set(id, ordered.length);
        ordered.push(segment);
      } else {
        ordered[at] = segment;
      }
      generated.push(id);
    } finally {
      await rm(rawTemp, { force: true }).catch(() => undefined);
      await rm(normalizedTemp, { force: true }).catch(() => undefined);
    }
  }

  schedule(ordered, gapMs);
  const manifest: NarrationManifest = { version: 1, gapMs, segments: ordered };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await registerGeneratedAssets(
    options.projectDir,
    ordered
      .filter((segment) => existsSync(join(options.projectDir, segment.file)))
      .map((segment) => {
        const assetId = `voice-${segment.id}`;
        return {
          ...(assetId.length <= 64 && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(assetId) ? { id: assetId } : {}),
          path: segment.file,
          durationMs: segment.durationMs,
        };
      }),
  );
  return {
    success: true,
    project: basename(options.projectDir),
    dir: options.projectDir,
    manifest: `${outputDir.replaceAll("\\", "/").replace(/\/+$/, "")}/narration.json`,
    manifestPath,
    gapMs,
    segments: ordered,
    generated,
    cached,
    warnings,
  };
};
