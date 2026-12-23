/**
 * Viewer 的共享项目注册表（持久化在 `~/.flying-free/viewer-runtime/projects.json`）。
 *
 * 规则：
 * - 项目保留原始位置，不复制、不迁移；真实绝对路径作为登记身份（realpath 去重）；
 * - 默认作品根目录下的项目自动发现，优先保留目录名作为 Viewer ID；
 * - 外部项目仅在明确打开后登记，Viewer ID 为「目录名 + 稳定短路径摘要」；
 * - 已登记 ID 持久化，重复打开与重启后保持不变；
 * - 外部项目首次持久化登记前校验它确实像 flying-free 项目，拒绝任意普通目录；
 * - 项目目录不存在时记录仍保留（侧栏过滤掉），恢复可见。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isProjectId } from "../project/project.ts";
import { isRecord, readJsonFile, writePrivateJson } from "./runtime.ts";

export type ProjectSource = "default" | "external";

export interface ProjectEntry {
  viewerProjectId: string;
  /** 真实绝对路径 */
  dir: string;
  /** 原始目录名（不受 Viewer ID 摘要影响） */
  name: string;
  source: ProjectSource;
  registeredAt: number;
  lastOpenedAt: number;
}

export interface RegisterProjectResult {
  entry: ProjectEntry;
  created: boolean;
}

export interface ProjectStore {
  /** 全部已知项目（持久化登记 + 默认作品根目录自动发现），包含目录暂时缺失的记录 */
  list: () => Promise<ProjectEntry[]>;
  /** Viewer 路由 ID → 项目真实目录（缺目录由调用方判断） */
  resolveDir: (viewerProjectId: string) => Promise<string | undefined>;
  /** 登记 / 重新打开项目（realpath 去重；ID 稳定持久化） */
  register: (projectDir: string) => Promise<RegisterProjectResult>;
}

export interface ProjectStoreOptions {
  /** 默认作品根目录（自动发现范围） */
  workspaceDir: string;
  /** 持久化文件；`null` = 仅进程内（测试或临时展示服务） */
  file?: string | null;
}

const PROJECTS_VERSION = 1;
const PROJECT_ID_MAX = 64;
const HASH_LENGTHS = [8, 12, 16, 40] as const;

const sanitizeBase = (name: string): string => {
  const cleaned = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[.-]+$/g, "");
  return (cleaned || "project").slice(0, 55).replace(/[.-]+$/g, "") || "project";
};

const hashOfPath = (realDir: string): string => createHash("sha1").update(realDir).digest("hex");

const looksLikeProject = (dir: string): boolean =>
  existsSync(join(dir, ".project.json")) ||
  existsSync(join(dir, ".ff")) ||
  existsSync(join(dir, "page.html")) ||
  existsSync(join(dir, "composition.json"));

const discoverableProject = (dir: string): boolean =>
  existsSync(join(dir, ".project.json")) || existsSync(join(dir, ".ff"));

const parseEntry = (value: unknown): ProjectEntry | undefined => {
  if (!isRecord(value)) return undefined;
  const { viewerProjectId, dir, name, source, registeredAt, lastOpenedAt } = value;
  if (!isProjectId(viewerProjectId) || typeof dir !== "string" || dir === "") return undefined;
  if (typeof name !== "string" || name === "") return undefined;
  if (source !== "default" && source !== "external") return undefined;
  return {
    viewerProjectId,
    dir,
    name,
    source,
    registeredAt: typeof registeredAt === "number" && Number.isFinite(registeredAt) ? registeredAt : 0,
    lastOpenedAt: typeof lastOpenedAt === "number" && Number.isFinite(lastOpenedAt) ? lastOpenedAt : 0,
  };
};

