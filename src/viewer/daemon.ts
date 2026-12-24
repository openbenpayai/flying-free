/**
 * Viewer Daemon：独立常驻的共享作品展示后台服务。
 *
 * - 首次调用 `open_viewer` 时由 Viewer Client 按需拉起（当前 Node.js 可执行文件，detached + stdio ignore）；
 * - 通过 `viewer-runtime/runtime.lock` 做跨进程单实例互斥（原子创建、失效恢复、按实例标识释放）；
 * - 优先监听 31415，被占用时尝试历史备用端口，最后 `listen(0)`（只有 EADDRINUSE 才回退）；
 * - 运行状态写入 `viewer-runtime/runtime.json`（0600），`viewer.json` 保持 `{ port, key }` 结构；
 * - 收到私有管理接口 stop 或系统信号时优雅退出：释放端口，只清理当前实例的锁与运行记录，
 *   保留项目注册表、历史端口和页面访问 key。
 *
 * 也可直接作为脚本运行：
 *   node [--experimental-strip-types] src/viewer/daemon.ts --workspace <作品目录> --config-dir <配置目录> [--port <端口>]
 */
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_VIEWER_PORT, configDir, readSavedWorkCwd, resolveWorkspaceDir } from "../locations.ts";
import { closeAllBrowsers } from "../render/chrome.ts";
import type { ExportOptions, ExportResult } from "../render/export.ts";
import { createProjectStore } from "./projects.ts";
import { createViewerHttpServer, type ViewerHttpService } from "./server.ts";
import {
  PROJECTS_FILE,
  VIEWER_ADMIN_HEADER,
  VIEWER_LOG_FILE,
  VIEWER_PROTOCOL_VERSION,
  acquireInstanceLock,
  createViewerLogger,
  isProcessAlive,
  isRecord,
  loadOrCreateViewerSharedState,
  lockFileOf,
  newViewerKey,
  readAppVersion,
  readLockFile,
  readRuntimeRecord,
  releaseInstanceLock,
  removeRuntimeRecordIfOwned,
  writeRuntimeRecord,
  writeViewerSharedState,
  type LockAcquireResult,
  type ViewerLockRecord,
  type ViewerRuntimeRecord,
} from "./runtime.ts";

export interface ViewerDaemonOptions {
  /** 默认作品根目录；缺省按 FLYING_FREE_HOME > settings.json 的 workCwd > ~/flying-free 解析 */
  workspaceDir?: string;
  /** 配置目录（默认 `~/.flying-free`；测试用隔离目录） */
  configDir?: string;
  /** viewer.json 路径（默认 `<configDir>/viewer.json`） */
  viewerFile?: string;
  /** 运行时目录（默认 `<configDir>/viewer-runtime`） */
  runtimeDir?: string;
  /** 首选端口；`0` = 仅系统分配（测试用）；缺省 31415 优先 */
  port?: number;
  host?: string;
  viewerDist?: string;
  runExport?: (options: ExportOptions) => Promise<ExportResult>;
  onLog?: (line: string) => void;
  /** 进程内测试默认 `unref`（不拖住测试进程）；作为独立进程的主入口时传 `false` */
  unref?: boolean;
  /** 测试注入协议版本 / 应用版本 */
  protocolVersion?: number;
  appVersion?: string;
}

/** 启动宽限期：锁持有者进程存活但运行记录尚未写入时，视为正在启动而不是失效锁 */
const LOCK_START_GRACE_MS = 8000;

