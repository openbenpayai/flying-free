/**
 * 作品展示服务的只读数据快照（给 Viewer 页面轮询用）。
 *
 * 以作品为中心：项目里有什么作品（页面 / 成片 / 方向草稿）、项目简介、参考资料与文件；
 * 不读取、也不展示工作流阶段或待确认决定。只读、不写项目文件；所有路径都在项目目录内解析。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { PAGE_FILE, findVideoFile } from "../artifacts.ts";
import { COVER_FILE } from "../render/cover.ts";
import { CANVAS_PRESETS, isCanvas, type Canvas } from "../render/export.ts";
import { RATIOS, RESOLUTIONS, parseSpecKey, specOfSize, type Resolution } from "../render/specs.ts";
import {
  isProjectId,
  listProjectFiles,
  readDrafts,
  readProjectMeta,
  readResearch,
  type Drafts,
  type Research,
} from "../project/project.ts";
import {
  normalizeProjectPath,
  readBrief,
  readExportRecord,
  readExportRecords,
  readPageHash,
  readQualityRecord,
  readVideoFreshness,
  type ExportRecord,
  type McpBrief,
} from "../mcp/state.ts";
import { canvasLabelOf, readDeclaredHtmlSize, readMp4Size } from "./media.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";

/** 正在进行的耗时操作（目前只有视频导出），由展示页导出或 MCP 的 render_video 实时上报。 */
export interface ViewerBusy {
  kind: "export";
  /** 0–100 */
  progress: number;
  text?: string;
  /** 正在导出的规格（展示页发起导出时带上） */
  ratio?: Canvas;
  resolution?: Resolution;
  specKey?: string;
}

/** 最近一次从展示页发起的导出失败原因（仅存内存，下一次导出开始时清除）。 */
export interface ViewerExportError {
  specKey?: string;
  code?: string;
  message: string;
  at: number;
}

/** 已导出的一个规格成片。 */
export interface ViewerExport {
  /** 规格 key（如 `16x9-1080p`）；非预设尺寸为 `custom-<宽>x<高>` */
  specKey: string;
  ratio: Canvas | null;
  resolution: Resolution | null;
  /** 展示标签，如 `16:9 横屏 · 1080P` */
  label: string;
  width: number;
  height: number;
  mp4: string;
  mp4Version: string;
  /** 成片对应的页面内容已过期（页面导出后又改过） */
  stale: boolean;
  bytes: number;
  durationMs: number;
  exportedAt: number;
}

export interface ViewerBrief {
  title?: string;
  summary?: string;
  audience?: string;
  format?: string;
  canvas?: string;
  durationSec?: number;
  requirements?: string[];
  notes?: string;
}

export interface ViewerDraft {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  highlights?: Record<string, string>;
  file: string;
  selected?: boolean;
}

export interface ViewerFile {
  path: string;
  name: string;
  bytes: number;
  mtime: number;
}

export interface ViewerSize {
  width: number;
  height: number;
}

export interface ViewerState {
  projectId: string;
  title: string;
  brief: ViewerBrief | null;
  drafts: ViewerDraft[];
  selectedDraft: string | null;
  research: Research | null;
  page: string | null;
  pageVersion: string | null;
  video: string | null;
  videoVersion: string | null;
  /** 成片是否落后于当前 page.html（页面在导出后又改过） */
  videoStale: boolean;
  /** 作品封面（cover.jpg）；没有为 null */
  cover: string | null;
  /** 展示用的画幅标签：按作品实际宽高得出（如 9:16），匹配不上预设时给约分比例 */
  canvas: string;
  /** 项目声明的画幅（meta / brief，缺省 16:9） */
  declaredCanvas: Canvas;
  /** 页面实际尺寸（声明尺寸 → 有效自检记录 → 声明画幅）；没有 page.html 为 null */
  pageSize: ViewerSize | null;
  /** 当前作品完整依赖指纹（源码 + 素材）；用于复制画面信息与成片新鲜度 */
  fingerprint?: string;
  /** 成片实际尺寸（MP4 真实宽高 → 导出记录 → 声明画幅）；没有成片为 null */
  videoSize: ViewerSize | null;
  /** 按规格独立保存的已导出成片 */
  exports: ViewerExport[];
  /** 展示页发起导出失败的原因；没有为 null */
  exportError: ViewerExportError | null;
  width: number;
  height: number;
  durationSec: number | null;
  files: ViewerFile[];
  busy: ViewerBusy | null;
  revision: string;
  updatedAt: number;
}

