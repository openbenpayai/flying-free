/**
 * 字幕体系：`captions/captions.json` 是唯一字幕源，画面 overlay、Viewer 与导出都读这一份。
 *
 * - 每条 cue 只保存稳定 id、文本与毫秒范围，不伪造逐字时间戳；
 * - 手工改字只改 cue.text，不重新跑 TTS；
 * - 可从旁白清单按句/标点自动切分，也可导入 / 导出 SRT、VTT。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteJson } from "../shared/fs.ts";
import { readComposition } from "../composition/composition.ts";
import { buildTimeline, readNarrationManifest, type TimelineCaption } from "../composition/timeline.ts";

export const CAPTIONS_FILE = "captions/captions.json";
export const CAPTION_MIN_DURATION_MS = 300;
export const CAPTION_MAX_CHARS = 32;

export interface CaptionCue {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  sceneId?: string;
}

export interface CaptionsDocument {
  version: 1;
  cues: CaptionCue[];
}

export type CaptionFormat = "srt" | "vtt";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const cleanText = (value: string): string => value.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").trim();

const validateCue = (cue: CaptionCue): CaptionCue => {
  if (!ID_RE.test(cue.id)) throw new Error(`字幕 id 不合法：${cue.id}（需以字母或数字开头，只含字母数字下划线连字符）`);
  const text = cleanText(cue.text);
  if (!text) throw new Error(`字幕 ${cue.id} 文本不能为空`);
  if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) || cue.startMs < 0 || cue.endMs <= cue.startMs) {
    throw new Error(`字幕 ${cue.id} 时间范围不合法：${cue.startMs}–${cue.endMs}ms`);
  }
  return {
    id: cue.id,
    text,
    startMs: Math.round(cue.startMs),
    endMs: Math.round(cue.endMs),
    ...(cue.sceneId ? { sceneId: cue.sceneId } : {}),
  };
};

export const readCaptions = async (projectDir: string): Promise<CaptionsDocument> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, CAPTIONS_FILE), "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed.cues)) return { version: 1, cues: [] };
    const cues: CaptionCue[] = [];
    for (const raw of parsed.cues) {
      if (!isRecord(raw)) continue;
      if (typeof raw.id !== "string" || typeof raw.text !== "string") continue;
      if (typeof raw.startMs !== "number" || typeof raw.endMs !== "number") continue;
      if (!Number.isFinite(raw.startMs) || !Number.isFinite(raw.endMs)) continue;
      // 保留时间范围非法的字幕：不能静默丢掉已有记录；写入时会校验并报错
      cues.push({
        id: raw.id,
        text: raw.text,
        startMs: Math.round(raw.startMs),
        endMs: Math.round(raw.endMs),
        ...(typeof raw.sceneId === "string" && raw.sceneId ? { sceneId: raw.sceneId } : {}),
      });
    }
    cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    return { version: 1, cues };
  } catch {
    return { version: 1, cues: [] };
  }
};

export const writeCaptions = async (projectDir: string, cues: readonly CaptionCue[]): Promise<CaptionsDocument> => {
  const normalized = cues.map(validateCue).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const seen = new Set<string>();
  for (const cue of normalized) {
    if (seen.has(cue.id)) throw new Error(`字幕 id 重复：${cue.id}`);
    seen.add(cue.id);
  }
  const document: CaptionsDocument = { version: 1, cues: normalized };
  await atomicWriteJson(join(projectDir, CAPTIONS_FILE), document);
  return document;
};

export const listCaptions = readCaptions;

export interface UpsertCaptionResult {
  document: CaptionsDocument;
  /** 本次新增或更新的那条字幕（直接返回，避免按文本 / 时间反查认错记录） */
  cue: CaptionCue;
  created: boolean;
}

export const upsertCaption = async (
  projectDir: string,
  input: Omit<CaptionCue, "id"> & { id?: string },
): Promise<UpsertCaptionResult> => {
  const document = await readCaptions(projectDir);
  const id = input.id?.trim() || `cue-${Date.now().toString(36)}`;
  const next = validateCue({ ...input, id });
  const created = !document.cues.some((cue) => cue.id === id);
  const cues = document.cues.filter((cue) => cue.id !== id);
  cues.push(next);
  const written = await writeCaptions(projectDir, cues);
  return {
    document: written,
    cue: written.cues.find((cue) => cue.id === id) ?? next,
    created,
  };
};

