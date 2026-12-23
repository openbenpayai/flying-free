/**
 * 程序化配乐与音效：确定性合成 PCM WAV，不依赖模型、网络或第三方 API。
 *
 * 只提供少量可组合的声音风格与音量 / 节奏 / 音色 / 基频 / 随机种子参数，
 * 让 Agent 专注声音设计而不是每次手写音频合成脚本；生成结果由调用方登记素材库。
 */

export const PROCEDURAL_SAMPLE_RATE = 44100;

export const AMBIENCE_STYLES = [
  "low-drone",
  "cinematic-pulse",
  "soft-synth",
  "minimal-beat",
  "ambient-texture",
  "ethereal",
] as const;
export const SFX_STYLES = ["whoosh", "impact", "click", "beep", "rise", "transition"] as const;
export type AmbienceStyle = (typeof AMBIENCE_STYLES)[number];
export type SfxStyle = (typeof SFX_STYLES)[number];
export type ProceduralAudioKind = "ambience" | "sfx";
export type ProceduralStyle = AmbienceStyle | SfxStyle;

export const PROCEDURAL_STYLES: readonly string[] = [...AMBIENCE_STYLES, ...SFX_STYLES];

export const DEFAULT_SFX_DURATION_MS: Record<SfxStyle, number> = {
  whoosh: 650,
  impact: 800,
  click: 140,
  beep: 220,
  rise: 1200,
  transition: 1000,
};

export const DEFAULT_AMBIENCE_DURATION_MS = 20_000;

export interface ProceduralAudioSpec {
  kind: ProceduralAudioKind;
  style: string;
  durationMs?: number;
  /** 0–1：调制深度 / 脉冲与噪声比例，默认 ambience 0.4、sfx 0.75 */
  intensity?: number;
  /** 0–2：整体音量，默认 1 */
  volume?: number;
  /** 0.25–4：节奏倍率，默认 1 */
  pace?: number;
  /** 20–4000：基频（Hz），默认按风格 */
  tone?: number;
  /** 随机种子（决定噪声 / 随机相位），默认 42 */
  seed?: number;
}

export interface ProceduralAudioResult {
  kind: ProceduralAudioKind;
  style: string;
  durationMs: number;
  sampleRate: number;
  seed: number;
  wav: Buffer;
}

const TWO_PI = Math.PI * 2;
const MAX_DURATION_MS = 300_000;
const MIN_DURATION_MS = 100;

const DEFAULT_TONE: Record<ProceduralStyle, number> = {
  "low-drone": 55,
  "cinematic-pulse": 98,
  "soft-synth": 196,
  "minimal-beat": 120,
  "ambient-texture": 140,
  ethereal: 330,
  whoosh: 700,
  impact: 70,
  click: 1400,
  beep: 880,
  rise: 220,
  transition: 330,
};

const isAmbience = (style: string): style is AmbienceStyle =>
  (AMBIENCE_STYLES as readonly string[]).includes(style);
const isSfx = (style: string): style is SfxStyle => (SFX_STYLES as readonly string[]).includes(style);

export const defaultDurationMsOf = (kind: ProceduralAudioKind, style: string): number => {
  if (kind === "sfx" && isSfx(style)) return DEFAULT_SFX_DURATION_MS[style];
  return DEFAULT_AMBIENCE_DURATION_MS;
};