export interface ViewerProjectCard {
  projectId: string;
  title: string;
  updatedAt: number;
  hasPage: boolean;
  hasVideo: boolean;
  draftCount: number;
  format: string | null;
  durationSec: number | null;
  canvas: Canvas | null;
  /** 侧栏缩略图（项目内相对路径，目前用自检拼图 preview.jpg）；没有为 null */
  thumbnail: string | null;
  busy: ViewerBusy | null;
  /** 同名作品并存时的来源目录提示（如 `~/WorkBuddy/2026-12-23-17-24-17`） */
  sourceDir?: string;
}

const asText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const briefOf = (raw: McpBrief | null): ViewerBrief | null => {
  if (!raw) return null;
  const brief: ViewerBrief = {
    ...(asText(raw.title) === undefined ? {} : { title: asText(raw.title) as string }),
    ...(asText(raw.summary) === undefined ? {} : { summary: asText(raw.summary) as string }),
    ...(asText(raw.audience) === undefined ? {} : { audience: asText(raw.audience) as string }),
    ...(asText(raw.format) === undefined ? {} : { format: asText(raw.format) as string }),
    ...(asText(raw.canvas) === undefined ? {} : { canvas: asText(raw.canvas) as string }),
    ...(typeof raw.durationSec === "number" && Number.isFinite(raw.durationSec) ? { durationSec: raw.durationSec } : {}),
    ...(Array.isArray(raw.requirements)
      ? {
          requirements: raw.requirements
            .filter((item): item is string => typeof item === "string" && item.trim() !== "")
            .map((item) => item.trim()),
        }
      : {}),
    ...(asText(raw.notes) === undefined ? {} : { notes: asText(raw.notes) as string }),
  };
  return Object.keys(brief).length > 0 ? brief : null;
};

const stampOf = async (file: string): Promise<{ stamp: string | null; mtime: number; bytes: number }> => {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return { stamp: null, mtime: 0, bytes: 0 };
  return { stamp: `${Math.round(info.mtimeMs)}-${info.size}`, mtime: info.mtimeMs, bytes: info.size };
};

const mtimeOf = async (file: string): Promise<number> => {
  const info = await stat(file).catch(() => undefined);
  return info?.isFile() ? info.mtimeMs : 0;
};

const draftFallbackPath = (id: string): string => `drafts/${id}.html`;

const sameDraft = (a: string, b: string): boolean => a === b || a.toUpperCase() === b.toUpperCase();

/** 把 drafts.json 与磁盘上的草稿文件合成展示数据（缺文件也给说明，前端显示占位）。 */
const draftsOf = (drafts: Drafts | null, selected: string | null): ViewerDraft[] => {
  if (!drafts) return [];
  return drafts.versions.map((version) => ({
    id: version.id,
    name: version.name,
    ...(version.description ? { description: version.description } : {}),
    ...(version.recommended ? { recommended: true } : {}),
    ...(version.recommendReason ? { recommendReason: version.recommendReason } : {}),
    ...(version.tags?.length ? { tags: version.tags } : {}),
    ...(version.highlights && Object.keys(version.highlights).length > 0 ? { highlights: version.highlights } : {}),
    file: version.file ?? draftFallbackPath(version.id),
    ...(selected !== null && sameDraft(selected, version.id) ? { selected: true } : {}),
  }));
};

const canvasOf = (meta: { canvas?: string }, brief: ViewerBrief | null): Canvas => {
  if (meta.canvas && isCanvas(meta.canvas)) return meta.canvas;
  if (brief?.canvas && isCanvas(brief.canvas)) return brief.canvas;
  return "16:9";
};

const durationOf = (brief: ViewerBrief | null, qualityDurationMs: number | null): number | null => {
  if (brief?.durationSec !== undefined) return brief.durationSec;
  if (qualityDurationMs !== null && qualityDurationMs > 0) return Math.round(qualityDurationMs / 100) / 10;
  return null;
};

