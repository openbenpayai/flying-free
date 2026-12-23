/**
 * MCP 项目状态与创作能力：记录项目产物（需求简报、方向草稿、成片、自检结果），
 * 向宿主 Agent 返回客观事实——项目里有什么、缺什么、质量检查过没有。
 *
 * 设计约定：
 * - 不规定创作顺序，也不做阶段拦闸：write_page / edit_page / render_video 不要求先确认或选稿；
 * - save_brief 保存需求与最终确认的创作方案（confirmed / confirmedBy / 需求来源 / 内容安排），
 *   作为后续制作与验收的依据，但不生成待用户确认的决定，也不阻断调用；
 * - save_drafts 可选，不会自动生成待用户确认的决定；
 * - 不再维护五阶段状态机与待确认决定；
 * - 每次调用都从磁盘重新加载（不缓存），宿主重启或用户隔几小时回来都能续上。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { resolveInside } from "../shared/path-guard.ts";
import { atomicWriteFile, atomicWriteJson } from "../shared/fs.ts";
import { PAGE_FILE, findVideoFile } from "../artifacts.ts";
import {
  isProjectId,
  readDrafts,
  readProjectMeta,
  writeProjectMeta,
  type Drafts,
} from "../project/project.ts";
import { specOfSize } from "../render/specs.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";
import { readComposition } from "../composition/composition.ts";
import { buildTimeline, readNarrationManifest, type Timeline } from "../composition/timeline.ts";
import {
  QUALITY_LAYERS,
  type QualityAuditSummary,
  type QualityStatus,
} from "../quality/report.ts";

/** 工具层结构化错误：服务端转成 `{ success:false, code, message, ... }` 的 JSON 文本。 */
export class McpToolError extends Error {
  readonly code: string;
  readonly extra: Record<string, unknown>;

  constructor(code: string, message: string, options: { extra?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "McpToolError";
    this.code = code;
    this.extra = options.extra ?? {};
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const normalizeProjectPath = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "");

const writeJsonAtomic = async (file: string, value: unknown): Promise<void> => {
  await atomicWriteJson(file, value);
};

const hashOf = (content: string | Buffer): string => createHash("sha1").update(content).digest("hex");

/* ───────── brief.json ───────── */

export interface McpBrief extends Record<string, unknown> {
  title?: string;
}

export const readBrief = async (projectDir: string): Promise<McpBrief | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, "brief.json"), "utf8"));
    return isRecord(parsed) ? (parsed as McpBrief) : null;
  } catch {
    return null;
  }
};

/* ───────── 自检质量记录（.ff/quality.json） ───────── */

export const QUALITY_FILE = join(".ff", "quality.json");

export interface QualityRecord {
  /** 被检查的入口页面（项目内相对路径，如 page.html / drafts/A.html） */
  entry: string;
  /** 被检查时页面内容的 sha1：页面一改，检查结果就过期 */
  hash: string;
  /** 被检查时的完整依赖指纹（源码 + 素材）；新记录优先用它判断过期 */
  fingerprint?: string;
  checkedAt: number;
  errors: number;
  blockedRequests: number;
  warnings: number;
  width: number;
  height: number;
  durationMs: number;
  frames: number;
  /** 四层自动审计摘要；旧记录可能没有 */
  audit?: QualityAuditSummary;
}

interface QualityFile {
  version: 1;
  checks: Record<string, QualityRecord>;
}

/** 给宿主 Agent 看的客观质量状态：当前 page.html 是否已自检、有没有报错。 */
export interface QualityState {
  checked: boolean;
  errors: number | null;
  blockedRequests?: number;
  warnings?: number;
  checkedAt?: number;
  /** 四层质量摘要；旧版自检记录没有 */
  audit?: QualityAuditSummary;
  /** 曾经检查过，但页面之后又改动了 */
  stale?: boolean;
}

export interface QualityCheckSummary {
  pageErrors: readonly string[];
  blockedRequests: readonly string[];
  warnings: readonly string[];
  width: number;
  height: number;
  durationMs: number;
  frames: number;
  audit?: QualityAuditSummary;
}

const QUALITY_LIMIT = 20;

const isQualityStatus = (value: unknown): value is QualityStatus =>
  value === "pass" || value === "warning" || value === "fail";

