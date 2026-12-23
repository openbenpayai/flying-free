/**
 * Viewer 后台服务的共享运行时基础设施：
 * - `viewer.json`（端口 + 页面访问 key，保持原有结构）；
 * - `viewer-runtime/runtime.json`（服务发现信息与独立管理凭证）；
 * - `viewer-runtime/runtime.lock`（跨进程单实例锁，原子创建 + 失效恢复）；
 * - `viewer-runtime/viewer.log`（有上限的轮转日志，不记录 key / 管理凭证 / 完整预览链接）。
 *
 * 只依赖 Node.js 原生能力（macOS / Linux / Windows 通用）。
 */
import { randomBytes } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteJson, exclusiveCreateJson } from "../shared/fs.ts";

export const VIEWER_PROTOCOL_VERSION = 1;
export const VIEWER_ADMIN_HEADER = "x-flying-free-admin";
export const RUNTIME_DIR_NAME = "viewer-runtime";
export const RUNTIME_FILE = "runtime.json";
export const RUNTIME_LOCK_FILE = "runtime.lock";
export const PROJECTS_FILE = "projects.json";
export const VIEWER_LOG_FILE = "viewer.log";
const MAX_LOG_BYTES = 1_000_000;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value !== "";

const sleep = (ms: number): Promise<void> => new Promise((resolveWait) => setTimeout(resolveWait, ms));

/* ───────── 通用私有文件写入 ───────── */

export const ensurePrivateDir = async (dir: string): Promise<void> => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
};

