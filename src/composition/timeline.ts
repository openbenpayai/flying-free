/**
 * 统一时间轴：由 composition、实测旁白时长与字幕生成画面、声音、字幕共用的绝对时间。
 *
 * 默认 `extend` 规则只扩不缩：旁白变长时自动延长本幕，后续场景整体顺延；旁白变短不会
 * 压缩原本的镜头节奏。`fixed` 模式不做静默截断，旁白溢出或总时长不等于固定片长都会作为
 * 明确冲突返回。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_DURATION_MS } from "../render/export.ts";
import type { Composition, CompositionScene, SceneNarrationRef } from "./composition.ts";

export const DEFAULT_SCENE_TAIL_MS = 300;
export const DEFAULT_MUSIC_GAIN_DB = -18;
export const DEFAULT_MUSIC_DUCK_DB = -9;

export interface NarrationManifestSegment {
  id: string;
  text?: string;
  /** 上屏字幕文案（缺省用 text） */
  caption?: string;
  /** 可选场景归属（单页项目生成字幕时使用） */
  sceneId?: string;
  file: string;
  durationMs: number;
  startMs?: number;
  endMs?: number;
  voice?: string;
}

export interface NarrationManifestLike {
  version?: number;
  gapMs?: number;
  segments: NarrationManifestSegment[];
}

export interface TimelineNarration {
  id: string;
  sceneId: string;
  path: string;
  text?: string;
  /** 上屏字幕文案（缺省用 text） */
  caption?: string;
  durationMs: number;
  /** 场景局部起点。 */
  localStartMs: number;
  /** 作品绝对起点。 */
  startMs: number;
  endMs: number;
}

export interface TimelineScene {
  id: string;
  name: string;
  source: string;
  startMs: number;
  endMs: number;
  localDurationMs: number;
  plannedDurationMs: number;
  requiredDurationMs: number;
  narration: TimelineNarration[];
  previewAtMs: number;
  assets: string[];
}

export interface TimelineMusic {
  path: string;
  gainDb: number;
  duckDb: number;
  fadeInMs: number;
  fadeOutMs: number;
}

export interface TimelineSound {
  id: string;
  path: string;
  startMs: number;
  gainDb: number;
  fadeInMs: number;
  fadeOutMs: number;
  durationMs?: number;
  sceneId?: string;
  localAtMs?: number;
}

export interface TimelineCaption {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  sceneId?: string;
}

export interface TimelineConflict {
  code:
    | "no_scenes"
    | "duplicate_scene_id"
    | "missing_narration"
    | "duplicate_narration"
    | "narration_overflow"
    | "fixed_duration_mismatch"
    | "duration_limit"
    | "missing_sound_scene"
    | "missing_scene_source"
    | "invalid_caption";
  message: string;
  sceneId?: string;
  narrationId?: string;
  soundId?: string;
  captionId?: string;
  details?: Record<string, unknown>;
}

