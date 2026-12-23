/**
 * 项目目录数据层：项目元信息、资料（research.json）、方向草稿（drafts.json）与文件树。
 *
 * 一个项目 = 工作目录下的一个文件夹：
 *
 * ```text
 * <workCwd>/<projectId>/              产物：page.html · <标题>.mp4 · research.json · drafts.json · assets/ …
 * <workCwd>/<projectId>/.project.json 项目元信息（标题、归档、画幅）；点开头，文件面板不显示
 * ```
 *
 * 读取一律容错：文件不存在 / JSON 坏了都返回 null 或默认值，绝不抛；
 * 项目 id 与文件访问路径都做边界校验（见 `isProjectId` 与 `shared/path-guard.ts`）。
 */
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { isCanvas } from "../render/export.ts";
import { atomicWriteJson } from "../shared/fs.ts";

/** 项目 id = 工作目录下的一个文件夹名：不允许斜杠、也不允许以点开头（挡住 `..` 与隐藏目录）。 */
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isProjectId = (value: unknown): value is string => typeof value === "string" && PROJECT_ID.test(value);

const META_FILE = ".project.json";
const MAX_FILES = 2000;
const MAX_DEPTH = 8;

/* ───────── 项目元信息 ───────── */

export interface ProjectMeta {
  id: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  /** 建项目时定的画幅（`16:9` / `9:16` / `1:1` / `4:5`）：预览与导出的默认值 */
  canvas?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

const writeJson = async (file: string, value: unknown): Promise<void> => {
  await atomicWriteJson(file, value);
};

const mtimeOf = async (path: string): Promise<number> => {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return 0;
  }
};

export const readProjectMeta = async (projectDir: string, fallbackId = basename(projectDir)): Promise<ProjectMeta> => {
  const parsed = await readJson(join(projectDir, META_FILE));
  const now = Date.now();
  if (!isRecord(parsed)) return { id: fallbackId, createdAt: now, updatedAt: now };
  return {
    id: typeof parsed.id === "string" ? parsed.id : fallbackId,
    ...(typeof parsed.title === "string" && parsed.title.trim() ? { title: parsed.title.trim() } : {}),
    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now,
    ...(parsed.archived === true ? { archived: true } : {}),
    // 画幅只认合法值：手改坏掉的元信息不该把预览比例带歪。
    // 旧项目里可能残留 template 字段：保留原文件、读取时忽略。
    ...(isCanvas(parsed.canvas) ? { canvas: parsed.canvas } : {}),
  };
};

/** 合并写入元信息；`title: ""` 清除自定义标题（回到"取首条消息"）。 */
export const writeProjectMeta = async (projectDir: string, patch: Partial<ProjectMeta>): Promise<ProjectMeta> => {
  const current = await readProjectMeta(projectDir);
  const next: ProjectMeta = { ...current, ...patch, id: current.id, updatedAt: Date.now() };
  if (next.title !== undefined && !next.title.trim()) delete next.title;
  await mkdir(projectDir, { recursive: true });
  await writeJson(join(projectDir, META_FILE), next);
  return next;
};

/** 建项目目录 + 元信息（已存在就只补元信息，不动已有产物）。 */
export const ensureProject = async (projectDir: string, projectId: string): Promise<ProjectMeta> => {
  await mkdir(projectDir, { recursive: true });
  const existing = await readJson(join(projectDir, META_FILE));
  if (isRecord(existing)) return readProjectMeta(projectDir, projectId);
  const meta: ProjectMeta = { id: projectId, createdAt: Date.now(), updatedAt: Date.now() };
  await writeJson(join(projectDir, META_FILE), meta);
  return meta;
};

/* ───────── 资料（research.json）───────── */

export interface ResearchFact {
  claim: string;
  source?: string;
  detail?: string;
}

export interface ResearchLane {
  id: string;
  title: string;
  status?: "running" | "done" | "failed";
  summary?: string;
  facts?: ResearchFact[];
}

export interface Research {
  lanes: ResearchLane[];
  cautions?: string[];
}

const asString = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

const asFacts = (value: unknown): ResearchFact[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const facts = value
    .filter(isRecord)
    .map((fact) => ({
      claim: asString(fact.claim) ?? "",
      ...(asString(fact.source) === undefined ? {} : { source: asString(fact.source) as string }),
      ...(asString(fact.detail) === undefined ? {} : { detail: asString(fact.detail) as string }),
    }))
    .filter((fact) => fact.claim.length > 0);
  return facts.length > 0 ? facts : undefined;
};

export const readResearch = async (projectDir: string): Promise<Research | null> => {
  const parsed = await readJson(join(projectDir, "research.json"));
  if (!isRecord(parsed) || !Array.isArray(parsed.lanes) || parsed.lanes.length === 0) return null;
  const lanes: ResearchLane[] = parsed.lanes.filter(isRecord).map((lane, index) => {
    const status = lane.status;
    return {
      id: asString(lane.id) ?? `lane-${index + 1}`,
      title: asString(lane.title) ?? `第 ${index + 1} 路资料`,
      ...(status === "running" || status === "done" || status === "failed" ? { status } : {}),
      ...(asString(lane.summary) === undefined ? {} : { summary: asString(lane.summary) as string }),
      ...(asFacts(lane.facts) === undefined ? {} : { facts: asFacts(lane.facts) as ResearchFact[] }),
    };
  });
  if (lanes.length === 0) return null;
  const cautions = Array.isArray(parsed.cautions)
    ? parsed.cautions.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  return { lanes, ...(cautions.length > 0 ? { cautions } : {}) };
};

