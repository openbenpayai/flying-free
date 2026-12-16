/**
 * 项目目录：创作台右侧面板（资料 / 选稿 / 文件 / 原始数据 / 画布）的数据源。
 *
 * 一个项目 = 工作目录下的一个文件夹：
 *
 * ```text
 * <workCwd>/<projectId>/              产物：page.html · research.json · drafts.json · workflow-state.json · assets/ …
 * <workCwd>/<projectId>/.project.json 项目元信息（标题、归档）；点开头，文件面板不显示
 * <sessionsRoot>/<projectId>/sessions/*.jsonl   会话记录（SessionStore 写）
 * ```
 *
 * 会话记录**不放进项目目录**：那是应用自己的状态，不该出现在 agent 的 list_dir 里，
 * 更不该让它有覆盖自己 transcript 的机会。
 *
 * 约定：
 * - agent 用 write_file / edit_file 直接维护这些文件，接口只读（选稿与重命名是 UI 动作，走写接口）；
 * - 读取一律容错：文件不存在 / JSON 坏了都返回 null 或默认值，绝不抛（面板要能显示"还没有"）；
 * - 路径一律经 `resolveInside` 守卫，越出项目目录（含符号链接）直接抛错。
 */
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { resolveInside } from "../agent/tools/path-guard.ts";
import type { ProjectState } from "../agent/prompt.ts";
import {
  LEGACY_PAGE_FILE,
  LEGACY_VIDEO_FILE,
  PAGE_FILE,
  VIDEO_FILE,
} from "../artifacts.ts";
import { isCanvas } from "../render/export.ts";
import { STAGES, readStateFile, type Stage } from "../studio/workflow.ts";

/** 五个阶段（与前端 `web/src/store/protocol.ts` 的 STAGES 一一对应；权威定义在 `studio/workflow.ts`）。 */
export const PROJECT_STAGES = STAGES;
export type ProjectStage = Stage;

export const isProjectStage = (value: unknown): value is ProjectStage =>
  typeof value === "string" && (PROJECT_STAGES as readonly string[]).includes(value);

/** 项目 id = 工作目录下的一个文件夹名：不允许斜杠、也不允许以点开头（挡住 `..` 与隐藏目录）。 */
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isProjectId = (value: unknown): value is string => typeof value === "string" && PROJECT_ID.test(value);

export const projectDirOf = (workCwd: string, projectId: string): string => join(workCwd, projectId);

const META_FILE = ".project.json";
const SESSIONS_DIR = "sessions";
/** 会话 id（文件名去掉 `.jsonl`）：UUID 或测试里的 `s1` 之类，只挡路径穿越。 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const isSessionId = (value: unknown): value is string => typeof value === "string" && SESSION_ID.test(value);

export const projectSessionsDir = (sessionsRoot: string, projectId: string): string =>
  join(sessionsRoot, projectId, SESSIONS_DIR);

export const sessionFileOf = (sessionsRoot: string, projectId: string, sessionId: string): string =>
  join(projectSessionsDir(sessionsRoot, projectId), `${sessionId}.jsonl`);

export const sessionIdFromFile = (name: string): string | undefined =>
  name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : undefined;
const MAX_FILES = 2000;
const MAX_DEPTH = 8;
const MAX_TEXT_BYTES = 256 * 1024;

/* ───────── 项目元信息 ───────── */

