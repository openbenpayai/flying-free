import { hostname } from "node:os";
import { realpathSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { atomicWriteJson, exclusiveCreateJson } from "../shared/fs.ts";
import type { ViewerBusy, ViewerExportError } from "../viewer/state.ts";

export const EXPORT_LOCK_FILE = join(".ff", "export.lock");
export const EXPORT_STATUS_FILE = join(".ff", "export-status.json");

const HEARTBEAT_MS = 5_000;
const STALE_MS = 30_000;

interface ExportLockRecord {
  token: string;
  pid: number;
  host: string;
  startedAt: number;
  updatedAt: number;
}

interface ExportStatusRecord {
  token: string;
  busy: ViewerBusy | null;
  error: ViewerExportError | null;
}

export interface ExportRuntimeStatus {
  busy: ViewerBusy | null;
  error: ViewerExportError | null;
}

export class ExportBusyError extends Error {
  readonly code = "EXPORT_BUSY";

  constructor(message = "该项目已有导出任务在进行中，请稍候再试。") {
    super(message);
    this.name = "ExportBusyError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseLock = (value: unknown): ExportLockRecord | null => {
  if (!isRecord(value)) return null;
  const { token, pid, host, startedAt, updatedAt } = value;
  if (
    typeof token !== "string" ||
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    typeof host !== "string" ||
    typeof startedAt !== "number" ||
    typeof updatedAt !== "number"
  ) {
    return null;
  }
  return { token, pid, host, startedAt, updatedAt };
};

const parseStatus = (value: unknown): ExportStatusRecord | null => {
  if (!isRecord(value) || typeof value.token !== "string") return null;
  return {
    token: value.token,
    busy: isRecord(value.busy) ? (value.busy as unknown as ViewerBusy) : null,
    error: isRecord(value.error) ? (value.error as unknown as ViewerExportError) : null,
  };
};

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const lockIsActive = (lock: ExportLockRecord | null, now = Date.now()): boolean => {
  if (!lock || now - lock.updatedAt >= STALE_MS) return false;
  if (lock.host !== hostname()) return true;
  return processAlive(lock.pid);
};

const activeLock = async (projectDir: string): Promise<ExportLockRecord | null> => {
  const lock = parseLock(await readJson(join(projectDir, EXPORT_LOCK_FILE)));
  return lockIsActive(lock) ? lock : null;
};

const localRuntime = new Map<string, ExportRuntimeStatus & { token: string }>();
// 同一项目可能经符号链接路径（如 macOS /var → /private/var）打开：内存进度按真实路径归一
const runtimeKey = (projectDir: string): string => {
  try {
    return realpathSync(projectDir);
  } catch {
    return resolve(projectDir);
  }
};

export const readExportRuntimeStatus = async (projectDir: string): Promise<ExportRuntimeStatus> => {
  const key = runtimeKey(projectDir);
  const local = localRuntime.get(key);
  if (local) {
    const lock = await activeLock(projectDir);
    if (lock?.token === local.token) return { busy: local.busy, error: local.error };
    if (localRuntime.get(key)?.token === local.token) localRuntime.delete(key);
  }
  const statusFile = join(projectDir, EXPORT_STATUS_FILE);
  const status = parseStatus(await readJson(statusFile));
  if (!status) return { busy: null, error: null };
  const lock = await activeLock(projectDir);
  return {
    busy: lock?.token === status.token ? status.busy : null,
    error: status.error,
  };
};

export interface ExportLease {
  readonly token: string;
  update: (busy: ViewerBusy) => void;
  finish: (error?: ViewerExportError | null) => Promise<void>;
}

export const acquireExportLease = async (
  projectDir: string,
  initialBusy: ViewerBusy,
): Promise<ExportLease> => {
  const key = runtimeKey(projectDir);
  const lockFile = join(projectDir, EXPORT_LOCK_FILE);
  const statusFile = join(projectDir, EXPORT_STATUS_FILE);
  const token = randomBytes(12).toString("hex");
  const now = Date.now();
  const owner: ExportLockRecord = {
    token,
    pid: process.pid,
    host: hostname(),
    startedAt: now,
    updatedAt: now,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await exclusiveCreateJson(lockFile, owner, { mode: 0o600 });
      break;
    } catch {
      const current = parseLock(await readJson(lockFile));
      if (lockIsActive(current)) throw new ExportBusyError();
      if (current === null) {
        const info = await stat(lockFile).catch(() => undefined);
        if (info?.isFile() && Date.now() - info.mtimeMs < 2_000) throw new ExportBusyError();
      }
      await rm(lockFile, { force: true }).catch(() => undefined);
      if (attempt === 1) {
        try {
          await exclusiveCreateJson(lockFile, owner, { mode: 0o600 });
        } catch {
          throw new ExportBusyError();
        }
      }
    }
  }

  let latestBusy: ViewerBusy | null = initialBusy;
  let closed = false;
  let updateTimer: NodeJS.Timeout | undefined;
  let heartbeatInFlight: Promise<void> | undefined;
  let writeChain = Promise.resolve();
  const writeStatus = (busy: ViewerBusy | null, error: ViewerExportError | null): Promise<void> => {
    writeChain = writeChain
      .then(async () => {
        const current = parseLock(await readJson(lockFile));
        if (current?.token !== token) return;
        await atomicWriteJson(statusFile, { token, busy, error }, { mode: 0o600 });
      })
      .catch(() => undefined);
    return writeChain;
  };

  localRuntime.set(key, { token, busy: initialBusy, error: null });
  await writeStatus(initialBusy, null);

  const heartbeatTick = async (): Promise<void> => {
    if (closed) return;
    const current = parseLock(await readJson(lockFile));
    if (current?.token !== token || closed) return;
    await atomicWriteJson(lockFile, { ...owner, updatedAt: Date.now() }, { mode: 0o600 });
  };
  const heartbeat = setInterval(() => {
    if (closed) return;
    const run = heartbeatTick()
      .catch(() => undefined)
      .finally(() => {
        if (heartbeatInFlight === run) heartbeatInFlight = undefined;
      });
    heartbeatInFlight = run;
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const releaseLock = async (): Promise<void> => {
    const current = parseLock(await readJson(lockFile));
    if (current?.token === token) await rm(lockFile, { force: true }).catch(() => undefined);
  };

  return {
    token,
    update: (busy) => {
      if (closed) return;
      latestBusy = busy;
      if (localRuntime.get(key)?.token === token) {
        localRuntime.set(key, { token, busy, error: null });
      }
      if (updateTimer) return;
      updateTimer = setTimeout(() => {
        updateTimer = undefined;
        if (!closed) void writeStatus(latestBusy, null);
      }, 80);
      updateTimer.unref();
    },
    finish: async (error = null) => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      if (heartbeatInFlight) await heartbeatInFlight;
      if (updateTimer) clearTimeout(updateTimer);
      await writeStatus(null, error);
      await releaseLock();
      if (localRuntime.get(key)?.token === token) localRuntime.delete(key);
    },
  };
};

export const exportLockAge = async (projectDir: string): Promise<number | null> => {
  const info = await stat(join(projectDir, EXPORT_LOCK_FILE)).catch(() => undefined);
  return info?.isFile() ? Date.now() - info.mtimeMs : null;
};