const draftDurationOrNull = (brief: ViewerBrief | null): number | null =>
  brief?.durationSec !== undefined ? brief.durationSec : null;

interface SnapshotCache<T> {
  fingerprint: string;
  projectId: string;
  /** 项目原始名称：外部项目 Viewer ID 带路径摘要，标题 / 元信息缺省回退仍用真实目录名 */
  fallbackId: string;
  value: T;
}

const stateCache = new Map<string, SnapshotCache<ViewerState>>();
const cardCache = new Map<string, SnapshotCache<ViewerProjectCard>>();
const CACHE_LIMIT = 100;

const CACHE_FILES = [
  ".project.json",
  "brief.json",
  "drafts.json",
  "research.json",
  ".ff/quality.json",
  ".ff/export.json",
  COVER_FILE,
  "preview.jpg",
];

const fileStamp = async (file: string): Promise<string> => {
  const info = await stat(file).catch(() => undefined);
  return info?.isFile() ? `${Math.round(info.mtimeMs)}:${info.size}` : "-";
};

const projectFingerprint = async (projectDir: string): Promise<string> => {
  const [info, listing, hidden] = await Promise.all([
    stat(projectDir).catch(() => undefined),
    listProjectFiles(projectDir),
    Promise.all(CACHE_FILES.map((file) => fileStamp(join(projectDir, file)))),
  ]);
  return createHash("sha1")
    .update(
      JSON.stringify({
        dir: info ? `${Math.round(info.mtimeMs)}:${info.size}` : "-",
        truncated: listing.truncated,
        files: listing.files.map((file) => `${file.path}:${file.type}:${file.bytes ?? 0}:${Math.round(file.mtime)}`),
        hidden,
      }),
    )
    .digest("hex");
};

const remember = <T>(cache: Map<string, SnapshotCache<T>>, key: string, value: SnapshotCache<T>): void => {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
};

/** 页面实际尺寸：`window.__ff.meta` 声明 → 与当前页面内容匹配的自检记录 → 项目声明画幅。 */
const pageSizeOf = async (projectDir: string, canvas: Canvas): Promise<ViewerSize> => {
  const html = await readFile(join(projectDir, PAGE_FILE), "utf8").catch(() => undefined);
  if (html !== undefined) {
    const declared = readDeclaredHtmlSize(html);
    if (declared) return declared;
    const record = await readQualityRecord(projectDir);
    if (
      record &&
      record.width > 0 &&
      record.height > 0 &&
      record.hash === createHash("sha1").update(html).digest("hex")
    ) {
      return { width: record.width, height: record.height };
    }
  }
  const preset = CANVAS_PRESETS[canvas];
  return { width: preset.width, height: preset.height };
};

/** 成片实际尺寸：MP4 真实宽高 → 导出记录 → 项目声明画幅。 */
const videoSizeOf = async (projectDir: string, video: string, canvas: Canvas): Promise<ViewerSize> => {
  const actual = await readMp4Size(join(projectDir, video));
  if (actual) return actual;
  const record = await readExportRecord(projectDir);
  if (record && record.mp4 === normalizeProjectPath(video) && record.width && record.height) {
    return { width: record.width, height: record.height };
  }
  const preset = CANVAS_PRESETS[canvas];
  return { width: preset.width, height: preset.height };
};

const exportOrderOf = (ratio: Canvas | null, resolution: Resolution | null): number => {
  const ratioIndex = ratio === null ? RATIOS.length : RATIOS.indexOf(ratio);
  const resolutionIndex = resolution === null ? RESOLUTIONS.length : RESOLUTIONS.indexOf(resolution);
  return ratioIndex * 10 + resolutionIndex;
};

const exportLabelOf = (
  spec: ReturnType<typeof specOfSize>,
  width: number,
  height: number,
  declaredCanvas: Canvas,
): string =>
  spec?.label ?? `${canvasLabelOf(width, height, declaredCanvas)} · ${width}×${height}`;

