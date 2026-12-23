/**
 * 项目级写入协调：同一项目的结构化修改在进程内排队，并用独占锁避免多个进程同时改工程。
 *
 * 锁只保护短时间的源码 / 清单写入，不覆盖长时间导出或 Chrome 渲染。导出会在开始时捕获
 * 完整依赖指纹，因此即使导出期间项目继续改稿，成片也会准确关联到实际渲染的那一版。
 */
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { exclusiveCreateJson } from "../shared/fs.ts";

export const PROJECT_WRITE_LOCK_FILE = join(".ff", "write.lock");

interface WriteLockRecord {
  token: string;
  pid: number;
  host: string;
  startedAt: number;
  updatedAt: number;
}

export class ProjectWriteBusyError extends Error {
  readonly code = "PROJECT_WRITE_BUSY";

  constructor(message = "该项目正在被另一个任务修改，请稍后重试。") {
    super(message);
    this.name = "ProjectWriteBusyError";
  }
}

export interface ProjectWriteOptions {
  timeoutMs?: number;
  staleMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseLock = (value: unknown): WriteLockRecord | null => {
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

const lockIsActive = (lock: WriteLockRecord | null, staleMs: number, now = Date.now()): boolean => {
  if (!lock || now - lock.updatedAt >= staleMs) return false;
  if (lock.host !== hostname()) return true;
  return processAlive(lock.pid);
};

const queues = new Map<string, Promise<void>>();

const withLocalQueue = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const previous = queues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveCurrent) => {
    release = resolveCurrent;
  });
  const tail = previous.then(() => current);
  queues.set(key, tail);
  await previous;
  try {
    return await run();
  } finally {
    release();
    if (queues.get(key) === tail) queues.delete(key);
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const acquireDiskLock = async (
  projectDir: string,
  timeoutMs: number,
  staleMs: number,
): Promise<{ token: string; release: () => Promise<void> }> => {
  const file = join(projectDir, PROJECT_WRITE_LOCK_FILE);
  const token = randomBytes(12).toString("hex");
  const now = Date.now();
  const owner: WriteLockRecord = {
    token,
    pid: process.pid,
    host: hostname(),
    startedAt: now,
    updatedAt: now,
  };
  const deadline = now + timeoutMs;
  for (;;) {
    try {
      await exclusiveCreateJson(file, owner, { mode: 0o600 });
      break;
    } catch {
      const current = parseLock(await readJson(file));
      if (!lockIsActive(current, staleMs)) {
        if (current === null) {
          const info = await stat(file).catch(() => undefined);
          if (info?.isFile() && Date.now() - info.mtimeMs < 2_000) {
            if (Date.now() >= deadline) throw new ProjectWriteBusyError();
            await sleep(25);
            continue;
          }
        }
        await rm(file, { force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new ProjectWriteBusyError();
      await sleep(25);
    }
  }
  return {
    token,
    release: async () => {
      const current = parseLock(await readJson(file));
      if (current?.token === token) await rm(file, { force: true }).catch(() => undefined);
    },
  };
};

/** 串行执行一段项目写入；同一目录内排队，跨进程由 `.ff/write.lock` 互斥。 */
export const withProjectWrite = async <T>(
  projectDir: string,
  run: () => Promise<T>,
  options: ProjectWriteOptions = {},
): Promise<T> => {
  const key = resolve(projectDir);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const staleMs = options.staleMs ?? 60_000;
  return withLocalQueue(key, async () => {
    const lock = await acquireDiskLock(projectDir, timeoutMs, staleMs);
    try {
      return await run();
    } finally {
      await lock.release();
    }
  });
};