/** 仅当前用户可读写的 JSON 文件（原子写入，0600）。 */
export const writePrivateJson = async (file: string, value: unknown): Promise<void> => {
  await ensurePrivateDir(dirname(file));
  await atomicWriteJson(file, value, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
};

export const readJsonFile = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

/* ───────── viewer.json（端口 + 页面访问 key） ───────── */

export interface ViewerSharedState {
  port: number;
  key: string;
}

export const newViewerKey = (): string => randomBytes(18).toString("base64url");

const parseViewerSharedState = (value: unknown): ViewerSharedState | undefined => {
  if (!isRecord(value)) return undefined;
  const { port, key } = value;
  if (typeof key !== "string" || key.length < 16) return undefined;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { port, key };
};

export const readViewerSharedState = async (file: string): Promise<ViewerSharedState | undefined> => {
  return parseViewerSharedState(await readJsonFile(file));
};

export const writeViewerSharedState = async (file: string, state: ViewerSharedState): Promise<void> => {
  await writePrivateJson(file, state);
};

/**
 * 读已有 viewer.json；没有就生成一份（原子独占创建，避免多进程同时初始化时互相覆盖 key）。
 * 配置目录不可写时返回 undefined，由调用方决定是否退回进程内随机 key。
 */
export const loadOrCreateViewerSharedState = async (
  file: string,
  defaultPort: number,
): Promise<ViewerSharedState | undefined> => {
  const parsed = await readJsonFile(file);
  // 旧配置迁移：只要 key 合法就保留；端口缺失 / 非法时先用默认端口占位，监听成功后写回实际端口
  if (isRecord(parsed) && typeof parsed.key === "string" && parsed.key.length >= 16) {
    const port = parsed.port;
    if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { port, key: parsed.key };
    }
    return { port: defaultPort, key: parsed.key };
  }
  const fresh: ViewerSharedState = { port: defaultPort, key: newViewerKey() };
  try {
    await ensurePrivateDir(dirname(file));
    await exclusiveCreateJson(file, fresh, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => undefined);
    return fresh;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const raced = await readViewerSharedState(file);
      if (raced) return raced;
      try {
        await writeViewerSharedState(file, fresh);
        return fresh;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
};

/* ───────── runtime.json（服务发现与私有管理凭证） ───────── */

export interface ViewerRuntimeRecord {
  pid: number;
  instanceId: string;
  protocolVersion: number;
  appVersion: string;
  port: number;
  host: string;
  startedAt: number;
  adminToken: string;
}

export const runtimeRecordFile = (runtimeDir: string): string => join(runtimeDir, RUNTIME_FILE);

const parseRuntimeRecord = (value: unknown): ViewerRuntimeRecord | undefined => {
  if (!isRecord(value)) return undefined;
  const { pid, instanceId, protocolVersion, appVersion, port, host, startedAt, adminToken } = value;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
  if (!isNonEmptyString(instanceId) || !isNonEmptyString(adminToken)) return undefined;
  if (typeof protocolVersion !== "number" || !Number.isInteger(protocolVersion)) return undefined;
  if (!isNonEmptyString(appVersion)) return undefined;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (!isNonEmptyString(host)) return undefined;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return undefined;
  return { pid, instanceId, protocolVersion, appVersion, port, host, startedAt, adminToken };
};

export const readRuntimeRecord = async (runtimeDir: string): Promise<ViewerRuntimeRecord | undefined> =>
  parseRuntimeRecord(await readJsonFile(runtimeRecordFile(runtimeDir)));

export const writeRuntimeRecord = async (runtimeDir: string, record: ViewerRuntimeRecord): Promise<void> => {
  await writePrivateJson(runtimeRecordFile(runtimeDir), record);
};

/** 只在运行记录属于当前实例时删除，避免误删新实例的状态。 */
export const removeRuntimeRecordIfOwned = async (runtimeDir: string, instanceId: string): Promise<void> => {
  const file = runtimeRecordFile(runtimeDir);
  const current = await readRuntimeRecord(runtimeDir);
  if (current?.instanceId !== instanceId) return;
  await rm(file, { force: true }).catch(() => undefined);
};

/* ───────── runtime.lock（跨进程单实例锁） ───────── */

export interface ViewerLockRecord {
  pid: number;
  instanceId: string;
  createdAt: number;
}

export const lockFileOf = (runtimeDir: string): string => join(runtimeDir, RUNTIME_LOCK_FILE);

const parseLockRecord = (value: unknown): ViewerLockRecord | null => {
  if (!isRecord(value)) return null;
  const { pid, instanceId, createdAt } = value;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (!isNonEmptyString(instanceId)) return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
  return { pid, instanceId, createdAt };
};

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export interface LockFileState {
  raw: string | null;
  record: ViewerLockRecord | null;
}

export const readLockFile = async (lockFile: string): Promise<LockFileState> => {
  let raw: string | null = null;
  try {
    raw = await readFile(lockFile, "utf8");
  } catch {
    return { raw: null, record: null };
  }
  try {
    return { raw, record: parseLockRecord(JSON.parse(raw)) };
  } catch {
    return { raw, record: null };
  }
};

export type LockAcquireResult =
  | { acquired: true; record: ViewerLockRecord }
  | { acquired: false; holder: ViewerLockRecord | null };

/**
 * 原子创建锁文件（`link` 独占），记录持有者 PID 与随机实例标识。
 * 已有锁的持有者进程仍存活时视为有效锁；进程已退出或锁内容损坏时安全恢复。
 */
export const acquireInstanceLock = async (
  lockFile: string,
  record: ViewerLockRecord,
): Promise<LockAcquireResult> => {
  await ensurePrivateDir(dirname(lockFile));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await exclusiveCreateJson(lockFile, record, { mode: 0o600 });
      await chmod(lockFile, 0o600).catch(() => undefined);
      return { acquired: true, record };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const state = await readLockFile(lockFile);
    if (state.record !== null && isProcessAlive(state.record.pid)) {
      return { acquired: false, holder: state.record };
    }
    // 持有者已退出 / 锁损坏：只在文件内容未被其他新实例替换时清理
    if (state.raw !== null) {
      const again = await readFile(lockFile, "utf8").catch(() => null);
      if (again === state.raw) await rm(lockFile, { force: true }).catch(() => undefined);
    }
    await sleep(15 * (attempt + 1));
  }
  const state = await readLockFile(lockFile);
  return { acquired: false, holder: state.record };
};

/** 只在锁属于当前实例时释放，避免误删其他新实例的锁。 */
export const releaseInstanceLock = async (lockFile: string, instanceId: string): Promise<void> => {
  const state = await readLockFile(lockFile);
  if (state.record?.instanceId !== instanceId) return;
  await rm(lockFile, { force: true }).catch(() => undefined);
};

/* ───────── 版本 ───────── */

const PACKAGE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");

export const readAppVersion = async (): Promise<string> => {
  const parsed = await readJsonFile(PACKAGE_FILE);
  if (isRecord(parsed) && isNonEmptyString(parsed.version)) return parsed.version;
  return "0.0.0";
};

/* ───────── 轮转日志 ───────── */

export interface ViewerLogger {
  log: (line: string) => void;
  flush: () => Promise<void>;
}

/**
 * 后台日志：每行带 ISO 时间戳；超过上限轮转为 `<file>.1`（只保留一份历史）。
 * 写入串行化、失败静默；调用方不得传入访问密钥、管理凭证或完整预览链接。
 */
export const createViewerLogger = (file: string, mirror?: (line: string) => void): ViewerLogger => {
  let chain = Promise.resolve();
  const log = (line: string): void => {
    const stamped = `[${new Date().toISOString()}] ${line}`;
    try {
      mirror?.(stamped);
    } catch {
      // 诊断回调不能影响后台服务
    }
    chain = chain
      .then(async () => {
        await ensurePrivateDir(dirname(file));
        const info = await stat(file).catch(() => undefined);
        if (info?.isFile() === true && info.size >= MAX_LOG_BYTES) {
          await rm(`${file}.1`, { force: true }).catch(() => undefined);
          await rename(file, `${file}.1`).catch(() => undefined);
        }
        await appendFile(file, `${stamped}\n`, { encoding: "utf8", mode: 0o600 });
      })
      .catch(() => undefined);
  };
  return { log, flush: () => chain };
};