const parseQualityAudit = (value: unknown): QualityAuditSummary | undefined => {
  if (
    !isRecord(value) ||
    !isQualityStatus(value.overall) ||
    !Number.isInteger(value.issueCount) ||
    (value.issueCount as number) < 0 ||
    value.visualReviewRequired !== true ||
    !isRecord(value.layers)
  ) {
    return undefined;
  }
  const layers = {} as QualityAuditSummary["layers"];
  for (const name of QUALITY_LAYERS) {
    const layer = value.layers[name];
    if (
      !isRecord(layer) ||
      !isQualityStatus(layer.status) ||
      !Number.isInteger(layer.errors) ||
      (layer.errors as number) < 0 ||
      !Number.isInteger(layer.warnings) ||
      (layer.warnings as number) < 0
    ) {
      return undefined;
    }
    layers[name] = {
      status: layer.status,
      errors: layer.errors as number,
      warnings: layer.warnings as number,
    };
  }
  return {
    overall: value.overall,
    issueCount: value.issueCount as number,
    visualReviewRequired: true,
    layers,
  };
};

const parseQualityRecord = (value: unknown): QualityRecord | undefined => {
  if (!isRecord(value)) return undefined;
  const entry = typeof value.entry === "string" && value.entry.trim() !== "" ? normalizeProjectPath(value.entry) : undefined;
  const hash = typeof value.hash === "string" ? value.hash : undefined;
  if (!entry || !hash) return undefined;
  const count = (key: string): number => (typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : 0);
  const audit = parseQualityAudit(value.audit);
  return {
    entry,
    hash,
    ...(typeof value.fingerprint === "string" && value.fingerprint !== "" ? { fingerprint: value.fingerprint } : {}),
    checkedAt: count("checkedAt"),
    errors: count("errors"),
    blockedRequests: count("blockedRequests"),
    warnings: count("warnings"),
    width: count("width"),
    height: count("height"),
    durationMs: count("durationMs"),
    frames: count("frames"),
    ...(audit === undefined ? {} : { audit }),
  };
};

const readQualityFile = async (projectDir: string): Promise<QualityFile> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, QUALITY_FILE), "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.checks)) return { version: 1, checks: {} };
    const checks: Record<string, QualityRecord> = {};
    for (const value of Object.values(parsed.checks)) {
      const record = parseQualityRecord(value);
      if (record) checks[record.entry] = record;
    }
    return { version: 1, checks };
  } catch {
    return { version: 1, checks: {} };
  }
};

/** 记录一次 preview_sheet 自检结果；页面内容读取失败时不记录（返回 null）。 */
export const recordQualityCheck = async (
  projectDir: string,
  entry: string,
  summary: QualityCheckSummary,
  now = Date.now(),
): Promise<QualityRecord | null> => {
  const normalized = normalizeProjectPath(entry);
  let content: Buffer;
  try {
    content = await readFile(await resolveInside(projectDir, normalized));
  } catch {
    return null;
  }
  const record: QualityRecord = {
    entry: normalized,
    hash: hashOf(content),
    fingerprint: (await calculateProjectFingerprint(projectDir)).fingerprint,
    checkedAt: now,
    errors: summary.pageErrors.length,
    blockedRequests: summary.blockedRequests.length,
    warnings: summary.warnings.length,
    width: summary.width,
    height: summary.height,
    durationMs: summary.durationMs,
    frames: summary.frames,
    ...(summary.audit === undefined ? {} : { audit: summary.audit }),
  };
  const file = join(projectDir, QUALITY_FILE);
  const existing = await readQualityFile(projectDir);
  const merged = { ...existing.checks, [normalized]: record };
  const kept = Object.values(merged)
    .sort((a, b) => a.checkedAt - b.checkedAt)
    .slice(-QUALITY_LIMIT);
  await writeJsonAtomic(file, {
    version: 1,
    checks: Object.fromEntries(kept.map((item) => [item.entry, item])),
  });
  return record;
};

/** 最近一次针对某入口的自检记录（不管是否过期）；没有返回 null。 */
export const readQualityRecord = async (projectDir: string, entry = PAGE_FILE): Promise<QualityRecord | null> => {
  const file = await readQualityFile(projectDir);
  return file.checks[normalizeProjectPath(entry)] ?? null;
};

/** 当前 page.html 的质量状态：内容与检查记录不一致时视为未检查（stale）。 */
export const readQualityState = async (projectDir: string, entry = PAGE_FILE): Promise<QualityState> => {
  const record = await readQualityRecord(projectDir, entry);
  if (!record) return { checked: false, errors: null };
  if (record.fingerprint !== undefined) {
    const current = (await calculateProjectFingerprint(projectDir)).fingerprint;
    if (current !== record.fingerprint) {
      return { checked: false, errors: null, stale: true, checkedAt: record.checkedAt };
    }
    return {
      checked: true,
      errors: record.errors,
      blockedRequests: record.blockedRequests,
      warnings: record.warnings,
      checkedAt: record.checkedAt,
      ...(record.audit === undefined ? {} : { audit: record.audit }),
    };
  }
  let content: Buffer | undefined;
  try {
    content = await readFile(await resolveInside(projectDir, normalizeProjectPath(entry)));
  } catch {
    content = undefined;
  }
  if (!content || hashOf(content) !== record.hash) {
    return { checked: false, errors: null, stale: true, checkedAt: record.checkedAt };
  }
  return {
    checked: true,
    errors: record.errors,
    blockedRequests: record.blockedRequests,
    warnings: record.warnings,
    checkedAt: record.checkedAt,
    ...(record.audit === undefined ? {} : { audit: record.audit }),
  };
};