/** 已导出的规格成片：`.ff/export.json` 里每个规格一条，文件必须仍然存在。 */
const exportsOf = async (
  projectDir: string,
  records: Record<string, ExportRecord>,
  primary: {
    video: string | null;
    version: string | null;
    size: ViewerSize | null;
    stale: boolean;
    bytes: number;
  },
  pageHash: string | null,
  dependencyFingerprint: string,
  declaredCanvas: Canvas,
  fallbackDurationMs: number,
): Promise<ViewerExport[]> => {
  const entries: ViewerExport[] = [];
  const seen = new Set<string>();
  for (const [key, record] of Object.entries(records)) {
    const file = normalizeProjectPath(record.mp4);
    if (seen.has(file)) continue;
    const info = await stat(join(projectDir, file)).catch(() => undefined);
    if (!info?.isFile()) continue;
    const actual = await readMp4Size(join(projectDir, file));
    let width = actual?.width ?? record.width;
    let height = actual?.height ?? record.height;
    let spec = (record.spec === undefined ? null : parseSpecKey(record.spec)) ?? parseSpecKey(key);
    if (!spec && width !== undefined && height !== undefined) spec = specOfSize(width, height);
    if (width === undefined || height === undefined) {
      if (spec) {
        width = spec.width;
        height = spec.height;
      } else {
        const preset = CANVAS_PRESETS[declaredCanvas];
        width = preset.width;
        height = preset.height;
      }
    }
    entries.push({
      specKey: spec?.key ?? (key.startsWith("legacy:") ? `custom-${width}x${height}` : key),
      ratio: spec?.ratio ?? null,
      resolution: spec?.resolution ?? null,
      label: exportLabelOf(spec, width, height, declaredCanvas),
      width,
      height,
      mp4: file,
      mp4Version: `${Math.round(info.mtimeMs)}-${info.size}`,
      stale:
        record.fingerprint !== undefined
          ? record.fingerprint !== dependencyFingerprint
          : pageHash !== null && record.pageHash !== pageHash,
      bytes: info.size,
      durationMs: record.durationMs || fallbackDurationMs,
      exportedAt: record.exportedAt,
    });
    seen.add(file);
  }
  // 主成片没有导出记录（旧项目 / 手工放入）也纳入交付列表
  if (primary.video !== null && !seen.has(primary.video) && primary.size !== null) {
    const { width, height } = primary.size;
    const spec = specOfSize(width, height);
    entries.push({
      specKey: spec?.key ?? `custom-${width}x${height}`,
      ratio: spec?.ratio ?? null,
      resolution: spec?.resolution ?? null,
      label: exportLabelOf(spec, width, height, declaredCanvas),
      width,
      height,
      mp4: primary.video,
      mp4Version: primary.version ?? "",
      stale: primary.stale,
      bytes: primary.bytes,
      durationMs: fallbackDurationMs,
      exportedAt: 0,
    });
  }
  entries.sort(
    (a, b) =>
      exportOrderOf(a.ratio, a.resolution) - exportOrderOf(b.ratio, b.resolution) ||
      a.specKey.localeCompare(b.specKey),
  );
  return entries;
};