export interface ProjectMeta {
  id: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  /** 建项目时选中的模板 id（= 技能名）；模型据此先 read_skill 再出页 */
  template?: string;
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
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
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
    // 模板与画幅只认合法值：手改坏掉的元信息不该把预览比例带歪
    ...(typeof parsed.template === "string" && parsed.template.trim() ? { template: parsed.template.trim() } : {}),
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

/* ───────── 阶段（workflow-state.json）───────── */

export interface WorkflowState {
  stage: ProjectStage;
  completed: ProjectStage[];
  artifacts: Partial<Record<ProjectStage, string[]>>;
  updatedAt: string;
}

const emptyWorkflow = (): WorkflowState => ({
  stage: "brief",
  completed: [],
  artifacts: {},
  updatedAt: new Date().toISOString(),
});

export const readWorkflow = async (projectDir: string): Promise<WorkflowState> => {
  const parsed = await readJson(join(projectDir, "workflow-state.json"));
  if (!isRecord(parsed)) return emptyWorkflow();
  const completed = Array.isArray(parsed.completed) ? parsed.completed.filter(isProjectStage) : [];
  const artifacts: Partial<Record<ProjectStage, string[]>> = {};
  if (isRecord(parsed.artifacts)) {
    for (const stage of PROJECT_STAGES) {
      const list = asStringArray((parsed.artifacts as Record<string, unknown>)[stage]);
      if (list) artifacts[stage] = list;
    }
  }
  return {
    // 旧版的 `research` 阶段并入 `brief`
    stage: isProjectStage(parsed.stage) ? parsed.stage : "brief",
    completed,
    artifacts,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
  };
};

export const writeWorkflow = async (projectDir: string, patch: Partial<WorkflowState>): Promise<WorkflowState> => {
  const current = await readWorkflow(projectDir);
  const next: WorkflowState = {
    ...current,
    ...patch,
    stage: patch.stage && isProjectStage(patch.stage) ? patch.stage : current.stage,
    completed: patch.completed ? patch.completed.filter(isProjectStage) : current.completed,
    artifacts: { ...current.artifacts, ...(patch.artifacts ?? {}) },
    updatedAt: new Date().toISOString(),
  };
  await mkdir(projectDir, { recursive: true });
  await writeJson(join(projectDir, "workflow-state.json"), next);
  return next;
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * 旧项目里的 `index.html` / `index.mp4` 改成新约定 `page.html` / `video.mp4`。
 *
 * 只挪不改内容；目标文件已存在就不动（避免覆盖 agent 已经写出的新页面），
 * 改名失败（只读目录等）也不让读取失败——大不了当这个旧项目还没有页面。
 */
const migrateLegacyArtifacts = async (projectDir: string): Promise<void> => {
  const pairs = [
    [LEGACY_PAGE_FILE, PAGE_FILE],
    [LEGACY_VIDEO_FILE, VIDEO_FILE],
  ] as const;
  for (const [from, to] of pairs) {
    const source = join(projectDir, from);
    const target = join(projectDir, to);
    if ((await exists(source)) && !(await exists(target))) {
      await rename(source, target).catch(() => undefined);
    }
  }
};

/**
 * 文件的"版本戳"：修改时间 + 字节数。没有文件返回 null。
 *
 * 预览靠它决定要不要重新加载：`page.html` 每次修改路径都一样，只有这个戳会变。
 * 时间取整到毫秒、再拼上体积，同一毫秒内的两次写入只要长度不同也能区分开。
 */
const fileStamp = async (path: string): Promise<string | null> => {
  try {
    const info = await stat(path);
    return `${Math.round(info.mtimeMs)}-${info.size}`;
  } catch {
    return null;
  }
};

/** 产物实际落地的最远阶段；一个都没有时返回 null。只在没有状态可恢复时（旧项目）才用。 */
export const inferReachedStage = async (projectDir: string): Promise<ProjectStage | null> => {
  const reached: ProjectStage[] = [];
  if ((await exists(join(projectDir, "brief.json"))) || (await readResearch(projectDir))) reached.push("brief");
  if (await readDrafts(projectDir)) reached.push("directions");
  if (await exists(join(projectDir, PAGE_FILE))) reached.push("revise");
  if (await exists(join(projectDir, VIDEO_FILE))) reached.push("deliver");
  if (reached.length === 0) return null;
  return reached.reduce((far, stage) =>
    PROJECT_STAGES.indexOf(stage) > PROJECT_STAGES.indexOf(far) ? stage : far,
  );
};

const stagesBefore = (stage: ProjectStage): ProjectStage[] =>
  PROJECT_STAGES.filter((candidate) => PROJECT_STAGES.indexOf(candidate) < PROJECT_STAGES.indexOf(stage));

/**
 * 当前阶段状态。
 *
 * 权威来源是状态机的 `.ff/state/workflow-state.json`（`studio/workflow.ts`）：有它就直接用，
 * 已完成 = 排在当前阶段之前的阶段。
 * 没有它（旧项目、或状态机还没跑过）才退回旧逻辑：agent 自己写的根目录 `workflow-state.json`
 * 与磁盘产物对账——有产物的阶段一律算完成，且阶段不会早于产物证明的进度。
 */
export const readWorkflowEffective = async (projectDir: string): Promise<WorkflowState> => {
  const authoritative = await readStateFile(projectDir);
  if (authoritative) {
    const legacy = await readWorkflow(projectDir);
    return {
      stage: authoritative.stage,
      completed: stagesBefore(authoritative.stage),
      artifacts: legacy.artifacts,
      updatedAt: new Date(authoritative.enteredAt).toISOString(),
    };
  }
  const state = await readWorkflow(projectDir);
  const inferred = await inferReachedStage(projectDir);
  if (!inferred) return state;
  const completed = [...new Set<ProjectStage>([...state.completed, ...stagesBefore(inferred)])];
  const stage =
    PROJECT_STAGES.indexOf(inferred) > PROJECT_STAGES.indexOf(state.stage) ? inferred : state.stage;
  return { ...state, stage, completed };
};

/* ───────── 文件树 ───────── */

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

/* ───────── 读文件 ───────── */

const TEXT_EXT = new Set([
  "json", "md", "markdown", "txt", "text", "log", "csv", "yml", "yaml",
  "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx", "svg", "xml",
]);

export const isTextFile = (path: string): boolean => {
  const dot = path.lastIndexOf(".");
  return dot > 0 && TEXT_EXT.has(path.slice(dot + 1).toLowerCase());
};

export interface TextFile {
  path: string;
  content: string;
  truncated: boolean;
  bytes: number;
}

/** 读文本文件（原始数据抽屉 / 预览用）。超过 256KB 只给前面一段。 */
export const readTextFile = async (projectDir: string, path: string): Promise<TextFile> => {
  // 先过路径守卫再判类型：越界一律报越界，不泄露"这个后缀读不读得了"
  const absolute = await resolveInside(projectDir, path);
  if (!isTextFile(path)) throw new Error(`不是文本文件：${path}`);
  const buffer = await readFile(absolute);
  const truncated = buffer.byteLength > MAX_TEXT_BYTES;
  const content = (truncated ? buffer.subarray(0, MAX_TEXT_BYTES) : buffer).toString("utf8");
  return { path, content, truncated, bytes: buffer.byteLength };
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

/** 项目内文件的绝对路径（越界抛错）。 */
export const resolveProjectFile = (projectDir: string, path: string): Promise<string> =>
  resolveInside(projectDir, path);

/* ───────── 项目列表 ───────── */

export interface ProjectSummary {
  id: string;
  title: string;
  dir: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  running: boolean;
  stage: ProjectStage;
  /** 已有可预览的页面 / 成片 */
  hasPage: boolean;
  hasVideo: boolean;
  /** 建项目时选的模板 id（没有就是 undefined） */
  template?: string;
  /** 项目画幅（`16:9` / `9:16` / `1:1` / `4:5`）；预览与导出的默认值 */
  canvas?: string;
}

const firstUserText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isRecord)
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("\n");
};

const titleFromMessage = (text: string): string | undefined => {
  const line = text
    .split("\n")
    .map((value) => value.trim())
    .find(Boolean);
  return line ? line.slice(0, 60) : undefined;
};

/** 项目标题：元信息里的自定义标题优先，否则取最近一次会话的第一条用户消息。 */
const deriveTitle = async (sessionsDir: string, meta: ProjectMeta): Promise<string> => {
  if (meta.title) return meta.title;
  // 从新到旧逐个文件找，直到撞见第一条用户消息为止：
  // 刷新页面 / 切项目时白建的空壳会话（只有 system / note）会排在最前面，只看最新几个文件会把标题丢成「未命名项目」。
  for (const file of await sessionFilesByRecency(sessionsDir)) {
    const text = await readFile(file, "utf8").catch(() => "");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const record: unknown = JSON.parse(line);
        if (!isRecord(record) || record.type !== "message" || !isRecord(record.message)) continue;
        if (record.message.role !== "user") continue;
        const title = titleFromMessage(firstUserText(record.message.content));
        if (title) return title;
      } catch {
        // 半截行 / 坏记录：跳过看下一条
      }
    }
  }
  return "未命名项目";
};

