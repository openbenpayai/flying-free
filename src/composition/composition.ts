/**
 * 可选的多场景源码工程。
 *
 * 简单作品继续只写一份 `page.html`。长作品或需要逐幕精细修改时，把每幕放在
 * `scenes/<id>.html`，用 `composition.json` 声明顺序、基础时长、旁白与声音，再由
 * 组装器生成统一的 `page.html`。scene id 与文件路径稳定，修改第 5 幕不会重写其他幕。
 */
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, atomicWriteJson } from "../shared/fs.ts";
import { resolveInside } from "../shared/path-guard.ts";

export const COMPOSITION_FILE = "composition.json";
export const SCENES_DIR = "scenes";

export type DurationMode = "extend" | "fixed";

export interface SceneNarrationRef {
  id: string;
  /** 相对本幕起点的指定位置；省略时按顺序排在上一句之后。 */
  atMs?: number;
  gapAfterMs?: number;
}

export interface CompositionScene {
  id: string;
  name: string;
  source: string;
  durationMs: number;
  narration: SceneNarrationRef[];
  assets: string[];
  tailMs: number;
}

export interface CompositionMusic {
  path: string;
  gainDb: number;
  duckDb: number;
  fadeInMs: number;
  fadeOutMs: number;
}

export interface CompositionSound {
  id: string;
  path: string;
  sceneId?: string;
  atMs: number;
  gainDb: number;
  fadeInMs: number;
  fadeOutMs: number;
  durationMs?: number;
}

export interface Composition {
  version: 1;
  title?: string;
  durationMode: DurationMode;
  fixedDurationMs?: number;
  scenes: CompositionScene[];
  music?: CompositionMusic;
  sounds: CompositionSound[];
}

export class CompositionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CompositionError";
    this.code = code;
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SOUND_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizePath = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "");

const finiteNumber = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

const optionalNumber = (value: unknown, min: number, max: number, key: string): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new CompositionError("invalid_composition", `${key} 需要在 ${min}–${max} 之间`);
  }
  return Math.round(value);
};

const parseNarration = (value: unknown, sceneIndex: number): SceneNarrationRef[] => {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const raw = typeof item === "string" ? { id: item } : isRecord(item) ? item : null;
    if (!raw || typeof raw.id !== "string" || raw.id.trim() === "") {
      throw new CompositionError("invalid_composition", `scenes[${sceneIndex}].narration[${index}] 缺少 id`);
    }
    const atMs = optionalNumber(raw.atMs, 0, 86_400_000, `scenes[${sceneIndex}].narration[${index}].atMs`);
    const gapAfterMs = optionalNumber(raw.gapAfterMs, 0, 60_000, `scenes[${sceneIndex}].narration[${index}].gapAfterMs`);
    return {
      id: raw.id.trim(),
      ...(atMs === undefined ? {} : { atMs }),
      ...(gapAfterMs === undefined ? {} : { gapAfterMs }),
    };
  });
};

const parseScene = (value: unknown, index: number): CompositionScene => {
  if (!isRecord(value)) throw new CompositionError("invalid_composition", `scenes[${index}] 需要是对象`);
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!ID_RE.test(id)) {
    throw new CompositionError(
      "invalid_scene_id",
      `scenes[${index}].id 不合法：需以字母或数字开头，只含字母、数字、下划线、连字符（最长 64）`,
    );
  }
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : id;
  const source = normalizePath(
    typeof value.source === "string" && value.source.trim() ? value.source.trim() : `scenes/${id}.html`,
  );
  if (!source.startsWith("scenes/") || source.includes("..")) {
    throw new CompositionError("invalid_scene_source", `场景 ${id} 的 source 必须是 scenes/ 下的项目内文件`);
  }
  const durationMs = finiteNumber(value.durationMs, 5_000, 250, 3_600_000);
  const assets = Array.isArray(value.assets)
    ? value.assets
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .map((item) => normalizePath(item.trim()))
    : [];
  return {
    id,
    name,
    source,
    durationMs,
    narration: parseNarration(value.narration, index),
    assets: [...new Set(assets)],
    tailMs: finiteNumber(value.tailMs, 300, 0, 60_000),
  };
};

const parseMusic = (value: unknown): CompositionMusic | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || typeof value.path !== "string" || value.path.trim() === "") {
    throw new CompositionError("invalid_composition", "music 需要包含项目内 path");
  }
  const gainDb = finiteNumber(value.gainDb, -18, -60, 12);
  const duckDb = finiteNumber(value.duckDb, -9, -30, 0);
  return {
    path: normalizePath(value.path.trim()),
    gainDb,
    duckDb,
    fadeInMs: finiteNumber(value.fadeInMs, 250, 0, 30_000),
    fadeOutMs: finiteNumber(value.fadeOutMs, 600, 0, 30_000),
  };
};

