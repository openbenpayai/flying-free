/**
 * 整项目版本快照（源码、场景、页面、素材、旁白、字幕与方案）。
 *
 * 内容按 SHA-256 去重存入 `.ff/objects/`，索引保存在 `.ff/versions/index.json`。
 * 版本历史不包含 MP4、预览拼图、封面、缓存的依赖或 `.ff` 内部状态。恢复以整版为单位，
 * 先验证全部对象并保护当前状态；中途失败会回滚，避免只恢复一半。
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, atomicWriteJson } from "../shared/fs.ts";
import { calculateProjectFingerprint, listFingerprintFiles } from "./fingerprint.ts";

export const VERSIONS_DIR = join(".ff", "versions");
export const VERSION_INDEX_FILE = join(VERSIONS_DIR, "index.json");
export const VERSION_OBJECTS_DIR = join(".ff", "objects");

export type VersionTrigger = "manual" | "auto" | "restore" | "import";

export interface VersionFile {
  path: string;
  sha256: string;
  bytes: number;
}

export interface ProjectVersion {
  id: string;
  label: string;
  createdAt: number;
  trigger: VersionTrigger;
  pinned: boolean;
  fingerprint: string;
  files: VersionFile[];
  bytes: number;
}

interface VersionIndex {
  version: 1;
  versions: ProjectVersion[];
}

export interface VersionSummary {
  id: string;
  label: string;
  createdAt: number;
  trigger: VersionTrigger;
  pinned: boolean;
  fingerprint: string;
  fileCount: number;
  bytes: number;
  current: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sha256 = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

const normalizePath = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "");

const parseVersion = (value: unknown): ProjectVersion | undefined => {
  if (!isRecord(value) || !Array.isArray(value.files)) return undefined;
  if (typeof value.id !== "string" || typeof value.createdAt !== "number") return undefined;
  const files: VersionFile[] = [];
  for (const raw of value.files) {
    if (!isRecord(raw)) continue;
    if (
      typeof raw.path !== "string" ||
      typeof raw.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(raw.sha256) ||
      typeof raw.bytes !== "number"
    ) {
      continue;
    }
    files.push({ path: normalizePath(raw.path), sha256: raw.sha256, bytes: raw.bytes });
  }
  const trigger: VersionTrigger =
    value.trigger === "auto" || value.trigger === "restore" || value.trigger === "import" ? value.trigger : "manual";
  return {
    id: value.id,
    label: typeof value.label === "string" && value.label.trim() ? value.label.trim() : "未命名版本",
    createdAt: value.createdAt,
    trigger,
    pinned: value.pinned === true,
    fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : "",
    files,
    bytes: typeof value.bytes === "number" ? value.bytes : files.reduce((sum, file) => sum + file.bytes, 0),
  };
};

const readIndex = async (projectDir: string): Promise<VersionIndex> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, VERSION_INDEX_FILE), "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed.versions)) return { version: 1, versions: [] };
    return {
      version: 1,
      versions: parsed.versions.map(parseVersion).filter((item): item is ProjectVersion => item !== undefined),
    };
  } catch {
    return { version: 1, versions: [] };
  }
};

const writeIndex = (projectDir: string, versions: ProjectVersion[]): Promise<void> =>
  atomicWriteJson(join(projectDir, VERSION_INDEX_FILE), { version: 1, versions });

const sourceFilesOf = async (projectDir: string): Promise<string[]> => {
  const { files } = await listFingerprintFiles(projectDir);
  const visible = files.filter(
    (file) =>
      !file.toLowerCase().endsWith(".zip") &&
      file !== "preview.jpg" &&
      file !== "preview-detail.jpg" &&
      file !== "cover.jpg",
  );
  if (
    !visible.includes(".project.json") &&
    (await stat(join(projectDir, ".project.json")).catch(() => undefined))?.isFile() === true
  ) {
    visible.unshift(".project.json");
  }
  return visible;
};

const objectPath = (projectDir: string, hash: string): string => join(projectDir, VERSION_OBJECTS_DIR, hash);

const objectExists = async (projectDir: string, hash: string): Promise<boolean> => {
  const info = await stat(objectPath(projectDir, hash)).catch(() => undefined);
  return info?.isFile() === true;
};

const storeObject = async (projectDir: string, content: Buffer, hash: string): Promise<void> => {
  if (await objectExists(projectDir, hash)) return;
  await mkdir(join(projectDir, VERSION_OBJECTS_DIR), { recursive: true });
  await atomicWriteFile(objectPath(projectDir, hash), content);
};

const keepNewest = (versions: ProjectVersion[]): ProjectVersion[] => {
  const pinned = versions.filter((item) => item.pinned);
  const regular = versions
    .filter((item) => !item.pinned)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10);
  return [...pinned, ...regular].sort((a, b) => b.createdAt - a.createdAt);
};

export interface CreateVersionOptions {
  label?: string;
  pinned?: boolean;
  trigger?: VersionTrigger;
  now?: number;
}

/** 把当前所有可编辑源码与素材保存成一个整项目版本。 */
export const createVersion = async (
  projectDir: string,
  options: CreateVersionOptions = {},
): Promise<ProjectVersion> => {
  const now = options.now ?? Date.now();
  const paths = await sourceFilesOf(projectDir);
  const files: VersionFile[] = [];
  let bytes = 0;
  for (const relativePath of paths) {
    const content = await readFile(join(projectDir, relativePath)).catch(() => undefined);
    if (!content) continue;
    const hash = sha256(content);
    await storeObject(projectDir, content, hash);
    files.push({ path: relativePath, sha256: hash, bytes: content.byteLength });
    bytes += content.byteLength;
  }
  const fingerprint = (await calculateProjectFingerprint(projectDir)).fingerprint;
  const id = `v-${now.toString(36)}-${randomBytes(3).toString("hex")}`;
  const version: ProjectVersion = {
    id,
    label: options.label?.trim() || `版本 ${new Date(now).toLocaleString("zh-CN", { hour12: false })}`,
    createdAt: now,
    trigger: options.trigger ?? "manual",
    pinned: options.pinned === true,
    fingerprint,
    files,
    bytes,
  };
  const index = await readIndex(projectDir);
  await writeIndex(projectDir, keepNewest([version, ...index.versions]));
  return version;
};