export const removeCaption = async (projectDir: string, id: string): Promise<CaptionsDocument> => {
  const document = await readCaptions(projectDir);
  return writeCaptions(
    projectDir,
    document.cues.filter((cue) => cue.id !== id),
  );
};

/** 按句末标点、逗号与最大字数切分旁白文本。 */
export const splitCaptionText = (text: string, maxChars = CAPTION_MAX_CHARS): string[] => {
  const cleaned = cleanText(text).replace(/\s+/g, " ");
  if (cleaned.length === 0) return [];
  const limit = Math.max(6, Math.min(120, Math.round(maxChars)));
  const sentences = cleaned.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? [cleaned];
  const out: string[] = [];
  const pushChunks = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (trimmed.length <= limit) {
      out.push(trimmed);
      return;
    }
    const clauses = trimmed.match(/[^，,、：:]+[，,、：:]?/g) ?? [trimmed];
    let current = "";
    const flush = (): void => {
      if (current.trim()) out.push(current.trim());
      current = "";
    };
    for (const clause of clauses) {
      if (clause.length > limit) {
        flush();
        for (let index = 0; index < clause.length; index += limit) out.push(clause.slice(index, index + limit).trim());
        continue;
      }
      if ((current + clause).length > limit) flush();
      current += clause;
    }
    flush();
  };
  for (const sentence of sentences) pushChunks(sentence);
  return out;
};

export interface CaptionNarrationSource {
  id: string;
  text?: string;
  caption?: string;
  startMs: number;
  endMs: number;
  sceneId?: string;
}

export interface GenerateCaptionsOptions {
  maxChars?: number;
  minDurationMs?: number;
  /** 替换全部字幕，默认 true；false 时只替换与本次旁白 id 前缀匹配的自动字幕 */
  replace?: boolean;
  /** 无 composition 时的旁白来源（通常直接用 synth_voice 的实测结果）；省略时读 assets/narration.json */
  segments?: readonly CaptionNarrationSource[];
}

const narrationSourcesOf = async (
  projectDir: string,
  provided?: readonly CaptionNarrationSource[],
): Promise<CaptionNarrationSource[]> => {
  const composition = await readComposition(projectDir);
  if (composition) {
    const timeline = await buildTimeline(projectDir, composition);
    if (timeline.voice.length > 0) {
      return timeline.voice.map((narration) => ({
        id: narration.id,
        ...(narration.text === undefined ? {} : { text: narration.text }),
        ...(narration.caption === undefined ? {} : { caption: narration.caption }),
        startMs: narration.startMs,
        endMs: narration.endMs,
        sceneId: narration.sceneId,
      }));
    }
  }
  if (provided !== undefined && provided.length > 0) return [...provided];
  const manifest = await readNarrationManifest(projectDir);
  return manifest.segments
    .filter(
      (segment) =>
        typeof segment.startMs === "number" &&
        typeof segment.endMs === "number" &&
        segment.startMs >= 0 &&
        segment.endMs > segment.startMs,
    )
    .map((segment) => ({
      id: segment.id,
      ...(segment.text === undefined ? {} : { text: segment.text }),
      ...(segment.caption === undefined ? {} : { caption: segment.caption }),
      startMs: segment.startMs as number,
      endMs: segment.endMs as number,
      ...(segment.sceneId === undefined ? {} : { sceneId: segment.sceneId }),
    }));
};