/** 校验锁持有者是否确实是健康存活的 Viewer 实例（实例身份 + PID + 健康检查）。 */
const runtimeHealthOk = async (runtime: ViewerRuntimeRecord): Promise<boolean> => {
  try {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/internal/health`, {
      method: "POST",
      signal: AbortSignal.timeout(500),
      headers: { "content-type": "application/json", [VIEWER_ADMIN_HEADER]: runtime.adminToken },
      body: "{}",
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return false;
    }
    const data = (await response.json().catch(() => null)) as unknown;
    return (
      isRecord(data) &&
      data.ok === true &&
      data.instanceId === runtime.instanceId &&
      data.pid === runtime.pid
    );
  } catch {
    return false;
  }
};

/**
 * 获取跨进程单实例锁：
 * - 持有者进程已退出 → 由 acquireInstanceLock 安全清理；
 * - 持有者进程存活 → 用运行记录里的实例身份 + 健康检查确认真的是 Viewer；
 *   在启动宽限期内视为并发启动，保持锁让客户端等待；
 *   超出宽限期且身份不匹配 / 健康检查失败（例如 PID 被复用）→ 校验锁内容未变后清理并重试。
 */
const acquireDaemonLock = async (
  lockFile: string,
  runtimeDir: string,
  record: ViewerLockRecord,
): Promise<LockAcquireResult> => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const result = await acquireInstanceLock(lockFile, record);
    if (result.acquired) return result;
    const holder = result.holder;
    if (holder === null) return result;
    const runtime = await readRuntimeRecord(runtimeDir);
    if (runtime && runtime.instanceId === holder.instanceId && runtime.pid === holder.pid) {
      if (await runtimeHealthOk(runtime)) return result;
    }
    if (isProcessAlive(holder.pid) && Date.now() - holder.createdAt < LOCK_START_GRACE_MS) return result;
    const state = await readLockFile(lockFile);
    if (state.record?.instanceId !== holder.instanceId || state.record?.pid !== holder.pid) return result;
    await rm(lockFile, { force: true }).catch(() => undefined);
  }
  return { acquired: false, holder: (await readLockFile(lockFile)).record };
};

export interface ViewerDaemonHandle {
  /** 锁已被其他存活的 Daemon 持有：本进程没有启动任何服务 */
  alreadyRunning: boolean;
  instanceId: string | null;
  pid: number;
  port: number;
  runtime: ViewerRuntimeRecord | null;
  server: ViewerHttpService | null;
  stop: () => Promise<void>;
  stopped: Promise<void>;
}

export const startViewerDaemon = async (options: ViewerDaemonOptions = {}): Promise<ViewerDaemonHandle> => {
  const configBase = resolve(options.configDir ?? configDir());
  const viewerFile = options.viewerFile ?? join(configBase, "viewer.json");
  const runtimeDir = options.runtimeDir ?? join(configBase, "viewer-runtime");
  const logFile = join(runtimeDir, VIEWER_LOG_FILE);
  const logger = createViewerLogger(logFile, options.onLog);
  const log = logger.log;
  const workspaceDir =
    options.workspaceDir !== undefined
      ? resolve(options.workspaceDir)
      : resolveWorkspaceDir({ saved: await readSavedWorkCwd(join(configBase, "settings.json")) });

  const instanceId = randomBytes(12).toString("hex");
  const lockFile = lockFileOf(runtimeDir);
  let server: ViewerHttpService | null = null;
  let runtime: ViewerRuntimeRecord | null = null;
  let lockAcquired = false;
  let stopping: Promise<void> | undefined;
  let resolveStopped: () => void = () => undefined;
  const stopped = new Promise<void>((resolveWait) => {
    resolveStopped = resolveWait;
  });

  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      try {
        await server?.close().catch(() => undefined);
        // Viewer 停止时一并关掉复用中的 Chrome，避免残留子进程与临时 profile
        await closeAllBrowsers().catch(() => undefined);
      } finally {
        if (runtime !== null) await removeRuntimeRecordIfOwned(runtimeDir, instanceId).catch(() => undefined);
        if (lockAcquired) await releaseInstanceLock(lockFile, instanceId).catch(() => undefined);
        log(`daemon stopped (pid ${process.pid}, instance ${instanceId})`);
        await logger.flush();
        resolveStopped();
      }
    })();
    return stopping;
  };

  const acquired = await acquireDaemonLock(lockFile, runtimeDir, {
    pid: process.pid,
    instanceId,
    createdAt: Date.now(),
  });
  if (!acquired.acquired) {
    log(`another Viewer daemon is running (pid ${acquired.holder?.pid ?? "?"}); skip start`);
    await logger.flush();
    resolveStopped();
    return {
      alreadyRunning: true,
      instanceId: null,
      pid: acquired.holder?.pid ?? 0,
      port: 0,
      runtime: null,
      server: null,
      stop: async () => undefined,
      stopped,
    };
  }
  lockAcquired = true;

  try {
    const initialPort = options.port !== undefined && options.port > 0 ? options.port : DEFAULT_VIEWER_PORT;
    const shared = await loadOrCreateViewerSharedState(viewerFile, initialPort);
    const key = shared?.key ?? newViewerKey();
    const appVersion = options.appVersion ?? (await readAppVersion());
    const protocolVersion = options.protocolVersion ?? VIEWER_PROTOCOL_VERSION;
    const adminToken = randomBytes(24).toString("base64url");
    const startedAt = Date.now();
    const projectStore = createProjectStore({ workspaceDir, file: join(runtimeDir, PROJECTS_FILE) });
    const http = createViewerHttpServer({
      cwd: workspaceDir,
      ...(options.host === undefined ? {} : { host: options.host }),
      key,
      projectStore,
      ...(options.viewerDist === undefined ? {} : { viewerDist: options.viewerDist }),
      ...(options.runExport === undefined ? {} : { runExport: options.runExport }),
      onLog: log,
      keepAlive: options.unref === false,
      admin: {
        token: adminToken,
        instanceId,
        protocolVersion,
        appVersion,
        startedAt,
        onStop: () => {
          void stop();
        },
      },
    });
    server = http;

    let boundPort = 0;
    if (options.port === 0) {
      boundPort = await http.listen(0);
    } else {
      const preferred = options.port ?? DEFAULT_VIEWER_PORT;
      const candidates: number[] = [preferred];
      if (shared !== undefined && shared.port !== preferred) candidates.push(shared.port);
      candidates.push(0);
      let lastError: unknown;
      for (const candidate of candidates) {
        try {
          boundPort = await http.listen(candidate);
          break;
        } catch (error) {
          // 只有端口占用才回退；其他启动错误明确报告
          if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
          lastError = error;
        }
      }
      if (boundPort === 0) throw lastError ?? new Error("没有可用端口");
    }

    // 成功监听后把实际端口写回 viewer.json（key 保持不变，旧版本也能继续使用这些字段）
    await writeViewerSharedState(viewerFile, { port: boundPort, key }).catch((error: unknown) => {
      log(`warning: 无法写入 viewer.json：${error instanceof Error ? error.message : String(error)}`);
    });
    runtime = {
      pid: process.pid,
      instanceId,
      protocolVersion,
      appVersion,
      port: boundPort,
      host: options.host ?? "127.0.0.1",
      startedAt,
      adminToken,
    };
    await writeRuntimeRecord(runtimeDir, runtime);
    log(`daemon started (pid ${process.pid}, port ${boundPort}, workspace ${workspaceDir})`);
    return {
      alreadyRunning: false,
      instanceId,
      pid: process.pid,
      port: boundPort,
      runtime,
      server: http,
      stop,
      stopped,
    };
  } catch (error) {
    log(`daemon start failed: ${error instanceof Error ? error.message : String(error)}`);
    await stop();
    throw error;
  }
};

/* ───────── 独立进程入口 ───────── */

const parseDaemonArgs = (argv: readonly string[]): { workspaceDir?: string; configDir?: string; port?: number } => {
  const parsed: { workspaceDir?: string; configDir?: string; port?: number } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--workspace" && next !== undefined) {
      parsed.workspaceDir = next;
      index += 1;
    } else if (arg === "--config-dir" && next !== undefined) {
      parsed.configDir = next;
      index += 1;
    } else if (arg === "--port" && next !== undefined && /^\d+$/.test(next)) {
      parsed.port = Number(next);
      index += 1;
    }
  }
  return parsed;
};

const isMainModule = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return resolve(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
};

if (isMainModule()) {
  const parsed = parseDaemonArgs(process.argv.slice(2));
  try {
    const handle = await startViewerDaemon({ ...parsed, unref: false });
    if (handle.alreadyRunning) {
      process.exit(0);
    }
    const shutdown = (): void => {
      void handle.stop().finally(() => process.exit(0));
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    void handle.stopped.then(() => process.exit(0));
  } catch {
    process.exit(1);
  }
}