/* ───────── 会话记录（磁盘） ───────── */

/** 会话目录里的 `.jsonl` 文件，按修改时间从新到旧（最多看 `limit` 个，挡住堆积如山的记录）。 */
const sessionFilesByRecency = async (sessionsDir: string, limit = 200): Promise<string[]> => {
  const entries = await readdir(sessionsDir, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(sessionsDir, entry.name));
  const withTime = await Promise.all(files.map(async (file) => ({ file, mtime: await mtimeOf(file) })));
  withTime.sort((a, b) => b.mtime - a.mtime);
  return withTime.slice(0, limit).map((item) => item.file);
};

const CONVERSATION_ROLES = new Set(["user", "assistant", "toolResult"]);

/**
 * 项目在磁盘上**最近一次有对话**的会话 id；一个都没有返回 undefined。
 *
 * 会话只活在服务端内存里（空闲 30 分钟回收 / 重启就没了），历史在 JSONL 里：
 * 前端刷新页面或切项目时据此接回原来的会话，而不是每次都白建一个空会话。
 * 只有 system / note 的空壳会话（刷新时白建的）不算数。
 */
export const latestConversationSession = async (
  sessionsRoot: string,
  projectId: string,
): Promise<string | undefined> => {
  const dir = projectSessionsDir(sessionsRoot, projectId);
  for (const file of await sessionFilesByRecency(dir)) {
    const text = await readFile(file, "utf8").catch(() => "");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const record: unknown = JSON.parse(line);
        if (!isRecord(record) || record.type !== "message" || !isRecord(record.message)) continue;
        if (typeof record.message.role === "string" && CONVERSATION_ROLES.has(record.message.role)) {
          return sessionIdFromFile(basename(file));
        }
      } catch {
        // 半截行 / 坏记录：跳过看下一条
      }
    }
  }
  return undefined;
};