const makeRandom = (seed: number): (() => number) => {
  let state = (seed >>> 0) || 1;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const numberIn = (value: unknown, fallback: number, min: number, max: number, label: string): number => {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} 需要在 ${min}–${max} 之间（收到 ${String(value)}）`);
  }
  return value;
};

const fadeEnvelope = (index: number, total: number, fadeInSec: number, fadeOutSec: number): number => {
  const rate = PROCEDURAL_SAMPLE_RATE;
  const remaining = total - index;
  const fadeIn = fadeInSec <= 0 ? 1 : Math.min(1, index / (fadeInSec * rate));
  const fadeOut = fadeOutSec <= 0 ? 1 : Math.min(1, remaining / (fadeOutSec * rate));
  return Math.max(0, Math.min(fadeIn, fadeOut));
};

interface AmbienceParams {
  samples: number;
  durationSec: number;
  tone: number;
  intensity: number;
  pace: number;
  rng: () => number;
}

function synthAmbience(style: AmbienceStyle, params: AmbienceParams): Float64Array {
  const { samples, durationSec, tone, intensity, pace, rng } = params;
  const out = new Float64Array(samples);
  const sr = PROCEDURAL_SAMPLE_RATE;
  let lp1 = 0;
  let lp2 = 0;
  let noisePh = 0;
  const pulseBeats = 0.75 / pace;
  for (let i = 0; i < samples; i += 1) {
    const t = i / sr;
    let value = 0;
    switch (style) {
      case "low-drone": {
        const lfo = 0.65 + 0.35 * Math.sin(TWO_PI * 0.05 * pace * t);
        value =
          0.46 * Math.sin(TWO_PI * tone * t) +
          0.22 * Math.sin(TWO_PI * tone * 1.5 * t + 0.7) +
          0.16 * Math.sin(TWO_PI * tone * 2 * t + 0.3 + 0.4 * Math.sin(TWO_PI * 0.07 * t)) +
          0.08 * Math.sin(TWO_PI * tone * 3 * t);
        value *= lfo;
        break;
      }
      case "cinematic-pulse": {
        const phase = (t % pulseBeats) / pulseBeats;
        const pulse = Math.exp(-phase * 7) * (1 - Math.exp(-phase * 40));
        const drone = 0.35 * Math.sin(TWO_PI * tone * t) + 0.16 * Math.sin(TWO_PI * tone * 1.5 * t + 0.5);
        value =
          drone * 0.85 +
          pulse * (0.28 + 0.5 * intensity) * Math.sin(TWO_PI * tone * 0.5 * t) +
          pulse * 0.1 * (rng() * 2 - 1);
        break;
      }
      case "soft-synth": {
        const tremolo = 0.78 + 0.22 * Math.sin(TWO_PI * 0.11 * pace * t);
        const vibrato = 1 + 0.004 * Math.sin(TWO_PI * 0.25 * t);
        value =
          0.34 * Math.sin(TWO_PI * tone * t * vibrato) +
          0.22 * Math.sin(TWO_PI * tone * 1.2599 * t) +
          0.2 * Math.sin(TWO_PI * tone * 1.4983 * t + 0.4) +
          0.07 * Math.sin(TWO_PI * tone * 2 * t);
        value *= tremolo * (0.85 + 0.15 * Math.sin(TWO_PI * 0.06 * t));
        break;
      }
      case "minimal-beat": {
        const beat = 0.6 / pace;
        const phase = (t % beat) / beat;
        const kick = Math.exp(-phase * 14) * Math.sin(TWO_PI * tone * 0.4 * t);
        const tickPhase = ((t + beat * 0.5) % beat) / beat;
        const tick = Math.exp(-tickPhase * 30) * (rng() * 2 - 1) * 0.07;
        const hatPhase = ((t + beat * 0.25) % (beat * 0.5)) / (beat * 0.5);
        const hat = Math.exp(-hatPhase * 60) * (rng() * 2 - 1) * 0.03;
        value = 0.2 * Math.sin(TWO_PI * tone * 0.5 * t) + kick * (0.35 + 0.4 * intensity) + tick + hat;
        break;
      }
      case "ambient-texture": {
        const white = rng() * 2 - 1;
        lp1 += 0.02 * (white - lp1);
        lp2 += 0.004 * (lp1 - lp2);
        const slow = 0.7 + 0.3 * Math.sin(TWO_PI * 0.04 * pace * t + 0.5);
        value = lp2 * 5.2 * slow + 0.12 * Math.sin(TWO_PI * tone * 0.5 * t) * slow;
        break;
      }
      case "ethereal": {
        const drift = 0.7 + 0.3 * Math.sin(TWO_PI * 0.07 * pace * t);
        noisePh = 0.4 * Math.sin(TWO_PI * 0.2 * t);
        value =
          Math.sin(TWO_PI * tone * t) +
          0.5 * Math.sin(TWO_PI * tone * 2.01 * t + noisePh) +
          0.3 * Math.sin(TWO_PI * tone * 3 * t + 0.7 * Math.sin(TWO_PI * 0.13 * t)) +
          0.14 * Math.sin(TWO_PI * tone * 4.01 * t);
        value *= 0.22 * drift;
        break;
      }
    }
    out[i] = value;
  }
  const fadeIn = Math.min(0.6, durationSec * 0.15);
  const fadeOut = Math.min(1, durationSec * 0.2);
  for (let i = 0; i < samples; i += 1) out[i] = (out[i] as number) * fadeEnvelope(i, samples, fadeIn, fadeOut);
  return out;
}

interface SfxParams {
  samples: number;
  durationSec: number;
  tone: number;
  intensity: number;
  pace: number;
  rng: () => number;
}

function synthSfx(style: SfxStyle, params: SfxParams): Float64Array {
  const { samples, durationSec, tone, intensity, pace, rng } = params;
  const out = new Float64Array(samples);
  const sr = PROCEDURAL_SAMPLE_RATE;
  let phase = 0;
  let low = 0;
  let band = 0;
  for (let i = 0; i < samples; i += 1) {
    const u = samples <= 1 ? 1 : i / (samples - 1);
    const t = i / sr;
    let value = 0;
    switch (style) {
      case "whoosh": {
        const cutoff = 260 + (2200 + tone * 0.6) * Math.pow(Math.sin(Math.PI * u), 1.4);
        const f = 2 * Math.sin((Math.PI * Math.min(cutoff, sr / 6)) / sr);
        const q = 0.9;
        const white = rng() * 2 - 1;
        low += f * band;
        const high = white - low - q * band;
        band += f * high;
        const env = Math.pow(Math.sin(Math.PI * u), 1.5) * (0.6 + 0.4 * intensity);
        value = band * env * 1.4;
        break;
      }
      case "impact": {
        const pitch = tone * (0.5 + 2.4 * Math.exp(-t * 9 * pace));
        phase += (TWO_PI * pitch) / sr;
        const body = Math.sin(phase) * Math.exp(-t * 5.5 * pace);
        const crack = (rng() * 2 - 1) * Math.exp(-t * 26 * pace) * (0.25 + 0.5 * intensity);
        value = body * 0.9 + crack;
        break;
      }
      case "click": {
        value =
          Math.sin(TWO_PI * tone * t) * Math.exp(-t * 95) * 0.6 +
          (rng() * 2 - 1) * Math.exp(-t * 150) * (0.25 + 0.45 * intensity);
        break;
      }
      case "beep": {
        const attack = Math.min(1, t / 0.006);
        const env = attack * Math.min(1, (durationSec - t) / 0.03);
        value = (Math.sin(TWO_PI * tone * t) + 0.18 * Math.sin(TWO_PI * tone * 2 * t)) * env * 0.55;
        break;
      }
      case "rise": {
        phase += (TWO_PI * tone * (1 + 3.2 * u * u * pace)) / sr;
        const env = Math.pow(u, 2.1);
        value = Math.sin(phase) * env * 0.55 + (rng() * 2 - 1) * env * 0.06 * (0.5 + intensity);
        break;
      }
      case "transition": {
        const sweep = Math.sin(Math.PI * Math.min(1, u / 0.62));
        const cutoff = 300 + 1800 * sweep;
        const f = 2 * Math.sin((Math.PI * Math.min(cutoff, sr / 6)) / sr);
        const white = rng() * 2 - 1;
        low += f * band;
        const high = white - low - 0.9 * band;
        band += f * high;
        const bellCenter = 0.58;
        const bell = Math.exp(-Math.pow((u - bellCenter) / 0.16, 2)) * Math.sin(TWO_PI * tone * 2 * t) * 0.4;
        value = band * sweep * 0.9 * (0.6 + 0.4 * intensity) + bell;
        break;
      }
    }
    out[i] = value;
  }
  // 短促收尾，避免尾部截断爆音；click / beep / impact 本身已有自然衰减，只做极短淡出
  const fadeOutSec = Math.min(0.02, durationSec * 0.2);
  const fadeInSec = style === "whoosh" || style === "transition" ? 0.01 : 0;
  for (let i = 0; i < samples; i += 1) out[i] = (out[i] as number) * fadeEnvelope(i, samples, fadeInSec, fadeOutSec);
  return out;
}

const encodeWav = (samples: Float64Array): Buffer => {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(PROCEDURAL_SAMPLE_RATE, 24);
  buffer.writeUInt32LE(PROCEDURAL_SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = (samples[i] as number) * 1.05;
    const limited = Math.tanh(raw) * 0.96;
    buffer.writeInt16LE(Math.round(limited * 32767), 44 + i * 2);
  }
  return buffer;
};

export const generateProceduralAudio = (spec: ProceduralAudioSpec): ProceduralAudioResult => {
  if (spec.kind !== "ambience" && spec.kind !== "sfx") {
    throw new Error("kind 只能是 ambience 或 sfx");
  }
  if (spec.kind === "ambience" && !isAmbience(spec.style)) {
    throw new Error(`ambience style 只能是 ${AMBIENCE_STYLES.join(" / ")}（收到 ${spec.style}）`);
  }
  if (spec.kind === "sfx" && !isSfx(spec.style)) {
    throw new Error(`sfx style 只能是 ${SFX_STYLES.join(" / ")}（收到 ${spec.style}）`);
  }
  const style = spec.style as ProceduralStyle;
  const defaultDuration = defaultDurationMsOf(spec.kind, style);
  const durationMs = spec.durationMs === undefined ? defaultDuration : Math.round(spec.durationMs);
  if (!Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
    throw new Error(`durationMs 需要在 ${MIN_DURATION_MS}–${MAX_DURATION_MS} 之间（收到 ${String(spec.durationMs)}）`);
  }
  const intensity = numberIn(spec.intensity, spec.kind === "ambience" ? 0.4 : 0.75, 0, 1, "intensity");
  const volume = numberIn(spec.volume, 1, 0, 2, "volume");
  const pace = numberIn(spec.pace, 1, 0.25, 4, "pace");
  const tone = numberIn(spec.tone, DEFAULT_TONE[style], 20, 4000, "tone");
  const seed = spec.seed ?? 42;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0x7fffffff) {
    throw new Error("seed 需要是 0–2147483647 的整数");
  }
  const durationSec = durationMs / 1000;
  const samples = Math.max(1, Math.round(durationSec * PROCEDURAL_SAMPLE_RATE));
  const rng = makeRandom(seed);
  const params = { samples, durationSec, tone, intensity, pace, rng };
  const pcm = spec.kind === "ambience" ? synthAmbience(style as AmbienceStyle, params) : synthSfx(style as SfxStyle, params);
  const gain = volume * (0.6 + 0.4 * intensity);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = (pcm[i] as number) * gain;
  return {
    kind: spec.kind,
    style,
    durationMs,
    sampleRate: PROCEDURAL_SAMPLE_RATE,
    seed,
    wav: encodeWav(pcm),
  };
};