/** 从旁白清单（与统一时间轴，若有）生成字幕：一条旁白按其文本比例分配时长，不改变音频本身。 */
export const generateCaptionsFromNarration = async (
  projectDir: string,
  options: GenerateCaptionsOptions = {},
): Promise<CaptionsDocument> => {
  const sources = await narrationSourcesOf(projectDir, options.segments);
  if (sources.length === 0) {
    throw new Error("项目里没有可生成字幕的旁白：先用 synth_voice 生成旁白，或先用 manage_scenes 建场景并引用旁白");
  }
  const generated: CaptionCue[] = [];
  const generatedOwners = new Set<string>();
  for (const narration of sources) {
    // 上屏字幕允许与朗读文本不同；caption 缺失时退回朗读文本
    const text = (narration.caption ?? narration.text)?.trim();
    if (!text) continue;
    generatedOwners.add(narration.id);
    const parts = splitCaptionText(text, options.maxChars ?? CAPTION_MAX_CHARS);
    if (parts.length === 0) continue;
    const totalChars = parts.reduce((sum, part) => sum + part.length, 0);
    const minDuration = Math.max(100, options.minDurationMs ?? CAPTION_MIN_DURATION_MS);
    let cursor = narration.startMs;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index] as string;
      const remaining = narration.endMs - cursor;
      const proportional = totalChars > 0 ? (remaining * part.length) / totalChars : remaining;
      const endMs =
        index === parts.length - 1
          ? narration.endMs
          : Math.min(narration.endMs, Math.max(cursor + minDuration, Math.round(cursor + proportional)));
      generated.push({
        id: `${narration.id}-${String(index + 1).padStart(2, "0")}`,
        text: part,
        startMs: cursor,
        endMs,
        ...(narration.sceneId === undefined ? {} : { sceneId: narration.sceneId }),
      });
      cursor = endMs;
    }
  }
  const replace = options.replace !== false;
  const existing = await readCaptions(projectDir);
  const kept = replace
    ? []
    : existing.cues.filter((cue) => {
        const owner = [...generatedOwners].some((id) => cue.id.startsWith(`${id}-`));
        return !owner;
      });
  return writeCaptions(projectDir, [...kept, ...generated]);
};

const parseTimestamp = (value: string): number | null => {
  const match = value.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number((match[4] ?? "0").padEnd(3, "0").slice(0, 3));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
};

/** 解析 SRT 或 VTT；返回从 1 开始的稳定 id `cue-01`。 */
export const parseCaptions = (content: string, format: CaptionFormat): CaptionCue[] => {
  const normalized = content.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");
  const blocks = normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && block !== "WEBVTT" && !block.startsWith("NOTE "));
  const cues: CaptionCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    let timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex] as string;
    const [startRaw, endRaw] = timing.split("-->");
    if (!startRaw || !endRaw) continue;
    const startMs = parseTimestamp(startRaw);
    const endMs = parseTimestamp(endRaw.trim().split(/\s+/)[0] ?? "");
    if (startMs === null || endMs === null || endMs <= startMs) continue;
    const text = lines
      .slice(timingIndex + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!text) continue;
    const index = cues.length + 1;
    cues.push({ id: `cue-${String(index).padStart(2, "0")}`, text, startMs, endMs });
  }
  return cues;
};

const formatTimestamp = (ms: number, separator: "," | "."): string => {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  const pad = (value: number, size = 2): string => String(value).padStart(size, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`;
};

export const formatCaptions = (cues: readonly CaptionCue[], format: CaptionFormat): string => {
  if (format === "vtt") {
    const lines = ["WEBVTT", ""];
    for (const cue of cues) {
      lines.push(`${formatTimestamp(cue.startMs, ".")} --> ${formatTimestamp(cue.endMs, ".")}`);
      lines.push(cue.text);
      lines.push("");
    }
    return lines.join("\n");
  }
  const lines: string[] = [];
  cues.forEach((cue, index) => {
    lines.push(String(index + 1));
    lines.push(`${formatTimestamp(cue.startMs, ",")} --> ${formatTimestamp(cue.endMs, ",")}`);
    lines.push(cue.text);
    lines.push("");
  });
  return lines.join("\n");
};

export const importCaptions = async (
  projectDir: string,
  format: CaptionFormat,
  content: string,
  options: { mode?: "replace" | "merge" } = {},
): Promise<CaptionsDocument> => {
  const incoming = parseCaptions(content, format);
  if (incoming.length === 0) throw new Error(`没有从 ${format.toUpperCase()} 中解析到有效字幕`);
  if (options.mode === "merge") {
    const existing = await readCaptions(projectDir);
    const cues = existing.cues.slice();
    for (const cue of incoming) {
      let id = cue.id;
      let suffix = 2;
      while (cues.some((item) => item.id === id)) id = `cue-${String(suffix++).padStart(2, "0")}`;
      cues.push({ ...cue, id });
    }
    return writeCaptions(projectDir, cues);
  }
  return writeCaptions(projectDir, incoming);
};

export const exportCaptions = async (projectDir: string, format: CaptionFormat): Promise<string> => {
  const document = await readCaptions(projectDir);
  return formatCaptions(document.cues as TimelineCaption[], format);
};