/* ───────── 成片与页面内容的关联（.ff/export.json） ───────── */

export const EXPORT_FILE = join(".ff", "export.json");

export interface ExportRecord {
  /** 成片相对路径 */
  mp4: string;
  /** 导出时 page.html 的内容 sha1 */
  pageHash: string;
  /** 导出开始时捕获的完整依赖指纹；旧记录没有时退回 pageHash */
  fingerprint?: string;
  /** 成片真实宽高（导出时记录，供展示页在无法读取 MP4 时回退） */
  width?: number;
  height?: number;
  durationMs: number;
  exportedAt: number;
  /** 交付规格 key（如 `16x9-1080p`）；旧记录按宽高推断 */
  spec?: string;
}

export interface VideoFreshness {
  /** 成片导出后页面又被修改过（成片是旧版本） */
  stale: boolean;
  exportedAt?: number;
}

const parseExportRecord = (value: unknown): ExportRecord | undefined => {
  if (!isRecord(value)) return undefined;
  const mp4 = typeof value.mp4 === "string" && value.mp4.trim() !== "" ? normalizeProjectPath(value.mp4) : undefined;
  const pageHash = typeof value.pageHash === "string" && value.pageHash !== "" ? value.pageHash : undefined;
  if (!mp4 || !pageHash) return undefined;
  return {
    mp4,
    pageHash,
    ...(typeof value.fingerprint === "string" && value.fingerprint !== "" ? { fingerprint: value.fingerprint } : {}),
    ...(typeof value.width === "number" && Number.isInteger(value.width) && value.width > 0 ? { width: value.width } : {}),
    ...(typeof value.height === "number" && Number.isInteger(value.height) && value.height > 0 ? { height: value.height } : {}),
    durationMs: typeof value.durationMs === "number" && Number.isFinite(value.durationMs) ? value.durationMs : 0,
    exportedAt: typeof value.exportedAt === "number" && Number.isFinite(value.exportedAt) ? value.exportedAt : 0,
    ...(typeof value.spec === "string" && value.spec.trim() !== "" ? { spec: value.spec.trim() } : {}),
  };
};

export const readExportRecord = async (projectDir: string): Promise<ExportRecord | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, EXPORT_FILE), "utf8"));
    return isRecord(parsed) ? (parseExportRecord(parsed.last) ?? null) : null;
  } catch {
    return null;
  }
};

/**
 * 读取全部规格的成片导出记录（`exports[specKey]`）。
 * 兼容旧项目：只有 `last` 一条时按成片宽高推断规格 key 后返回。
 */
export const readExportRecords = async (projectDir: string): Promise<Record<string, ExportRecord>> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, EXPORT_FILE), "utf8"));
    if (!isRecord(parsed)) return {};
    const records: Record<string, ExportRecord> = {};
    if (isRecord(parsed.exports)) {
      for (const [key, value] of Object.entries(parsed.exports)) {
        const record = parseExportRecord(value);
        if (record) records[record.spec ?? key] = record;
      }
    }
    const last = parseExportRecord(parsed.last);
    if (last) {
      const key = last.spec ?? specOfSize(last.width, last.height)?.key;
      if (key) {
        if (!records[key]) records[key] = { ...last, spec: key };
      } else if (!Object.values(records).some((record) => record.mp4 === last.mp4)) {
        records[`legacy:${last.mp4}`] = last;
      }
    }
    return records;
  } catch {
    return {};
  }
};