/** 新项目 id：`flying-free-<YYYYMMDD-HHmmss>-<4 位随机>`，时间戳让列表天然有序。 */
export const newProjectId = (now = new Date(), random = Math.random()): string => {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = Math.floor(random * 10_000)
    .toString()
    .padStart(4, "0");
  return `flying-free-${stamp}-${suffix}`;
};

export interface ListProjectsOptions {
  /** 会话记录根目录；会话记录在 `<sessionsRoot>/<projectId>/sessions` */
  sessionsRoot: string;
  running?: ReadonlySet<string>;
  includeArchived?: boolean;
}

export const listProjects = async (workCwd: string, options: ListProjectsOptions): Promise<ProjectSummary[]> => {
  const entries = await readdir(workCwd, { withFileTypes: true }).catch(() => []);
  const summaries: ProjectSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isProjectId(entry.name)) continue;
    const dir = join(workCwd, entry.name);
    const sessionsDir = projectSessionsDir(options.sessionsRoot, entry.name);
    const hasMarker = await exists(join(dir, META_FILE));
    const hasSessions = await exists(sessionsDir);
    if (!hasMarker && !hasSessions) continue;
    const meta = await readProjectMeta(dir, entry.name);
    if (meta.archived && options.includeArchived !== true) continue;
    await migrateLegacyArtifacts(dir);
    const [workflow, page, video, dirMtime, newestSession] = await Promise.all([
      readWorkflowEffective(dir),
      exists(join(dir, PAGE_FILE)),
      exists(join(dir, VIDEO_FILE)),
      mtimeOf(dir),
      mtimeOf(sessionsDir),
    ]);
    summaries.push({
      id: entry.name,
      title: await deriveTitle(sessionsDir, meta),
      dir,
      createdAt: meta.createdAt,
      updatedAt: Math.max(meta.updatedAt, dirMtime, newestSession),
      archived: meta.archived === true,
      running: options.running?.has(entry.name) === true,
      stage: workflow.stage,
      hasPage: page,
      hasVideo: video,
      ...(meta.template ? { template: meta.template } : {}),
      ...(meta.canvas ? { canvas: meta.canvas } : {}),
    });
  }
  summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  return summaries;
};