export const createProjectStore = (options: ProjectStoreOptions): ProjectStore => {
  const workspaceDir = resolve(options.workspaceDir);
  const file = options.file ?? null;
  const persisted = new Map<string, ProjectEntry>();
  let loadPromise: Promise<void> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = queue.then(operation, operation);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const ensureLoaded = (): Promise<void> => {
    loadPromise ??= (async () => {
      if (file === null) return;
      const parsed = await readJsonFile(file);
      if (!isRecord(parsed) || !Array.isArray(parsed.projects)) return;
      const seenDirs = new Set<string>();
      for (const raw of parsed.projects) {
        const entry = parseEntry(raw);
        if (!entry) continue;
        if (persisted.has(entry.viewerProjectId) || seenDirs.has(entry.dir)) continue;
        persisted.set(entry.viewerProjectId, entry);
        seenDirs.add(entry.dir);
      }
    })();
    return loadPromise;
  };

  const persist = async (): Promise<void> => {
    if (file === null) return;
    const projects = [...persisted.values()].sort(
      (a, b) => a.registeredAt - b.registeredAt || a.viewerProjectId.localeCompare(b.viewerProjectId),
    );
    await writePrivateJson(file, { version: PROJECTS_VERSION, projects });
  };

  const workspaceRealDir = async (): Promise<string> => {
    const resolved = resolve(workspaceDir);
    return realpath(resolved).catch(() => resolved);
  };

  /** 分配外部项目 ID：目录名 + 稳定短路径摘要（控制长度与字符集） */
  const allocateExternalId = (realDir: string, usedIds: ReadonlySet<string>): string => {
    const base = sanitizeBase(basename(realDir));
    const hash = hashOfPath(realDir);
    for (const length of HASH_LENGTHS) {
      const suffix = hash.slice(0, length);
      const maxBase = PROJECT_ID_MAX - 1 - length;
      const trimmed = base.slice(0, maxBase).replace(/[.-]+$/g, "") || "project";
      const candidate = `${trimmed}-${suffix}`;
      if (isProjectId(candidate) && !usedIds.has(candidate)) return candidate;
    }
    return `p-${hash}`;
  };

  /** 默认作品根目录下的项目优先保留目录名；冲突时退回摘要后缀。 */
  const allocateDefaultId = (realDir: string, usedIds: ReadonlySet<string>): string => {
    const name = basename(realDir);
    if (isProjectId(name) && !usedIds.has(name)) return name;
    return allocateExternalId(realDir, usedIds);
  };

  const persistedDirSet = (): Set<string> => {
    const dirs = new Set<string>();
    for (const entry of persisted.values()) dirs.add(entry.dir);
    return dirs;
  };

  /** 自动发现默认作品根目录下符合现有识别规则的直接子目录。 */
  const discoverDefault = async (rootReal: string): Promise<ProjectEntry[]> => {
    const entries = await readdir(workspaceDir, { withFileTypes: true }).catch(() => []);
    const found: ProjectEntry[] = [];
    for (const dirent of entries) {
      if (!dirent.isDirectory() || !isProjectId(dirent.name)) continue;
      const candidate = join(workspaceDir, dirent.name);
      if (!discoverableProject(candidate)) continue;
      const real = await realpath(candidate).catch(() => candidate);
      if (dirname(real) !== rootReal) continue;
      if (persistedDirSet().has(real)) continue;
      // 先占位：同名默认项目在文件系统里本来就唯一（大小写敏感文件系统按名字去重）
      found.push({
        viewerProjectId: dirent.name,
        dir: real,
        name: dirent.name,
        source: "default",
        registeredAt: 0,
        lastOpenedAt: 0,
      });
    }
    return found;
  };

  /** 读取全部已知项目（不写盘）：持久化记录优先，默认目录自动发现补全，真实路径去重。 */
  const snapshot = async (): Promise<ProjectEntry[]> => {
    await ensureLoaded();
    const rootReal = await workspaceRealDir();
    const discovered = await discoverDefault(rootReal);
    const knownDirs = persistedDirSet();
    const usedIds = new Set<string>([...persisted.keys()]);
    const merged: ProjectEntry[] = [...persisted.values()];
    for (const entry of discovered) {
      if (knownDirs.has(entry.dir)) continue;
      let viewerProjectId = entry.viewerProjectId;
      if (usedIds.has(viewerProjectId)) viewerProjectId = allocateExternalId(entry.dir, usedIds);
      usedIds.add(viewerProjectId);
      knownDirs.add(entry.dir);
      merged.push({ ...entry, viewerProjectId });
    }
    return merged;
  };

  const list: ProjectStore["list"] = async () => snapshot();

  const resolveDir: ProjectStore["resolveDir"] = async (viewerProjectId) => {
    if (!isProjectId(viewerProjectId)) return undefined;
    const entries = await snapshot();
    return entries.find((entry) => entry.viewerProjectId === viewerProjectId)?.dir;
  };

  const register: ProjectStore["register"] = (projectDir) =>
    serial(async () => {
      await ensureLoaded();
      const inputDir = resolve(projectDir);
      let real: string;
      try {
        real = await realpath(inputDir);
      } catch {
        throw new Error(`项目目录不存在：${inputDir}`);
      }
      const info = await stat(real).catch(() => undefined);
      if (!info?.isDirectory()) throw new Error(`项目目录不存在：${inputDir}`);
      if (!looksLikeProject(real)) {
        throw new Error("该目录不是 flying-free 项目（缺少 .project.json / .ff / page.html），不能登记为作品。");
      }
      const now = Date.now();
      const existing = [...persisted.values()].find((entry) => entry.dir === real);
      if (existing) {
        const updated: ProjectEntry = { ...existing, lastOpenedAt: now };
        persisted.set(existing.viewerProjectId, updated);
        await persist();
        return { entry: updated, created: false };
      }
      // 可能是默认目录里尚未持久化的自动发现项目：先看 snapshot 里的确定性 ID
      const entries = await snapshot();
      const discovered = entries.find((entry) => entry.dir === real);
      const usedIds = new Set(entries.filter((entry) => entry.dir !== real).map((entry) => entry.viewerProjectId));
      if (discovered) {
        const entry: ProjectEntry = { ...discovered, registeredAt: now, lastOpenedAt: now };
        persisted.set(entry.viewerProjectId, entry);
        await persist();
        return { entry, created: false };
      }
      const rootReal = await workspaceRealDir();
      const isDefault = dirname(real) === rootReal;
      const viewerProjectId = isDefault ? allocateDefaultId(real, usedIds) : allocateExternalId(real, usedIds);
      const entry: ProjectEntry = {
        viewerProjectId,
        dir: real,
        name: basename(real),
        source: isDefault ? "default" : "external",
        registeredAt: now,
        lastOpenedAt: now,
      };
      persisted.set(viewerProjectId, entry);
      await persist();
      return { entry, created: true };
    });

  return { list, resolveDir, register };
};