const parseSound = (value: unknown, index: number): CompositionSound => {
  if (!isRecord(value)) throw new CompositionError("invalid_composition", `sounds[${index}] 需要是对象`);
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!SOUND_ID_RE.test(id)) throw new CompositionError("invalid_composition", `sounds[${index}].id 不合法`);
  if (typeof value.path !== "string" || value.path.trim() === "") {
    throw new CompositionError("invalid_composition", `sounds[${index}].path 不能为空`);
  }
  const durationMs = optionalNumber(value.durationMs, 1, 3_600_000, `sounds[${index}].durationMs`);
  return {
    id,
    path: normalizePath(value.path.trim()),
    ...(typeof value.sceneId === "string" && value.sceneId.trim() !== "" ? { sceneId: value.sceneId.trim() } : {}),
    atMs: finiteNumber(value.atMs, 0, 0, 86_400_000),
    gainDb: finiteNumber(value.gainDb, -6, -60, 12),
    fadeInMs: finiteNumber(value.fadeInMs, 0, 0, 30_000),
    fadeOutMs: finiteNumber(value.fadeOutMs, 0, 0, 30_000),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
};

/** 把外部 JSON 规范化为稳定结构；未知字段被忽略，错误值给出可定位的错误。 */
export const normalizeComposition = (value: unknown): Composition => {
  if (!isRecord(value)) throw new CompositionError("invalid_composition", "composition.json 需要是对象");
  if (!Array.isArray(value.scenes)) throw new CompositionError("invalid_composition", "scenes 需要是数组");
  const scenes = value.scenes.map(parseScene);
  const seen = new Set<string>();
  for (const scene of scenes) {
    if (seen.has(scene.id)) throw new CompositionError("duplicate_scene_id", `场景 id 重复：${scene.id}`);
    seen.add(scene.id);
  }
  const mode = value.durationMode === "fixed" ? "fixed" : "extend";
  const fixedDurationMs = optionalNumber(value.fixedDurationMs, 250, 3_600_000, "fixedDurationMs");
  if (mode === "fixed" && fixedDurationMs === undefined) {
    throw new CompositionError("invalid_composition", "fixed 模式需要 fixedDurationMs");
  }
  const sounds = Array.isArray(value.sounds) ? value.sounds.map(parseSound) : [];
  const soundIds = new Set<string>();
  for (const sound of sounds) {
    if (soundIds.has(sound.id)) throw new CompositionError("duplicate_sound_id", `音效 id 重复：${sound.id}`);
    soundIds.add(sound.id);
  }
  return {
    version: 1,
    ...(typeof value.title === "string" && value.title.trim() ? { title: value.title.trim() } : {}),
    durationMode: mode,
    ...(fixedDurationMs === undefined ? {} : { fixedDurationMs }),
    scenes,
    ...(parseMusic(value.music) === undefined ? {} : { music: parseMusic(value.music) }),
    sounds,
  };
};