/** 导出成功后记录「这份成片对应哪一版页面内容」；页面不存在时不记录（返回 null）。 */
export const recordExport = async (
  projectDir: string,
  input: { mp4: string; durationMs: number; width?: number; height?: number; spec?: string; fingerprint?: string },
  now = Date.now(),
): Promise<ExportRecord | null> => {
  let pageContent: Buffer;
  try {
    pageContent = await readFile(join(projectDir, PAGE_FILE));
  } catch {
    return null;
  }
  const spec = input.spec ?? specOfSize(input.width, input.height)?.key;
  const record: ExportRecord = {
    mp4: normalizeProjectPath(input.mp4),
    pageHash: hashOf(pageContent),
    fingerprint: input.fingerprint ?? (await calculateProjectFingerprint(projectDir)).fingerprint,
    ...(typeof input.width === "number" && Number.isInteger(input.width) && input.width > 0 ? { width: input.width } : {}),
    ...(typeof input.height === "number" && Number.isInteger(input.height) && input.height > 0 ? { height: input.height } : {}),
    durationMs: input.durationMs,
    exportedAt: now,
    ...(spec === undefined ? {} : { spec }),
  };
  const existing = await readExportRecords(projectDir);
  const exports = { ...existing };
  if (spec !== undefined) exports[spec] = record;
  await writeJsonAtomic(join(projectDir, EXPORT_FILE), {
    version: 2,
    last: record,
    ...(Object.keys(exports).length > 0 ? { exports } : {}),
  });
  return record;
};

/** 当前 page.html 的内容摘要；没有页面返回 null。 */
export const readPageHash = async (projectDir: string): Promise<string | null> => {
  try {
    return hashOf(await readFile(join(projectDir, PAGE_FILE)));
  } catch {
    return null;
  }
};

/**
 * 成片是否落后于当前页面：有导出记录时按内容摘要比较（不依赖文件时间），
 * 旧项目没有记录时退回比较 page.html 与成片的修改时间。
 */
export const readVideoFreshness = async (projectDir: string, video: string | null): Promise<VideoFreshness> => {
  if (video === null) return { stale: false };
  const pagePath = join(projectDir, PAGE_FILE);
  let pageContent: Buffer | undefined;
  try {
    pageContent = await readFile(pagePath);
  } catch {
    pageContent = undefined;
  }
  const record = await readExportRecord(projectDir);
  if (record && record.mp4 === normalizeProjectPath(video)) {
    if (record.fingerprint !== undefined) {
      const current = (await calculateProjectFingerprint(projectDir)).fingerprint;
      return {
        stale: current !== record.fingerprint,
        ...(record.exportedAt > 0 ? { exportedAt: record.exportedAt } : {}),
      };
    }
    return {
      stale: pageContent !== undefined && hashOf(pageContent) !== record.pageHash,
      ...(record.exportedAt > 0 ? { exportedAt: record.exportedAt } : {}),
    };
  }
  if (pageContent === undefined) return { stale: false };
  const [pageInfo, videoInfo] = await Promise.all([
    stat(pagePath).catch(() => undefined),
    stat(join(projectDir, video)).catch(() => undefined),
  ]);
  const stale =
    pageInfo?.isFile() === true && videoInfo?.isFile() === true && pageInfo.mtimeMs > videoInfo.mtimeMs + 1000;
  return { stale };
};

/* ───────── 项目状态（客观事实） ───────── */

export interface DraftSummary {
  id: string;
  name: string;
  file: string;
  description?: string;
  recommended?: boolean;
  selected?: boolean;
}

export interface ProjectArtifacts {
  /** 有正式页面时为 "page.html"，没有为 null */
  page: string | null;
  /** 成片相对路径，没有为 null */
  video: string | null;
  /** 成片是否落后于当前 page.html（页面在导出后又改过）；没有成片时省略 */
  videoStale?: boolean;
  drafts: DraftSummary[];
  selectedDraft: string | null;
}

export interface ProjectState {
  project: string;
  title: string;
  brief: McpBrief | null;
  artifacts: ProjectArtifacts;
  quality: QualityState;
  previewUrl?: string;
}

const sameDraft = (a: string, b: string): boolean => a === b || a.toUpperCase() === b.toUpperCase();

export const getProjectState = async (
  projectDir: string,
  projectId: string,
  options: { previewUrl?: string } = {},
): Promise<ProjectState> => {
  const [brief, drafts, meta, video, quality] = await Promise.all([
    readBrief(projectDir),
    readDrafts(projectDir),
    readProjectMeta(projectDir, projectId),
    findVideoFile(projectDir),
    readQualityState(projectDir),
  ]);
  const hasPage = existsSync(join(projectDir, PAGE_FILE));
  const selectedDraft = drafts?.selected ?? null;
  const title = (typeof brief?.title === "string" && brief.title.trim()) || meta.title || projectId;
  const freshness = await readVideoFreshness(projectDir, video);
  return {
    project: projectId,
    title,
    brief,
    artifacts: {
      page: hasPage ? PAGE_FILE : null,
      video,
      ...(video === null ? {} : { videoStale: freshness.stale }),
      drafts: (drafts?.versions ?? []).map((version) => ({
        id: version.id,
        name: version.name,
        file: version.file ?? `drafts/${version.id}.html`,
        ...(version.description ? { description: version.description } : {}),
        ...(version.recommended ? { recommended: true } : {}),
        ...(selectedDraft !== null && sameDraft(selectedDraft, version.id) ? { selected: true } : {}),
      })),
      selectedDraft,
    },
    quality,
    ...(options.previewUrl === undefined ? {} : { previewUrl: options.previewUrl }),
  };
};