/* ───────── 注入给模型的 <project_state> ───────── */

export const projectStateOf = async (projectDir: string): Promise<ProjectState> => {
  await migrateLegacyArtifacts(projectDir);
  const [workflow, listing, machine, meta] = await Promise.all([
    readWorkflowEffective(projectDir),
    listProjectFiles(projectDir),
    readStateFile(projectDir),
    readProjectMeta(projectDir),
  ]);
  const files = listing.files.filter((file) => file.type === "file").map((file) => file.path);
  return {
    stage: workflow.stage,
    ...(machine?.selectedDraftId ? { selectedDraft: machine.selectedDraftId } : {}),
    ...(meta.template ? { template: meta.template } : {}),
    ...(meta.canvas ? { canvas: meta.canvas } : {}),
    ...(files.length > 0 ? { files: files.slice(0, 40) } : {}),
    ...(Object.keys(workflow.artifacts).length > 0 ? { artifacts: Object.fromEntries(Object.entries(workflow.artifacts).map(([key, value]) => [key, (value ?? []).join(", ")])) } : {}),
  };
};

/* ───────── 一次性快照（右侧面板首屏）───────── */

export interface ProjectSnapshot {
  project: ProjectSummary;
  workflow: WorkflowState;
  research: Research | null;
  drafts: Drafts | null;
  files: ProjectFile[];
  truncated: boolean;
  /** 成品页面 / 成片的相对路径（没有就不给） */
  page: string | null;
  video: string | null;
  /**
   * 页面 / 成片的版本戳（`修改时间-字节数`，没有文件为 null）。
   * 预览用它判断"文件真的变了"，变了才重新加载 iframe / 播放器。
   */
  pageVersion: string | null;
  videoVersion: string | null;
  /**
   * 预览地址前缀 `/preview/<key>/<projectId>`（见 `preview.ts`）。
   * 画布 iframe 用它拼地址：页面里的相对路径（CSS / 图片 / 音频）会继承这段前缀，才不会 401。
   */
  previewBase: string | null;
}

export const readProjectSnapshot = async (
  workCwd: string,
  projectId: string,
  options: {
    sessionsRoot: string;
    running?: ReadonlySet<string>;
    /** 预览地址前缀（服务端按项目算）；不给就是 null，前端退回带令牌的 raw 地址 */
    previewBase?: (projectId: string) => string;
  },
): Promise<ProjectSnapshot | null> => {
  const dir = projectDirOf(workCwd, projectId);
  if (!(await exists(dir))) return null;
  await migrateLegacyArtifacts(dir);
  const sessionsDir = projectSessionsDir(options.sessionsRoot, projectId);
  const [meta, workflow, research, drafts, listing, pageStamp, videoStamp] = await Promise.all([
    readProjectMeta(dir, projectId),
    readWorkflowEffective(dir),
    readResearch(dir),
    readDrafts(dir),
    listProjectFiles(dir),
    fileStamp(join(dir, PAGE_FILE)),
    fileStamp(join(dir, VIDEO_FILE)),
  ]);
  const page = pageStamp !== null;
  const video = videoStamp !== null;
  return {
    project: {
      id: projectId,
      title: await deriveTitle(sessionsDir, meta),
      dir,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      archived: meta.archived === true,
      running: options.running?.has(projectId) === true,
      stage: workflow.stage,
      hasPage: page,
      hasVideo: video,
      ...(meta.template ? { template: meta.template } : {}),
      ...(meta.canvas ? { canvas: meta.canvas } : {}),
    },
    workflow,
    research,
    drafts,
    files: listing.files,
    truncated: listing.truncated,
    page: page ? PAGE_FILE : null,
    video: video ? VIDEO_FILE : null,
    pageVersion: pageStamp,
    videoVersion: videoStamp,
    previewBase: options.previewBase?.(projectId) ?? null,
  };
};