/**
 * 在结构化修改或覆盖受保护页面之前自动留档。
 * 内容与最近版本完全一致时不重复创建。
 */
export const protectProjectBeforeChange = async (
  projectDir: string,
  label = "修改前自动留存",
): Promise<ProjectVersion | null> => {
  const paths = await sourceFilesOf(projectDir);
  if (paths.length === 0) return null;
  const currentFingerprint = (await calculateProjectFingerprint(projectDir)).fingerprint;
  const index = await readIndex(projectDir);
  const latest = [...index.versions].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (latest?.fingerprint === currentFingerprint) return null;
  return createVersion(projectDir, { label, trigger: "auto" });
};

export const listVersions = async (projectDir: string): Promise<VersionSummary[]> => {
  const [index, current] = await Promise.all([
    readIndex(projectDir),
    calculateProjectFingerprint(projectDir),
  ]);
  return [...index.versions]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((version) => ({
      id: version.id,
      label: version.label,
      createdAt: version.createdAt,
      trigger: version.trigger,
      pinned: version.pinned,
      fingerprint: version.fingerprint,
      fileCount: version.files.length,
      bytes: version.bytes,
      current: version.fingerprint === current.fingerprint,
    }));
};

export const readVersion = async (projectDir: string, id: string): Promise<ProjectVersion | null> => {
  const index = await readIndex(projectDir);
  return index.versions.find((item) => item.id === id) ?? null;
};

export interface RestoreVersionResult {
  version: ProjectVersion;
  previousVersion: ProjectVersion;
  restoredFiles: number;
  removedFiles: number;
}