/* ───────── 视觉验收记录（.ff/visual-review.json） ───────── */

export const VISUAL_REVIEW_FILE = join(".ff", "visual-review.json");

export interface VisualReviewState {
  confirmed: boolean;
  stale?: boolean;
  confirmedAt?: number;
  note?: string;
}

interface VisualReviewRecord {
  fingerprint: string;
  confirmedAt: number;
  note?: string;
}

const readVisualReviewRecord = async (projectDir: string): Promise<VisualReviewRecord | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, VISUAL_REVIEW_FILE), "utf8"));
    if (!isRecord(parsed)) return null;
    if (typeof parsed.fingerprint !== "string" || parsed.fingerprint === "") return null;
    if (typeof parsed.confirmedAt !== "number" || !Number.isFinite(parsed.confirmedAt)) return null;
    return {
      fingerprint: parsed.fingerprint,
      confirmedAt: parsed.confirmedAt,
      ...(typeof parsed.note === "string" && parsed.note.trim() !== "" ? { note: parsed.note.trim() } : {}),
    };
  } catch {
    return null;
  }
};

/** 视觉验收状态来自实际记录：没记录过或项目已改动都视为未确认。 */
export const readVisualReview = async (projectDir: string): Promise<VisualReviewState> => {
  const record = await readVisualReviewRecord(projectDir);
  if (!record) return { confirmed: false };
  const current = (await calculateProjectFingerprint(projectDir)).fingerprint;
  if (record.fingerprint !== current) {
    return {
      confirmed: false,
      stale: true,
      confirmedAt: record.confirmedAt,
      ...(record.note === undefined ? {} : { note: record.note }),
    };
  }
  return {
    confirmed: true,
    confirmedAt: record.confirmedAt,
    ...(record.note === undefined ? {} : { note: record.note }),
  };
};

export const recordVisualReview = async (projectDir: string, note?: string): Promise<VisualReviewState> => {
  const fingerprint = (await calculateProjectFingerprint(projectDir)).fingerprint;
  const confirmedAt = Date.now();
  const trimmed = note?.trim();
  await writeJsonAtomic(join(projectDir, VISUAL_REVIEW_FILE), {
    version: 1,
    fingerprint,
    confirmedAt,
    ...(trimmed ? { note: trimmed } : {}),
  });
  return { confirmed: true, confirmedAt, ...(trimmed ? { note: trimmed } : {}) };
};

/* ───────── 恢复工作用的精简摘要 ───────── */

export interface ProjectResume {
  success: true;
  project: string;
  title: string;
  briefConfirmed: boolean;
  durationMs: number | null;
  scenes: number | null;
  voiceReady: boolean;
  audioReady: boolean;
  compositionBuilt: boolean;
  quality: {
    automatic: "pass" | "warning" | "fail" | "unchecked";
    stale: boolean;
    checkedAt?: number;
  };
  visualReview: VisualReviewState;
  remaining: string[];
  previewUrl?: string;
}

const statusFromRecord = (record: QualityRecord): "pass" | "warning" | "fail" =>
  record.audit?.overall ?? (record.errors > 0 ? "fail" : record.warnings > 0 ? "warning" : "pass");

const fileExists = (projectDir: string, relativePath: string): boolean => {
  try {
    return existsSync(join(projectDir, normalizeProjectPath(relativePath)));
  } catch {
    return false;
  }
};

/**
 * 上下文压缩 / 隔一段时间回来时用：不返回完整 brief 与时间轴，只回答
 * 「做到哪一步、哪些资源就绪、自动质量与视觉验收什么状态、还剩什么」。
 */