export const readComposition = async (projectDir: string): Promise<Composition | null> => {
  let raw: string;
  try {
    raw = await readFile(join(projectDir, COMPOSITION_FILE), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CompositionError("invalid_composition", "composition.json 不是合法 JSON");
  }
  return normalizeComposition(parsed);
};

export const writeComposition = async (projectDir: string, composition: Composition): Promise<Composition> => {
  const normalized = normalizeComposition(composition);
  await atomicWriteJson(join(projectDir, COMPOSITION_FILE), normalized);
  return normalized;
};

export const ensureComposition = async (
  projectDir: string,
  defaults: { title?: string } = {},
): Promise<Composition> => {
  const existing = await readComposition(projectDir);
  if (existing) return existing;
  const composition: Composition = {
    version: 1,
    ...(defaults.title === undefined ? {} : { title: defaults.title }),
    durationMode: "extend",
    scenes: [],
    sounds: [],
  };
  await writeComposition(projectDir, composition);
  return composition;
};

export const sceneById = (composition: Composition, id: string): CompositionScene | undefined =>
  composition.scenes.find((scene) => scene.id === id);

export const readSceneSource = async (projectDir: string, scene: Pick<CompositionScene, "source">): Promise<string> =>
  readFile(await resolveInside(projectDir, scene.source), "utf8");

export interface UpsertSceneInput {
  id: string;
  name?: string;
  html?: string;
  durationMs?: number;
  narration?: Array<string | SceneNarrationRef>;
  assets?: string[];
  tailMs?: number;
  /** 新场景插入到指定场景之前；省略追加到末尾。 */
  beforeId?: string;
}

/** 新增或更新一幕。只写本幕源码和 composition.json，不触碰其他场景文件。 */
export const upsertScene = async (projectDir: string, input: UpsertSceneInput): Promise<Composition> => {
  const id = input.id.trim();
  if (!ID_RE.test(id)) throw new CompositionError("invalid_scene_id", `场景 id 不合法：${id}`);
  const composition = await ensureComposition(projectDir);
  const index = composition.scenes.findIndex((scene) => scene.id === id);
  const existing = index >= 0 ? composition.scenes[index] : undefined;
  if (input.html !== undefined && input.html.trim() === "") {
    throw new CompositionError("invalid_scene", `场景 ${id} 的 html 不能为空`);
  }
  const source = existing?.source ?? `${SCENES_DIR}/${id}.html`;
  if (input.html !== undefined) {
    const target = await resolveInside(projectDir, source);
    await atomicWriteFile(target, input.html);
  } else if (!existing) {
    throw new CompositionError("scene_source_required", `新增场景 ${id} 需要同时提供 html`);
  }
  const rawScene: Record<string, unknown> = {
    ...(existing ?? {}),
    id,
    name: input.name ?? existing?.name ?? id,
    source,
    durationMs: input.durationMs ?? existing?.durationMs ?? 5_000,
    narration: input.narration ?? existing?.narration ?? [],
    assets: input.assets ?? existing?.assets ?? [],
    tailMs: input.tailMs ?? existing?.tailMs ?? 300,
  };
  const parsed = parseScene(rawScene, index < 0 ? composition.scenes.length : index);
  const scenes = [...composition.scenes];
  if (index >= 0) {
    scenes[index] = parsed;
  } else {
    const insertAt = input.beforeId === undefined ? scenes.length : scenes.findIndex((scene) => scene.id === input.beforeId);
    if (input.beforeId !== undefined && insertAt < 0) {
      throw new CompositionError("scene_not_found", `beforeId 指向的场景不存在：${input.beforeId}`);
    }
    scenes.splice(insertAt < 0 ? scenes.length : insertAt, 0, parsed);
  }
  return writeComposition(projectDir, { ...composition, scenes });
};

export interface UpdateSceneInput {
  name?: string;
  durationMs?: number;
  narration?: Array<string | SceneNarrationRef>;
  assets?: string[];
  tailMs?: number;
}

/** 修改某幕元信息，保留原源码与其他场景。 */
export const updateScene = async (
  projectDir: string,
  id: string,
  patch: UpdateSceneInput,
): Promise<Composition> => {
  const composition = await ensureComposition(projectDir);
  const existing = sceneById(composition, id);
  if (!existing) throw new CompositionError("scene_not_found", `场景不存在：${id}`);
  return upsertScene(projectDir, {
    id,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.durationMs === undefined ? {} : { durationMs: patch.durationMs }),
    ...(patch.narration === undefined ? {} : { narration: patch.narration }),
    ...(patch.assets === undefined ? {} : { assets: patch.assets }),
    ...(patch.tailMs === undefined ? {} : { tailMs: patch.tailMs }),
  });
};

/** 整页写入一个已登记场景的源文件，只改这一幕。 */
export const writeSceneSource = async (projectDir: string, id: string, html: string): Promise<Composition> => {
  const composition = await ensureComposition(projectDir);
  if (!sceneById(composition, id)) throw new CompositionError("scene_not_found", `场景不存在：${id}`);
  return upsertScene(projectDir, { id, html });
};

export const reorderScenes = async (projectDir: string, ids: readonly string[]): Promise<Composition> => {
  const composition = await ensureComposition(projectDir);
  if (ids.length !== composition.scenes.length) {
    throw new CompositionError("invalid_scene_order", "ids 必须包含当前全部场景，且数量一致");
  }
  const byId = new Map(composition.scenes.map((scene) => [scene.id, scene]));
  if (new Set(ids).size !== ids.length || ids.some((id) => !byId.has(id))) {
    throw new CompositionError("invalid_scene_order", "ids 包含重复或不存在的场景");
  }
  return writeComposition(projectDir, {
    ...composition,
    scenes: ids.map((id) => byId.get(id) as CompositionScene),
  });
};

export const removeScene = async (
  projectDir: string,
  id: string,
  options: { deleteSource?: boolean } = {},
): Promise<{ composition: Composition; deletedSource: boolean }> => {
  const composition = await ensureComposition(projectDir);
  const existing = sceneById(composition, id);
  if (!existing) throw new CompositionError("scene_not_found", `场景不存在：${id}`);
  const next = await writeComposition(projectDir, {
    ...composition,
    scenes: composition.scenes.filter((scene) => scene.id !== id),
    sounds: composition.sounds.filter((sound) => sound.sceneId !== id),
  });
  let deletedSource = false;
  if (options.deleteSource !== false && !next.scenes.some((scene) => scene.source === existing.source)) {
    const target = await resolveInside(projectDir, existing.source);
    const info = await stat(target).catch(() => undefined);
    if (info?.isFile()) {
      await rm(target, { force: true });
      deletedSource = true;
    }
  }
  return { composition: next, deletedSource };
};