/** 单个项目的展示状态。项目目录不存在时返回 null。 */
export const buildViewerState = async (
  projectDir: string,
  projectId = basename(projectDir),
  options: { busy?: ViewerBusy | null; exportError?: ViewerExportError | null; fallbackId?: string } = {},
): Promise<ViewerState | null> => {
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) return null;
  const fallbackId = options.fallbackId ?? projectId;
  const fingerprint = await projectFingerprint(projectDir);
  const cached = stateCache.get(projectDir);
  if (cached?.fingerprint === fingerprint && cached.projectId === projectId && cached.fallbackId === fallbackId) {
    return {
      ...cached.value,
      busy: options.busy ?? null,
      exportError: options.exportError ?? null,
    };
  }

  const [meta, briefRaw, draftsRaw, research, listing, video, quality, exportRecords, pageHash, dependencyFingerprint] =
    await Promise.all([
      readProjectMeta(projectDir, fallbackId),
      readBrief(projectDir),
      readDrafts(projectDir),
      readResearch(projectDir),
      listProjectFiles(projectDir),
      findVideoFile(projectDir),
      readQualityRecord(projectDir),
      readExportRecords(projectDir),
      readPageHash(projectDir),
      calculateProjectFingerprint(projectDir).then((item) => item.fingerprint),
    ]);

  const page = await stampOf(join(projectDir, PAGE_FILE));
  const videoStamp = video === null ? { stamp: null as string | null, mtime: 0, bytes: 0 } : await stampOf(join(projectDir, video));
  const [freshness, coverInfo] = await Promise.all([
    readVideoFreshness(projectDir, video),
    stat(join(projectDir, COVER_FILE)).then((item) => item.isFile()).catch(() => false),
  ]);

  const files: ViewerFile[] = listing.files
    .filter((file): file is typeof file & { type: "file" } => file.type === "file" && !file.path.split("/").some((part) => part.startsWith(".")))
    .map((file) => ({
      path: file.path,
      name: file.name,
      bytes: file.bytes ?? 0,
      mtime: file.mtime,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const selectedDraft = draftsRaw?.selected ?? null;
  const brief = briefOf(briefRaw);
  const title = brief?.title || meta.title || fallbackId;
  const declaredCanvas = canvasOf(meta, brief);
  const drafts = draftsOf(draftsRaw, selectedDraft);
  // 实际尺寸：页面看 page.html 声明 / 有效自检记录；成片看 MP4 真实宽高 / 导出记录；都没有才回退声明画幅
  const pageSize = page.stamp === null ? null : await pageSizeOf(projectDir, declaredCanvas);
  const videoSize = video === null ? null : await videoSizeOf(projectDir, video, declaredCanvas);
  const primarySize =
    video !== null && (pageSize === null || !freshness.stale)
      ? (videoSize ?? CANVAS_PRESETS[declaredCanvas])
      : (pageSize ?? videoSize ?? CANVAS_PRESETS[declaredCanvas]);
  const canvas = canvasLabelOf(primarySize.width, primarySize.height, declaredCanvas);
  const durationSec = durationOf(brief, quality?.durationMs ?? null);
  const exportList = await exportsOf(
    projectDir,
    exportRecords,
    {
      video,
      version: videoStamp.stamp,
      size: videoSize,
      stale: video !== null && freshness.stale,
      bytes: videoStamp.bytes,
    },
    pageHash,
    dependencyFingerprint,
    declaredCanvas,
    quality?.durationMs ?? 0,
  );
  const updatedAt = Math.max(
    meta.updatedAt,
    info.mtimeMs,
    page.mtime,
    videoStamp.mtime,
    await mtimeOf(join(projectDir, "brief.json")),
    await mtimeOf(join(projectDir, "drafts.json")),
    await mtimeOf(join(projectDir, "research.json")),
    ...files.map((file) => file.mtime),
    ...exportList.map((item) => item.exportedAt),
    0,
  );

  const revision = createHash("sha1")
    .update(
      JSON.stringify({
        title,
        brief,
        drafts,
        selectedDraft,
        research,
        page: page.stamp,
        video: videoStamp.stamp,
        videoStale: freshness.stale,
        cover: coverInfo,
        canvas,
        declaredCanvas,
        pageSize,
        videoSize,
        exports: exportList.map((item) => `${item.specKey}:${item.mp4}:${item.mp4Version}:${item.stale}`),
        files: files.map((file) => `${file.path}:${file.bytes}:${Math.round(file.mtime)}`),
      }),
    )
    .digest("hex")
    .slice(0, 12);

  const snapshot: ViewerState = {
    projectId,
    title,
    brief,
    drafts,
    selectedDraft,
    research,
    page: page.stamp === null ? null : PAGE_FILE,
    pageVersion: page.stamp,
    video,
    videoVersion: videoStamp.stamp,
    videoStale: video !== null && freshness.stale,
    cover: coverInfo ? COVER_FILE : null,
    canvas,
    declaredCanvas,
    pageSize,
    fingerprint: dependencyFingerprint,
    videoSize,
    exports: exportList,
    exportError: options.exportError ?? null,
    width: primarySize.width,
    height: primarySize.height,
    durationSec,
    files,
    busy: options.busy ?? null,
    revision,
    updatedAt,
  };
  remember(stateCache, projectDir, {
    fingerprint,
    projectId,
    fallbackId,
    value: { ...snapshot, busy: null, exportError: null },
  });
  return snapshot;
};

/** 侧栏项目卡片数据（单个项目）。 */
export const buildViewerCard = async (
  projectDir: string,
  projectId = basename(projectDir),
  options: { busy?: ViewerBusy | null; fallbackId?: string } = {},
): Promise<ViewerProjectCard | null> => {
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) return null;
  const fallbackId = options.fallbackId ?? projectId;
  const fingerprint = await projectFingerprint(projectDir);
  const cached = cardCache.get(projectDir);
  if (cached?.fingerprint === fingerprint && cached.projectId === projectId && cached.fallbackId === fallbackId) {
    return { ...cached.value, busy: options.busy ?? null };
  }
  const [meta, briefRaw, video, drafts, listing] = await Promise.all([
    readProjectMeta(projectDir, fallbackId),
    readBrief(projectDir),
    findVideoFile(projectDir),
    readDrafts(projectDir),
    listProjectFiles(projectDir),
  ]);
  const brief = briefOf(briefRaw);
  // 空项目（没有任何作品、草稿或文件）不进侧栏：早先版本可能留下空壳目录
  const visibleFiles = listing.files.filter(
    (file) =>
      file.type === "file" &&
      !file.path.split("/").some((part) => part.startsWith(".")) &&
      file.path !== COVER_FILE &&
      file.path !== "preview.jpg",
  );
  if (video === null && (drafts?.versions.length ?? 0) === 0 && visibleFiles.length === 0) {
    const pageStat = await stat(join(projectDir, PAGE_FILE)).catch(() => undefined);
    if (pageStat?.isFile() !== true) return null;
  }
  const [pageInfo, draftsInfo, coverInfo, previewInfo, videoMtime, briefMtime] = await Promise.all([
    stat(join(projectDir, PAGE_FILE)).catch(() => undefined),
    stat(join(projectDir, "drafts.json")).catch(() => undefined),
    stat(join(projectDir, COVER_FILE)).then((item) => (item.isFile() ? item : undefined)).catch(() => undefined),
    stat(join(projectDir, "preview.jpg")).then((item) => (item.isFile() ? item : undefined)).catch(() => undefined),
    video === null ? Promise.resolve(0) : mtimeOf(join(projectDir, video)),
    mtimeOf(join(projectDir, "brief.json")),
  ]);
  const snapshot: ViewerProjectCard = {
    projectId,
    title: brief?.title || meta.title || fallbackId,
    updatedAt: Math.max(
      meta.updatedAt,
      info.mtimeMs,
      pageInfo?.mtimeMs ?? 0,
      draftsInfo?.mtimeMs ?? 0,
      coverInfo?.mtimeMs ?? 0,
      previewInfo?.mtimeMs ?? 0,
      briefMtime,
      videoMtime,
    ),
    hasPage: pageInfo?.isFile() === true,
    hasVideo: video !== null,
    draftCount: drafts?.versions.length ?? 0,
    format: brief?.format ?? null,
    durationSec: draftDurationOrNull(brief),
    canvas: meta.canvas && isCanvas(meta.canvas) ? meta.canvas : brief?.canvas && isCanvas(brief.canvas) ? brief.canvas : null,
    // 侧栏缩略图优先用作品封面 cover.jpg；旧项目没有封面时退回自检拼图 preview.jpg
    thumbnail: coverInfo ? COVER_FILE : previewInfo ? "preview.jpg" : null,
    busy: options.busy ?? null,
  };
  remember(cardCache, projectDir, {
    fingerprint,
    projectId,
    fallbackId,
    value: { ...snapshot, busy: null },
  });
  return snapshot;
};

/** 扫描工作目录下看起来像 flying-free 项目的子目录（有 .project.json 或 .ff 状态）。 */
export const discoverProjects = async (cwd: string): Promise<{ projectId: string; dir: string }[]> => {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(cwd, { withFileTypes: true }).catch(() => []);
  const found: { projectId: string; dir: string }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isProjectId(entry.name) || entry.name.startsWith(".")) continue;
    const dir = join(cwd, entry.name);
    if (!existsSync(join(dir, ".project.json")) && !existsSync(join(dir, ".ff"))) continue;
    found.push({ projectId: entry.name, dir });
  }
  return found;
};