export const getProjectResume = async (
  projectDir: string,
  projectId: string,
  options: { previewUrl?: string } = {},
): Promise<ProjectResume> => {
  const [brief, meta, video, qualityState, qualityRecord, visualReview, composition, manifest, pageContent] =
    await Promise.all([
      readBrief(projectDir),
      readProjectMeta(projectDir, projectId),
      findVideoFile(projectDir),
      readQualityState(projectDir),
      readQualityRecord(projectDir),
      readVisualReview(projectDir),
      readComposition(projectDir),
      readNarrationManifest(projectDir),
      readFile(join(projectDir, PAGE_FILE), "utf8").catch(() => undefined),
    ]);
  let timeline: Timeline | undefined;
  if (composition) {
    try {
      timeline = await buildTimeline(projectDir, composition);
    } catch {
      timeline = undefined;
    }
  }
  const voicePaths = timeline ? timeline.voice.map((voice) => voice.path) : manifest.segments.map((segment) => segment.file);
  const audioPaths = timeline
    ? [
        ...timeline.voice.map((voice) => voice.path),
        ...(timeline.music === undefined ? [] : [timeline.music.path]),
        ...timeline.sounds.map((sound) => sound.path),
      ]
    : manifest.segments.map((segment) => segment.file);
  const voiceReady = voicePaths.length > 0 && voicePaths.every((path) => fileExists(projectDir, path));
  const audioReady = audioPaths.every((path) => fileExists(projectDir, path));
  const compositionBuilt =
    composition !== undefined &&
    composition !== null &&
    composition.scenes.length > 0 &&
    pageContent !== undefined &&
    composition.scenes.every((scene) => pageContent.includes(`id="ff-scene-${scene.id}"`));
  const automatic: ProjectResume["quality"]["automatic"] = qualityState.checked
    ? (qualityState.audit?.overall ?? (qualityRecord ? statusFromRecord(qualityRecord) : "unchecked"))
    : qualityRecord
      ? statusFromRecord(qualityRecord)
      : "unchecked";
  const title = (typeof brief?.title === "string" && brief.title.trim()) || meta.title || projectId;
  const freshness = await readVideoFreshness(projectDir, video);
  const remaining: string[] = [];
  if (brief?.confirmed !== true) remaining.push("confirm_brief");
  const hasComposition = composition !== null && composition !== undefined;
  if (hasComposition && !compositionBuilt) remaining.push("build_composition");
  if (!hasComposition && pageContent === undefined) remaining.push("write_page");
  if (pageContent !== undefined) {
    if (!qualityState.checked) remaining.push("preview_sheet");
    else if (automatic === "fail") remaining.push("fix_issues");
    if (!visualReview.confirmed) remaining.push("visual_review");
    if (video === null || freshness.stale) remaining.push("render_video");
  }
  return {
    success: true,
    project: projectId,
    title,
    briefConfirmed: brief?.confirmed === true,
    durationMs: timeline?.durationMs ?? qualityRecord?.durationMs ?? null,
    scenes: composition ? composition.scenes.length : null,
    voiceReady,
    audioReady,
    compositionBuilt,
    quality: {
      automatic,
      stale: qualityState.stale === true,
      ...(qualityRecord === null ? {} : { checkedAt: qualityRecord.checkedAt }),
    },
    visualReview,
    remaining,
    ...(options.previewUrl === undefined ? {} : { previewUrl: options.previewUrl }),
  };
};

/* ───────── save_brief（需求与最终确认的创作方案） ───────── */

const BRIEF_FIELDS = [
  "title",
  "summary",
  "audience",
  "format",
  "canvas",
  "resolution",
  "durationSec",
  "style",
  "audio",
  "contentPlan",
  "requirements",
  "defaults",
  "openQuestions",
  "notes",
  "deliverables",
  "references",
  "interaction",
] as const;

/** 确认状态字段由服务端维护，不参与「内容是否变化」的比较。 */
const BRIEF_META_FIELDS = new Set(["confirmed", "confirmedAt", "confirmedBy", "updatedAt"]);