/* ───────── 选稿（drafts.json）───────── */

export interface DraftVersion {
  id: string;
  name: string;
  /** 方向的一句话说明（MCP save_drafts / 选稿面板展示） */
  description?: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  /** 维度名 → 一句话对比 */
  highlights?: Record<string, string>;
  /** 草稿页面相对路径；缺省按 `drafts/<id>.html` 找 */
  file?: string;
}

export interface Drafts {
  comparisonDimensions?: string[];
  versions: DraftVersion[];
  /** 选中的方向 id（或一段混搭说明） */
  selected?: string;
}

const asStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return items.length > 0 ? items : undefined;
};

const asHighlights = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

/**
 * 顶层草稿数组的键：契约是 `versions`（见 directions 阶段指令）。
 * 模型没被告知 schema 的年代常写成 `drafts` / `directions`，这里一并认，避免"草稿写了却选不了"。
 */
const DRAFT_ARRAY_KEYS = ["versions", "drafts", "directions"] as const;

const pickDraftArray = (parsed: Record<string, unknown>): unknown[] | undefined => {
  for (const key of DRAFT_ARRAY_KEYS) {
    const value = parsed[key];
    if (Array.isArray(value) && value.length > 0) return value;
  }
  return undefined;
};

export const readDrafts = async (projectDir: string): Promise<Drafts | null> => {
  const parsed = await readJson(join(projectDir, "drafts.json"));
  if (!isRecord(parsed)) return null;
  const raw = pickDraftArray(parsed);
  if (!raw) return null;
  const versions: DraftVersion[] = raw.filter(isRecord).map((version, index) => {
    const id = asString(version.id) ?? String.fromCharCode(97 + (index % 26));
    return {
      id,
      // name 是契约字段；模型偶尔写成 title / tagline，退一步认掉
      name: asString(version.name) ?? asString(version.title) ?? asString(version.tagline) ?? id.toUpperCase(),
      ...(asString(version.description) === undefined ? {} : { description: asString(version.description) as string }),
      ...(version.recommended === true ? { recommended: true } : {}),
      ...(asString(version.recommendReason) === undefined
        ? {}
        : { recommendReason: asString(version.recommendReason) as string }),
      ...(asStringArray(version.tags) === undefined ? {} : { tags: asStringArray(version.tags) as string[] }),
      ...(asHighlights(version.highlights) === undefined
        ? {}
        : { highlights: asHighlights(version.highlights) as Record<string, string> }),
      ...(asString(version.file) === undefined ? {} : { file: asString(version.file) as string }),
    };
  });
  if (versions.length === 0) return null;
  return {
    ...(asStringArray(parsed.comparisonDimensions) === undefined
      ? {}
      : { comparisonDimensions: asStringArray(parsed.comparisonDimensions) as string[] }),
    versions,
    ...(asString(parsed.selected) === undefined ? {} : { selected: asString(parsed.selected) as string }),
  };
};

/**
 * 记录选中的方向（写回 drafts.json，agent 与 UI 都读它）。没有 drafts.json 时返回 null。
 *
 * 只在**原始 JSON** 上补 `selected`：不能写回归一化后的对象，否则模型写的其它字段
 * （project / brief / facts / recommendation …）会被丢掉，容错读到的数组键也会被改写成 `versions`。
 */
export const selectDraft = async (projectDir: string, selected: string): Promise<Drafts | null> => {
  const file = join(projectDir, "drafts.json");
  const drafts = await readDrafts(projectDir);
  if (!drafts) return null;
  const raw = await readJson(file);
  await writeJson(file, isRecord(raw) ? { ...raw, selected } : { ...drafts, selected });
  return { ...drafts, selected };
};

export interface ProjectFile {
  /** 相对项目根的路径，用 `/` 分隔 */
  path: string;
  name: string;
  type: "file" | "dir";
  bytes?: number;
  mtime: number;
}

export interface ProjectFileListing {
  files: ProjectFile[];
  truncated: boolean;
}

const HIDDEN_DIRS = new Set(["node_modules"]);

const toPosix = (path: string): string => path.split(sep).join("/");

export const listProjectFiles = async (projectDir: string): Promise<ProjectFileListing> => {
  const files: ProjectFile[] = [];
  let truncated = false;
  const queue: { dir: string; depth: number }[] = [{ dir: projectDir, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift() as { dir: string; depth: number };
    const entries = await readdir(current.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        break;
      }
      // 隐藏文件 / 会话记录 / 依赖目录不进文件面板；符号链接一律不跟随（不列内容、不递归）
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const absolute = join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (HIDDEN_DIRS.has(entry.name) || current.depth + 1 > MAX_DEPTH) continue;
        files.push({ path: toPosix(relative(projectDir, absolute)), name: entry.name, type: "dir", mtime: await mtimeOf(absolute) });
        queue.push({ dir: absolute, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        const info = await stat(absolute).catch(() => undefined);
        files.push({
          path: toPosix(relative(projectDir, absolute)),
          name: entry.name,
          type: "file",
          ...(info ? { bytes: info.size, mtime: info.mtimeMs } : { mtime: 0 }),
        });
      }
    }
    if (truncated) break;
  }
  return { files, truncated };
};

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  woff: "font/woff",
  woff2: "font/woff2",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
};

export const contentTypeOf = (path: string): string => {
  const dot = path.lastIndexOf(".");
  const ext = dot > 0 ? path.slice(dot + 1).toLowerCase() : "";
  return MIME[ext] ?? "application/octet-stream";
};