export interface Timeline {
  durationMode: "extend" | "fixed";
  durationMs: number;
  scenes: TimelineScene[];
  voice: TimelineNarration[];
  music?: TimelineMusic;
  sounds: TimelineSound[];
  captions: TimelineCaption[];
  gapMs: number;
  conflicts: TimelineConflict[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeNarrationRef = (value: string | SceneNarrationRef): SceneNarrationRef =>
  typeof value === "string" ? { id: value } : value;

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
};

/** 读取 `assets/narration.json`；文件缺失或损坏时返回空清单，不伪造时长。 */
export const readNarrationManifest = async (projectDir: string): Promise<NarrationManifestLike> => {
  const parsed = await readJson(join(projectDir, "assets", "narration.json"));
  if (!isRecord(parsed) || !Array.isArray(parsed.segments)) return { segments: [], gapMs: 120 };
  const segments: NarrationManifestSegment[] = [];
  for (const raw of parsed.segments) {
    if (!isRecord(raw)) continue;
    if (
      typeof raw.id !== "string" ||
      typeof raw.file !== "string" ||
      typeof raw.durationMs !== "number" ||
      !Number.isFinite(raw.durationMs) ||
      raw.durationMs <= 0
    ) {
      continue;
    }
    segments.push({
      id: raw.id,
      file: raw.file,
      durationMs: Math.round(raw.durationMs),
      ...(typeof raw.text === "string" ? { text: raw.text } : {}),
      ...(typeof raw.caption === "string" && raw.caption.trim() !== "" ? { caption: raw.caption } : {}),
      ...(typeof raw.sceneId === "string" && raw.sceneId.trim() !== "" ? { sceneId: raw.sceneId } : {}),
      ...(typeof raw.startMs === "number" ? { startMs: raw.startMs } : {}),
      ...(typeof raw.endMs === "number" ? { endMs: raw.endMs } : {}),
      ...(typeof raw.voice === "string" ? { voice: raw.voice } : {}),
    });
  }
  return {
    version: typeof parsed.version === "number" ? parsed.version : 1,
    gapMs:
      typeof parsed.gapMs === "number" && Number.isFinite(parsed.gapMs)
        ? Math.max(0, Math.round(parsed.gapMs))
        : 120,
    segments,
  };
};

export interface ReadCaptionsOptions {
  /** 缺省读取 `captions/captions.json`。 */
  captions?: readonly TimelineCaption[];
}

export const readCaptionCues = async (projectDir: string): Promise<TimelineCaption[]> => {
  const parsed = await readJson(join(projectDir, "captions", "captions.json"));
  if (!isRecord(parsed) || !Array.isArray(parsed.cues)) return [];
  const cues: TimelineCaption[] = [];
  for (const raw of parsed.cues) {
    if (!isRecord(raw)) continue;
    // 保留时间范围非法的字幕：交给时间轴冲突与 lint 明确报错，读取阶段不能静默过滤成「没问题」
    if (
      typeof raw.id !== "string" ||
      typeof raw.text !== "string" ||
      typeof raw.startMs !== "number" ||
      typeof raw.endMs !== "number" ||
      !Number.isFinite(raw.startMs) ||
      !Number.isFinite(raw.endMs)
    ) {
      continue;
    }
    cues.push({
      id: raw.id,
      text: raw.text,
      startMs: Math.round(raw.startMs),
      endMs: Math.round(raw.endMs),
      ...(typeof raw.sceneId === "string" && raw.sceneId ? { sceneId: raw.sceneId } : {}),
    });
  }
  return cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

export interface BuildTimelineOptions {
  narration?: NarrationManifestLike;
  captions?: readonly TimelineCaption[];
  gapMs?: number;
  /** 使用 composition 中已有 scenes 的 durationMs 作为计划时长。 */
  scenes?: readonly CompositionScene[];
}

export const buildTimeline = async (
  projectDir: string,
  composition: Composition,
  options: BuildTimelineOptions = {},
): Promise<Timeline> => {
  const narrationManifest = options.narration ?? (await readNarrationManifest(projectDir));
  const gapMs = options.gapMs ?? narrationManifest.gapMs ?? 120;
  const captions = [...(options.captions ?? (await readCaptionCues(projectDir)))];
  const byNarration = new Map(narrationManifest.segments.map((segment) => [segment.id, segment]));
  const conflicts: TimelineConflict[] = [];
  const scenes: TimelineScene[] = [];
  const voice: TimelineNarration[] = [];
  const usedNarrationIds = new Set<string>();
  let cursor = 0;
  const sourceScenes = options.scenes ?? composition.scenes;

  if (sourceScenes.length === 0) {
    conflicts.push({ code: "no_scenes", message: "composition.json 还没有场景" });
  }

  for (const scene of sourceScenes) {
    const plannedDurationMs = Math.max(1, Math.round(scene.durationMs));
    const sceneNarration: TimelineNarration[] = [];
    const refs = scene.narration.map(normalizeNarrationRef);
    let localCursor = 0;
    for (const ref of refs) {
      const segment = byNarration.get(ref.id);
      if (!segment) {
        conflicts.push({
          code: "missing_narration",
          sceneId: scene.id,
          narrationId: ref.id,
          message: `场景「${scene.name}」引用的旁白不存在：${ref.id}；先用 synth_voice 合成该句或移除引用`,
        });
        continue;
      }
      if (usedNarrationIds.has(ref.id)) {
        conflicts.push({
          code: "duplicate_narration",
          sceneId: scene.id,
          narrationId: ref.id,
          message: `旁白 ${ref.id} 被多个位置引用；同一条声音不能在时间轴上重复排程`,
        });
        continue;
      }
      usedNarrationIds.add(ref.id);
      const localStartMs = ref.atMs ?? localCursor;
      const globalStartMs = cursor + localStartMs;
      const globalEndMs = globalStartMs + segment.durationMs;
      const item: TimelineNarration = {
        id: segment.id,
        sceneId: scene.id,
        path: segment.file,
        ...(segment.text === undefined ? {} : { text: segment.text }),
        ...(segment.caption === undefined ? {} : { caption: segment.caption }),
        durationMs: segment.durationMs,
        localStartMs,
        startMs: globalStartMs,
        endMs: globalEndMs,
      };
      sceneNarration.push(item);
      voice.push(item);
      localCursor = Math.max(localCursor, localStartMs + segment.durationMs + (ref.gapAfterMs ?? gapMs));
    }
    const lastEnd = sceneNarration.reduce((end, item) => Math.max(end, item.localStartMs + item.durationMs), 0);
    const requiredDurationMs = sceneNarration.length > 0 ? lastEnd + scene.tailMs : 0;
    const localDurationMs =
      composition.durationMode === "fixed"
        ? plannedDurationMs
        : Math.max(plannedDurationMs, requiredDurationMs);
    if (composition.durationMode === "fixed" && requiredDurationMs > plannedDurationMs) {
      conflicts.push({
        code: "narration_overflow",
        sceneId: scene.id,
        message:
          `场景「${scene.name}」旁白与尾留需要 ${requiredDurationMs}ms，但固定布局只有 ${plannedDurationMs}ms；` +
          "请加长本幕、换更短文案，或改回 extend 自动扩幕",
        details: { requiredDurationMs, plannedDurationMs, overflowMs: requiredDurationMs - plannedDurationMs },
      });
    }
    const startMs = cursor;
    const endMs = startMs + localDurationMs;
    scenes.push({
      id: scene.id,
      name: scene.name,
      source: scene.source,
      startMs,
      endMs,
      localDurationMs,
      plannedDurationMs,
      requiredDurationMs,
      narration: sceneNarration,
      previewAtMs: startMs + Math.min(500, Math.max(0, localDurationMs * 0.3)),
      assets: [...scene.assets],
    });
    cursor = endMs;
  }

  if (composition.durationMode === "fixed" && composition.fixedDurationMs !== undefined && cursor !== composition.fixedDurationMs) {
    conflicts.push({
      code: "fixed_duration_mismatch",
      message:
        `固定片长是 ${composition.fixedDurationMs}ms，但各场景计划时长合计 ${cursor}ms；` +
        "固定模式不做静默缩放或截断，请调整场景 durationMs",
      details: { fixedDurationMs: composition.fixedDurationMs, sceneTotalMs: cursor, differenceMs: cursor - composition.fixedDurationMs },
    });
  }
  if (cursor > MAX_DURATION_MS) {
    conflicts.push({
      code: "duration_limit",
      message: `组合作品时长 ${cursor}ms 超过 ${MAX_DURATION_MS}ms（5 分钟）上限；请拆分作品或缩短分幕`,
      details: { durationMs: cursor, maxDurationMs: MAX_DURATION_MS },
    });
  }

  const sounds: TimelineSound[] = [];
  const sceneMap = new Map(scenes.map((scene) => [scene.id, scene]));
  for (const sound of composition.sounds) {
    let startMs = sound.atMs;
    let localAtMs: number | undefined;
    if (sound.sceneId !== undefined) {
      const scene = sceneMap.get(sound.sceneId);
      if (!scene) {
        conflicts.push({
          code: "missing_sound_scene",
          soundId: sound.id,
          message: `音效 ${sound.id} 指向不存在的场景：${sound.sceneId}`,
        });
        continue;
      }
      localAtMs = sound.atMs;
      startMs = scene.startMs + sound.atMs;
    }
    sounds.push({
      id: sound.id,
      path: sound.path,
      startMs,
      gainDb: sound.gainDb,
      fadeInMs: sound.fadeInMs,
      fadeOutMs: sound.fadeOutMs,
      ...(sound.durationMs === undefined ? {} : { durationMs: sound.durationMs }),
      ...(sound.sceneId === undefined ? {} : { sceneId: sound.sceneId }),
      ...(localAtMs === undefined ? {} : { localAtMs }),
    });
  }

  for (const cue of captions) {
    if (cue.startMs < 0 || cue.endMs <= cue.startMs || cue.endMs > cursor + 1) {
      conflicts.push({
        code: "invalid_caption",
        captionId: cue.id,
        message: `字幕 ${cue.id} 的范围 ${cue.startMs}–${cue.endMs}ms 超出作品时长或为空`,
      });
    }
    if (cue.sceneId !== undefined && !sceneMap.has(cue.sceneId)) {
      conflicts.push({
        code: "invalid_caption",
        captionId: cue.id,
        message: `字幕 ${cue.id} 指向不存在的场景：${cue.sceneId}`,
      });
    }
  }
  captions.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  voice.sort((a, b) => a.startMs - b.startMs);
  sounds.sort((a, b) => a.startMs - b.startMs);

  const music = composition.music
    ? {
        path: composition.music.path,
        gainDb: composition.music.gainDb,
        duckDb: composition.music.duckDb,
        fadeInMs: composition.music.fadeInMs,
        fadeOutMs: composition.music.fadeOutMs,
      }
    : undefined;
  return {
    durationMode: composition.durationMode,
    durationMs: cursor,
    scenes,
    voice,
    ...(music === undefined ? {} : { music }),
    sounds,
    captions,
    gapMs,
    conflicts,
  };
};

export const assertTimeline = (timeline: Timeline): Timeline => {
  if (timeline.conflicts.length > 0) {
    const first = timeline.conflicts[0] as TimelineConflict;
    const error = new Error(timeline.conflicts.map((item) => item.message).join("；"));
    (error as Error & { code?: string; conflicts?: TimelineConflict[] }).code = first.code;
    (error as Error & { conflicts?: TimelineConflict[] }).conflicts = timeline.conflicts;
    throw error;
  }
  return timeline;
};