const validateObjects = async (projectDir: string, version: ProjectVersion): Promise<Map<string, Buffer>> => {
  const objects = new Map<string, Buffer>();
  for (const file of version.files) {
    const content = await readFile(objectPath(projectDir, file.sha256)).catch(() => undefined);
    if (!content) throw new Error(`版本 ${version.id} 不完整：缺少对象 ${file.sha256}（${file.path}）`);
    if (sha256(content) !== file.sha256 || content.byteLength !== file.bytes) {
      throw new Error(`版本 ${version.id} 的对象校验失败：${file.path}`);
    }
    objects.set(file.sha256, content);
  }
  return objects;
};

const currentFileSet = async (projectDir: string): Promise<Set<string>> => new Set(await sourceFilesOf(projectDir));

const applyVersionFiles = async (
  projectDir: string,
  version: ProjectVersion,
  objects: Map<string, Buffer>,
): Promise<{ removedFiles: number }> => {
  const current = await currentFileSet(projectDir);
  const target = new Set(version.files.map((file) => normalizePath(file.path)));
  let removedFiles = 0;
  for (const relativePath of current) {
    if (target.has(relativePath)) continue;
    await rm(join(projectDir, relativePath), { force: true }).catch(() => undefined);
    removedFiles += 1;
  }
  for (const file of version.files) {
    const content = objects.get(file.sha256);
    if (!content) throw new Error(`版本对象缺失：${file.path}`);
    await atomicWriteFile(join(projectDir, normalizePath(file.path)), content);
  }
  return { removedFiles };
};

/**
 * 恢复一个整项目版本。恢复当前状态前会先保存当前快照；若写入失败，用该快照回滚。
 */
export const restoreVersion = async (
  projectDir: string,
  id: string,
  options: { now?: number } = {},
): Promise<RestoreVersionResult> => {
  const version = await readVersion(projectDir, id);
  if (!version) throw new Error(`版本不存在：${id}`);
  const objects = await validateObjects(projectDir, version);
  const currentFingerprint = (await calculateProjectFingerprint(projectDir)).fingerprint;
  let previousVersion: ProjectVersion;
  if (currentFingerprint === version.fingerprint) {
    const index = await readIndex(projectDir);
    const existing = index.versions.find((item) => item.fingerprint === currentFingerprint);
    previousVersion = existing ?? version;
  } else {
    previousVersion = await createVersion(projectDir, {
      label: `恢复 ${version.label} 前自动留存`,
      trigger: "restore",
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }
  try {
    const applied = await applyVersionFiles(projectDir, version, objects);
    const restored = await readVersion(projectDir, version.id);
    return {
      version: restored ?? version,
      previousVersion,
      restoredFiles: version.files.length,
      removedFiles: applied.removedFiles,
    };
  } catch (error) {
    try {
      const rollbackObjects = await validateObjects(projectDir, previousVersion);
      await applyVersionFiles(projectDir, previousVersion, rollbackObjects);
    } catch (rollbackError) {
      throw new Error(
        `恢复版本失败且回滚未完成：${error instanceof Error ? error.message : String(error)}；` +
          `${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
      );
    }
    throw error;
  }
};

export const setVersionPinned = async (projectDir: string, id: string, pinned: boolean): Promise<ProjectVersion> => {
  const index = await readIndex(projectDir);
  const found = index.versions.find((item) => item.id === id);
  if (!found) throw new Error(`版本不存在：${id}`);
  const updated = { ...found, pinned };
  await writeIndex(
    projectDir,
    keepNewest(index.versions.map((item) => (item.id === id ? updated : item))),
  );
  return updated;
};

/** 清理由索引实际引用的对象以外的陈旧对象；失败时不删除任何东西。 */
export const pruneVersionObjects = async (projectDir: string): Promise<number> => {
  const index = await readIndex(projectDir);
  const referenced = new Set(index.versions.flatMap((version) => version.files.map((file) => file.sha256)));
  const dir = join(projectDir, VERSION_OBJECTS_DIR);
  const names = await readdir(dir).catch(() => []);
  let removed = 0;
  for (const name of names) {
    if (referenced.has(name) || !/^[a-f0-9]{64}$/.test(name)) continue;
    if (!existsSync(join(dir, name))) continue;
    await rm(join(dir, name), { force: true });
    removed += 1;
  }
  return removed;
};