const canonicalBriefContent = (brief: McpBrief): string => {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.keys(value)
          .filter((key) => !BRIEF_META_FIELDS.has(key))
          .sort()
          .map((key) => [key, normalize(value[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(normalize(brief));
};

export interface SaveBriefResult {
  saved: McpBrief;
  state: ProjectState;
}

/**
 * 保存 / 更新需求简报与创作方案。
 * - 不触发确认流程、不做拦闸；方案经用户最终确认后由调用方传 `confirmed: true`（用户明确授权可传 `confirmedBy: "delegated"`），
 *   服务端写入 `confirmedAt`，作为后续制作与验收依据；
 * - 已确认的方案若再被改动而没有重新传 `confirmed: true`，确认状态会自动清除（方案已变，需要重新确认）。
 */
export const saveBrief = async (
  projectDir: string,
  projectId: string,
  args: Record<string, unknown>,
  options: { previewUrl?: string } = {},
): Promise<SaveBriefResult> => {
  const existing = (await readBrief(projectDir)) ?? {};
  const nested = isRecord(args.brief) ? args.brief : undefined;
  const patch: Record<string, unknown> = {};
  for (const field of BRIEF_FIELDS) {
    const value = args[field] ?? nested?.[field];
    if (value !== undefined && value !== null) patch[field] = value;
  }
  // 允许调用方补充自定义字段（brief 对象 / 顶层除 project、确认状态与已知字段外的都收进 brief）
  for (const [key, value] of Object.entries(args)) {
    if (key === "project" || key === "brief" || key === "previewUrl" || BRIEF_META_FIELDS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if (!(key in patch)) patch[key] = value;
  }
  if (typeof patch.title === "string" && patch.title.trim() === "") delete patch.title;

  const rawConfirmed = args.confirmed ?? nested?.confirmed;
  if (rawConfirmed !== undefined && typeof rawConfirmed !== "boolean") {
    throw new McpToolError("INVALID_ARGS", "confirmed 需要是布尔值。");
  }
  const confirmedArg = rawConfirmed as boolean | undefined;
  const rawConfirmedBy = args.confirmedBy ?? nested?.confirmedBy;
  if (rawConfirmedBy !== undefined && rawConfirmedBy !== "user" && rawConfirmedBy !== "delegated") {
    throw new McpToolError("INVALID_ARGS", "confirmedBy 只能是 user（用户确认）或 delegated（用户授权直接做）。");
  }
  const confirmedByArg = rawConfirmedBy as "user" | "delegated" | undefined;

  const beforeContent = canonicalBriefContent(existing);
  const merged: McpBrief = { ...existing, ...patch };
  for (const key of BRIEF_META_FIELDS) delete merged[key];
  const contentChanged = beforeContent !== canonicalBriefContent(merged);

  const saved: McpBrief = { ...merged };
  if (confirmedArg === true) {
    saved.confirmed = true;
    saved.confirmedAt = new Date().toISOString();
    saved.confirmedBy =
      confirmedByArg ??
      (!contentChanged && (existing.confirmedBy === "user" || existing.confirmedBy === "delegated")
        ? existing.confirmedBy
        : "user");
  } else if (confirmedArg === false) {
    // 明确标为待确认：不写确认状态
  } else if (existing.confirmed === true && !contentChanged) {
    saved.confirmed = true;
    if (typeof existing.confirmedAt === "string") saved.confirmedAt = existing.confirmedAt;
    if (existing.confirmedBy === "user" || existing.confirmedBy === "delegated") saved.confirmedBy = existing.confirmedBy;
  }
  saved.updatedAt = new Date().toISOString();

  await writeJsonAtomic(join(projectDir, "brief.json"), saved);
  if (typeof saved.title === "string" && saved.title.trim()) {
    await writeProjectMeta(projectDir, { title: saved.title.trim() });
  }
  const state = await getProjectState(projectDir, projectId, options);
  return { saved, state };
};

/* ───────── save_drafts（可选，单个或多个方向） ───────── */

const DRAFT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

interface NormalizedDraft {
  id: string;
  name: string;
  html: string;
  description?: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  highlights?: Record<string, string>;
}

const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const normalizeDrafts = (raw: unknown): NormalizedDraft[] => {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new McpToolError("INVALID_ARGS", "参数 drafts 需要是非空数组，每项含 id、name、html（真实可预览的页面源码）。");
  }
  if (raw.length > 8) throw new McpToolError("INVALID_ARGS", "一次最多保存 8 个方向草稿。");
  const seen = new Set<string>();
  const drafts: NormalizedDraft[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (!isRecord(item)) throw new McpToolError("INVALID_ARGS", `drafts[${index}] 需要是对象。`);
    const id = optionalText(item.id);
    if (!id || !DRAFT_ID.test(id)) {
      throw new McpToolError("INVALID_ARGS", `drafts[${index}].id 不合法：需以字母或数字开头，只含字母、数字、下划线、连字符（最长 32）。`);
    }
    if (seen.has(id)) throw new McpToolError("INVALID_ARGS", `草稿 id 重复：${id}`);
    seen.add(id);
    const name = optionalText(item.name);
    if (!name) throw new McpToolError("INVALID_ARGS", `drafts[${index}].name 需要是非空字符串。`);
    const html = item.html ?? item.content;
    if (typeof html !== "string" || html.trim() === "") {
      throw new McpToolError("INVALID_ARGS", `drafts[${index}].html 需要是完整的 HTML 页面源码。`);
    }
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "").map((tag) => tag.trim())
      : undefined;
    const highlights = isRecord(item.highlights)
      ? Object.fromEntries(
          Object.entries(item.highlights).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "",
          ),
        )
      : undefined;
    const description = optionalText(item.description);
    const recommendReason = optionalText(item.recommendReason);
    drafts.push({
      id,
      name,
      html,
      ...(description ? { description } : {}),
      ...(item.recommended === true ? { recommended: true } : {}),
      ...(recommendReason ? { recommendReason } : {}),
      ...(tags && tags.length > 0 ? { tags } : {}),
      ...(highlights && Object.keys(highlights).length > 0 ? { highlights } : {}),
    });
  }
  return drafts;
};

export interface SaveDraftsResult {
  files: string[];
  drafts: Drafts;
  state: ProjectState;
}

/** 保存方向草稿（可选调用；1 个或多个都可以，不限制调用时机，也不生成待确认决定）。 */
export const saveDrafts = async (
  projectDir: string,
  projectId: string,
  args: Record<string, unknown>,
  options: { previewUrl?: string } = {},
): Promise<SaveDraftsResult> => {
  const drafts = normalizeDrafts(args.drafts);
  const files: string[] = [];
  for (const draft of drafts) {
    const relative = `drafts/${draft.id}.html`;
    const target = await resolveInside(projectDir, relative);
    await mkdir(join(projectDir, "drafts"), { recursive: true });
    await atomicWriteFile(target, draft.html);
    files.push(relative);
  }
  const comparisonDimensions = Array.isArray(args.comparisonDimensions)
    ? args.comparisonDimensions.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : undefined;
  const manifest = {
    ...(comparisonDimensions && comparisonDimensions.length > 0 ? { comparisonDimensions } : {}),
    versions: drafts.map((draft) => ({
      id: draft.id,
      name: draft.name,
      ...(draft.description ? { description: draft.description } : {}),
      ...(draft.recommended ? { recommended: true } : {}),
      ...(draft.recommendReason ? { recommendReason: draft.recommendReason } : {}),
      ...(draft.tags ? { tags: draft.tags } : {}),
      ...(draft.highlights ? { highlights: draft.highlights } : {}),
      file: `drafts/${draft.id}.html`,
    })),
  };
  await writeJsonAtomic(join(projectDir, "drafts.json"), manifest);
  const parsed = (await readDrafts(projectDir)) ?? { versions: [] };
  const state = await getProjectState(projectDir, projectId, options);
  return { files, drafts: parsed, state };
};

/* ───────── list_projects ───────── */

export interface McpProjectSummary {
  projectId: string;
  title: string;
  dir: string;
  hasPage: boolean;
  hasVideo: boolean;
  draftCount: number;
  archived?: boolean;
  updatedAt: number;
}

const mtimeOf = async (path: string): Promise<number> => {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() ? info.mtimeMs : 0;
};

/** 列出作品目录（默认 ~/flying-free）下的 flying-free 项目（有 .project.json 或 .ff 状态目录）。 */
export const listMcpProjects = async (cwd: string): Promise<McpProjectSummary[]> => {
  const entries = await readdir(cwd, { withFileTypes: true }).catch(() => []);
  const projects: McpProjectSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isProjectId(entry.name) || entry.name.startsWith(".")) continue;
    const dir = join(cwd, entry.name);
    if (!existsSync(join(dir, ".project.json")) && !existsSync(join(dir, ".ff"))) continue;
    const [meta, brief, drafts, video, info] = await Promise.all([
      readProjectMeta(dir, entry.name),
      readBrief(dir),
      readDrafts(dir),
      findVideoFile(dir),
      stat(dir).catch(() => undefined),
    ]);
    const [pageMtime, briefMtime, draftsMtime, videoMtime] = await Promise.all([
      mtimeOf(join(dir, PAGE_FILE)),
      mtimeOf(join(dir, "brief.json")),
      mtimeOf(join(dir, "drafts.json")),
      video === null ? Promise.resolve(0) : mtimeOf(join(dir, video)),
    ]);
    projects.push({
      projectId: entry.name,
      title: (typeof brief?.title === "string" && brief.title.trim()) || meta.title || entry.name,
      dir,
      hasPage: existsSync(join(dir, PAGE_FILE)),
      hasVideo: video !== null,
      draftCount: drafts?.versions.length ?? 0,
      ...(meta.archived ? { archived: true } : {}),
      updatedAt: Math.max(meta.updatedAt, info?.mtimeMs ?? 0, pageMtime, briefMtime, draftsMtime, videoMtime),
    });
  }
  projects.sort((a, b) => b.updatedAt - a.updatedAt || a.projectId.localeCompare(b.projectId));
  return projects;
};

/** 项目目录的显示 id（basename）；仅用于返回字段。 */
export const projectIdOf = (projectDir: string): string => basename(projectDir);
