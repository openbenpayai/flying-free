/**
 * Viewer Client：MCP 使用的轻量客户端。
 *
 * 职责：
 * - 发现共享 Viewer Daemon（读取 `viewer-runtime/runtime.json`，校验实例身份、协议版本与健康状态）；
 * - 不存在时按需拉起独立后台进程（detached，不依赖宿主 Agent 生命周期），并发启动通过单实例锁收敛；
 * - 通过私有管理接口（独立管理凭证）注册当前项目并取得统一预览链接；
 * - 已运行的健康服务始终复用其实际端口（即使 31415 后来释放也不主动切换）；
 * - 若发现仍存活但协议不兼容的服务，明确提示用户停止旧服务后重试，不静默启动第二个新版实例。
 *
 * 同时提供不启动服务的 `viewerStatus` / `viewerStop` 供 CLI 管理命令使用。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir as defaultConfigDir } from "../locations.ts";
import type { ViewerBusy } from "./state.ts";
import type { OpenViewerResult, ViewerService } from "./server.ts";
import {
  VIEWER_ADMIN_HEADER,
  VIEWER_LOG_FILE,
  VIEWER_PROTOCOL_VERSION,
  isProcessAlive,
  isRecord,
  lockFileOf,
  readLockFile,
  readRuntimeRecord,
  type ViewerRuntimeRecord,
} from "./runtime.ts";

export interface ViewerClientOptions {
  /** 作品根目录：拉起 Daemon 时作为默认作品根目录传入 */
  cwd: string;
  /** 配置目录（默认 `~/.flying-free` 或 FLYING_FREE_CONFIG_DIR；测试用隔离目录） */
  configDir?: string;
  viewerFile?: string;
  runtimeDir?: string;
  /** 首选端口覆盖（测试用；缺省 Daemon 优先 31415） */
  port?: number;
  /** 等待 Daemon 就绪的上限（毫秒），默认 8000 */
  startupTimeoutMs?: number;
  /** 测试注入 Daemon 入口脚本；默认同目录的 daemon.ts / daemon.js */
  daemonEntry?: string;
  onLog?: (line: string) => void;
}

export interface ViewerControlOptions {
  configDir?: string;
  runtimeDir?: string;
}

interface HealthPayload {
  ok?: unknown;
  instanceId?: unknown;
  pid?: unknown;
  port?: unknown;
  appVersion?: unknown;
  protocolVersion?: unknown;
  startedAt?: unknown;
}

interface StatusPayload extends HealthPayload {
  running?: unknown;
  projectCount?: unknown;
  activeExports?: unknown;
}

interface RegisterPayload {
  ok?: unknown;
  viewerProjectId?: unknown;
  projectId?: unknown;
  port?: unknown;
  url?: unknown;
  message?: unknown;
  error?: unknown;
}

interface ErrorPayload {
  error?: unknown;
  message?: unknown;
}

export type RuntimeProbe =
  | { kind: "none" }
  | { kind: "stale"; runtime: ViewerRuntimeRecord }
  | {
      kind: "healthy";
      runtime: ViewerRuntimeRecord;
      health: {
        instanceId: string;
        pid: number;
        port: number;
        appVersion: string;
        protocolVersion: number;
        startedAt: number;
      };
    }
  | {
      kind: "incompatible";
      runtime: ViewerRuntimeRecord;
      health?: { protocolVersion?: number; appVersion?: string; pid?: number };
    };

const sleep = (ms: number): Promise<void> => new Promise((resolveWait) => setTimeout(resolveWait, ms));

const controlPaths = (options: ViewerControlOptions): { base: string; runtimeDir: string } => {
  const base = resolve(options.configDir ?? defaultConfigDir());
  return { base, runtimeDir: options.runtimeDir ?? join(base, "viewer-runtime") };
};

const adminRequest = async <T>(
  runtime: ViewerRuntimeRecord,
  action: string,
  body: unknown,
  timeoutMs = 800,
): Promise<{ status: number; json: T | null }> => {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/internal/${encodeURIComponent(action)}`, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "content-type": "application/json",
      [VIEWER_ADMIN_HEADER]: runtime.adminToken,
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text().catch(() => "");
  let json: T | null = null;
  try {
    json = (text === "" ? null : JSON.parse(text)) as T | null;
  } catch {
    json = null;
  }
  return { status: response.status, json };
};

/** 探测共享 Viewer 服务：读取 runtime.json 并验证实例身份、协议与健康状态。 */
export const probeViewerRuntime = async (runtimeDir: string, timeoutMs = 700): Promise<RuntimeProbe> => {
  const runtime = await readRuntimeRecord(runtimeDir);
  if (!runtime) return { kind: "none" };
  let result: { status: number; json: HealthPayload | null };
  try {
    result = await adminRequest<HealthPayload>(runtime, "health", {}, timeoutMs);
  } catch {
    return { kind: "stale", runtime };
  }
  const data = isRecord(result.json) ? result.json : null;
  if (result.status === 200 && data && data.ok === true) {
    // 先验证服务实例身份，再考虑协议与项目路径
    if (data.instanceId !== runtime.instanceId || data.pid !== runtime.pid) {
      return { kind: "stale", runtime };
    }
    if (typeof data.protocolVersion === "number" && data.protocolVersion !== VIEWER_PROTOCOL_VERSION) {
      return {
        kind: "incompatible",
        runtime,
        health: {
          protocolVersion: data.protocolVersion,
          ...(typeof data.appVersion === "string" ? { appVersion: data.appVersion } : {}),
          ...(typeof data.pid === "number" ? { pid: data.pid } : {}),
        },
      };
    }
    if (data.protocolVersion !== runtime.protocolVersion) {
      return {
        kind: "incompatible",
        runtime,
        health: {
          ...(typeof data.protocolVersion === "number" ? { protocolVersion: data.protocolVersion } : {}),
          ...(typeof data.appVersion === "string" ? { appVersion: data.appVersion } : {}),
        },
      };
    }
    if (
      data.port === runtime.port &&
      typeof data.appVersion === "string" &&
      typeof data.startedAt === "number"
    ) {
      return {
        kind: "healthy",
        runtime,
        health: {
          instanceId: runtime.instanceId,
          pid: runtime.pid,
          port: data.port,
          appVersion: data.appVersion,
          protocolVersion: data.protocolVersion,
          startedAt: data.startedAt,
        },
      };
    }
    return { kind: "stale", runtime };
  }
  if (
    data &&
    typeof data.protocolVersion === "number" &&
    data.protocolVersion !== VIEWER_PROTOCOL_VERSION &&
    data.instanceId === runtime.instanceId &&
    data.pid === runtime.pid
  ) {
    return { kind: "incompatible", runtime, health: { protocolVersion: data.protocolVersion } };
  }
  return { kind: "stale", runtime };
};

const incompatibleError = (probe: Extract<RuntimeProbe, { kind: "incompatible" }>): Error => {
  const found = probe.health?.protocolVersion ?? probe.runtime.protocolVersion;
  return new Error(
    `发现正在运行但不兼容的 Viewer 服务（协议 ${found}，当前需要 ${VIEWER_PROTOCOL_VERSION}）。请先运行 npx flying-free viewer stop 后重试。`,
  );
};

const waitForHealthy = async (
  runtimeDir: string,
  timeoutMs: number,
): Promise<Extract<RuntimeProbe, { kind: "healthy" | "incompatible" }> | undefined> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    const probe = await probeViewerRuntime(runtimeDir, Math.max(120, Math.min(700, remaining > 0 ? remaining : 120)));
    if (probe.kind === "healthy" || probe.kind === "incompatible") return probe;
    if (Date.now() >= deadline) return undefined;
    await sleep(50);
  }
};

/** 我们自己拉起的 Daemon 若提前退出且没有别的实例持有锁，尽快失败并带出日志最后一行。 */
const waitForSpawnedDaemon = async (
  runtimeDir: string,
  timeoutMs: number,
  child: ChildProcess,
): Promise<Extract<RuntimeProbe, { kind: "healthy" | "incompatible" }> | undefined> => {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  let exitedAt: number | undefined;
  for (;;) {
    const remaining = deadline - Date.now();
    const probe = await probeViewerRuntime(runtimeDir, Math.max(120, Math.min(700, remaining > 0 ? remaining : 120)));
    if (probe.kind === "healthy" || probe.kind === "incompatible") return probe;
    if (exited || child.exitCode !== null) {
      exitedAt ??= Date.now();
      const lock = await readLockFile(lockFileOf(runtimeDir));
      const anotherActive = lock.record !== null && isProcessAlive(lock.record.pid) && lock.record.pid !== child.pid;
      if (!anotherActive && Date.now() - exitedAt > 120) return undefined;
    }
    if (Date.now() >= deadline) return undefined;
    await sleep(50);
  }
};

const readLogTail = async (file: string): Promise<string> => {
  try {
    const text = await readFile(file, "utf8");
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const last = lines[lines.length - 1] ?? "";
    return last.replace(/^\[[^\]]*\]\s*/, "").slice(0, 240);
  } catch {
    return "";
  }
};

const defaultDaemonEntry = (): string => {
  const here = fileURLToPath(import.meta.url);
  return join(dirname(here), `daemon${extname(here)}`);
};

/** 拉起独立后台 Daemon：独立进程、独立日志、stdio 断开，不随宿主 Agent 退出。 */
const spawnDaemon = async (options: ViewerClientOptions, base: string): Promise<ChildProcess> => {
  const entry = options.daemonEntry ?? defaultDaemonEntry();
  const isTs = extname(entry) === ".ts";
  const args = [
    ...(isTs ? ["--experimental-strip-types"] : []),
    entry,
    "--workspace",
    resolve(options.cwd),
    "--config-dir",
    base,
    ...(options.port === undefined ? [] : ["--port", String(options.port)]),
  ];
  return await new Promise<ChildProcess>((resolveSpawn, rejectSpawn) => {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    });
    child.once("error", (error) => rejectSpawn(error));
    child.once("spawn", () => {
      child.unref();
      resolveSpawn(child);
    });
  });
};

const registerProject = async (
  runtime: ViewerRuntimeRecord,
  projectDir: string,
): Promise<{ viewerProjectId: string; url: string; port: number }> => {
  const result = await adminRequest<RegisterPayload>(runtime, "register", { projectDir }, 5000);
  const data = isRecord(result.json) ? result.json : null;
  if (
    result.status !== 200 ||
    !data ||
    data.ok !== true ||
    typeof data.viewerProjectId !== "string" ||
    typeof data.url !== "string"
  ) {
    const message =
      data && typeof data.message === "string" && data.message !== ""
        ? data.message
        : `登记项目失败（HTTP ${result.status}）`;
    const error = new Error(message) as Error & { retryable?: boolean };
    // 4xx 表示项目本身不合法（目录不存在 / 不像 flying-free 项目），不重试
    error.retryable = result.status >= 500 || result.status === 0 || (data?.error !== undefined && result.status !== 400);
    throw error;
  }
  return {
    viewerProjectId: data.viewerProjectId,
    url: data.url,
    port: typeof data.port === "number" ? data.port : runtime.port,
  };
};

/** 创建 MCP 使用的 Viewer Client（实现 ViewerService）。 */
export const createViewerClient = (options: ViewerClientOptions): ViewerService => {
  const base = resolve(options.configDir ?? defaultConfigDir());
  const runtimeDir = resolve(options.runtimeDir ?? join(base, "viewer-runtime"));
  const startupTimeoutMs = options.startupTimeoutMs ?? 8000;
  const log = options.onLog ?? (() => undefined);
  const opened = new Map<string, { url: string; viewerProjectId: string; port: number }>();
  let starting: Promise<{ runtime: ViewerRuntimeRecord; started: boolean }> | undefined;

  const ensureRuntime = async (): Promise<{ runtime: ViewerRuntimeRecord; reused: boolean }> => {
    const first = await probeViewerRuntime(runtimeDir);
    if (first.kind === "healthy") return { runtime: first.runtime, reused: true };
    if (first.kind === "incompatible") throw incompatibleError(first);
    if (starting) {
      const pending = await starting;
      return { runtime: pending.runtime, reused: true };
    }
    const pending = (async (): Promise<{ runtime: ViewerRuntimeRecord; started: boolean }> => {
      // 再次检查：可能另一个进程刚刚起好服务
      const again = await probeViewerRuntime(runtimeDir);
      if (again.kind === "healthy") return { runtime: again.runtime, started: false };
      if (again.kind === "incompatible") throw incompatibleError(again);

      const lockState = await readLockFile(lockFileOf(runtimeDir));
      const lockActive = lockState.record !== null && isProcessAlive(lockState.record.pid);
      if (lockActive) {
        // 另一个 Daemon 正在启动：等待它就绪，不另起第二个
        log(`[viewer-client] 等待已有 Viewer 服务就绪（pid ${lockState.record?.pid ?? "?"}）`);
        const waited = await waitForHealthy(runtimeDir, startupTimeoutMs);
        if (waited === undefined || waited.kind !== "healthy") {
          if (waited?.kind === "incompatible") throw incompatibleError(waited);
          throw new Error("等待已有的 Viewer 后台服务就绪超时。请稍后重试，或运行 npx flying-free viewer status 查看。");
        }
        return { runtime: waited.runtime, started: false };
      }

      log("[viewer-client] 未发现运行中的 Viewer 服务，启动后台服务");
      const child = await spawnDaemon(options, base);
      const waited = await waitForSpawnedDaemon(runtimeDir, startupTimeoutMs, child);
      if (waited?.kind === "incompatible") throw incompatibleError(waited);
      if (waited === undefined || waited.kind !== "healthy") {
        const tail = await readLogTail(join(runtimeDir, VIEWER_LOG_FILE));
        throw new Error(
          `启动 Viewer 后台服务失败${tail === "" ? "" : `：${tail}`}。可运行 npx flying-free viewer status 查看；日志：${join(runtimeDir, VIEWER_LOG_FILE)}`,
        );
      }
      return { runtime: waited.runtime, started: true };
    })();
    starting = pending;
    try {
      const result = await pending;
      return { runtime: result.runtime, reused: !result.started };
    } finally {
      if (starting === pending) starting = undefined;
    }
  };

  const open = async (projectDir: string, projectId?: string): Promise<OpenViewerResult> => {
    const dir = resolve(projectDir);
    const info = await stat(dir).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`项目目录不存在：${dir}`);
    const realDir = await realpath(dir).catch(() => dir);
    let ensured = await ensureRuntime();
    let registered: { viewerProjectId: string; url: string; port: number };
    try {
      registered = await registerProject(ensured.runtime, realDir);
    } catch (error) {
      const retryable = (error as { retryable?: boolean }).retryable === true;
      if (!retryable) throw error;
      // Daemon 可能刚重启：重新发现 / 再起一次，然后重试登记
      ensured = await ensureRuntime();
      registered = await registerProject(ensured.runtime, realDir);
    }
    const record = { url: registered.url, viewerProjectId: registered.viewerProjectId, port: registered.port };
    opened.set(dir, record);
    opened.set(realDir, record);
    return {
      projectId: projectId ?? basename(dir),
      viewerProjectId: registered.viewerProjectId,
      url: registered.url,
      port: registered.port,
      reused: ensured.reused,
    };
  };

  return {
    open,
    urlOf: (projectDir: string): string | undefined => {
      const dir = resolve(projectDir);
      return opened.get(dir)?.url ?? opened.get(projectDir)?.url;
    },
    setBusy: (_projectId: string, _busy: ViewerBusy | null): void => {
      // MCP 的 render_video 进度通过项目级导出协调文件（.ff/export-status.json）跨进程同步，
      // Daemon 读取该状态并展示在作品页 / 侧栏；客户端不需要额外的内存上报通道。
    },
    close: async (): Promise<void> => {
      // 只断开当前客户端缓存，不停止共享 Daemon：所有 Agent 退出后 Viewer 仍可访问
      opened.clear();
    },
  };
};

/* ───────── CLI 管理（不启动服务、不修改配置） ───────── */

export interface ViewerStatusResult {
  running: boolean;
  healthy?: boolean;
  compatible?: boolean;
  pid?: number;
  port?: number;
  version?: string;
  protocolVersion?: number;
  startedAt?: number;
  projectCount?: number;
  activeExports?: number;
  warning?: string;
}

export const viewerStatus = async (options: ViewerControlOptions = {}): Promise<ViewerStatusResult> => {
  const { runtimeDir } = controlPaths(options);
  const probe = await probeViewerRuntime(runtimeDir);
  if (probe.kind === "none" || probe.kind === "stale") return { running: false };
  if (probe.kind === "incompatible") {
    let payload: StatusPayload | null = null;
    try {
      const result = await adminRequest<StatusPayload>(probe.runtime, "status", {});
      if (result.status === 200 && isRecord(result.json)) payload = result.json;
    } catch {
      payload = null;
    }
    const protocolVersion =
      typeof payload?.protocolVersion === "number"
        ? payload.protocolVersion
        : (probe.health?.protocolVersion ?? probe.runtime.protocolVersion);
    return {
      running: true,
      healthy: true,
      compatible: false,
      pid: probe.runtime.pid,
      port: probe.runtime.port,
      version:
        typeof payload?.appVersion === "string"
          ? payload.appVersion
          : (probe.health?.appVersion ?? probe.runtime.appVersion),
      protocolVersion,
      startedAt: probe.runtime.startedAt,
      ...(typeof payload?.projectCount === "number" ? { projectCount: payload.projectCount } : {}),
      ...(typeof payload?.activeExports === "number" ? { activeExports: payload.activeExports } : {}),
      warning: `协议不兼容：服务协议 ${protocolVersion}，当前需要 ${VIEWER_PROTOCOL_VERSION}；请运行 npx flying-free viewer stop 后重新打开作品。`,
    };
  }
  const { runtime } = probe;
  let payload: StatusPayload | null = null;
  try {
    const result = await adminRequest<StatusPayload>(runtime, "status", {});
    if (result.status === 200 && isRecord(result.json)) payload = result.json;
  } catch {
    payload = null;
  }
  return {
    running: true,
    healthy: true,
    compatible: true,
    pid: runtime.pid,
    port: runtime.port,
    version: runtime.appVersion,
    protocolVersion: runtime.protocolVersion,
    startedAt: runtime.startedAt,
    projectCount: typeof payload?.projectCount === "number" ? payload.projectCount : 0,
    activeExports: typeof payload?.activeExports === "number" ? payload.activeExports : 0,
  };
};

export interface ViewerStopResult {
  stopped: boolean;
  wasRunning: boolean;
}

export const viewerStop = async (options: ViewerControlOptions = {}): Promise<ViewerStopResult> => {
  const { runtimeDir } = controlPaths(options);
  const probe = await probeViewerRuntime(runtimeDir);
  if (probe.kind === "none" || probe.kind === "stale") return { stopped: false, wasRunning: false };
  const stoppedInstanceId = probe.runtime.instanceId;
  let result: { status: number; json: ErrorPayload | null };
  try {
    result = await adminRequest<ErrorPayload>(probe.runtime, "stop", {}, 2000);
  } catch {
    throw new Error("停止 Viewer 服务失败：服务未响应。");
  }
  if (result.status === 409) {
    const message =
      isRecord(result.json) && typeof result.json.message === "string" && result.json.message !== ""
        ? result.json.message
        : "有导出任务正在进行中，暂时不能停止 Viewer 服务。";
    throw new Error(message);
  }
  if (result.status !== 200 || !isRecord(result.json) || result.json.ok !== true) {
    const message =
      isRecord(result.json) && typeof result.json.message === "string" && result.json.message !== ""
        ? result.json.message
        : `停止 Viewer 服务失败（HTTP ${result.status}）。`;
    throw new Error(message);
  }
  // 等当前实例完成清理（释放端口、清理锁与 runtime.json）
  const deadline = Date.now() + 3000;
  for (;;) {
    const next = await probeViewerRuntime(runtimeDir, 300);
    const lock = await readLockFile(lockFileOf(runtimeDir));
    const lockCleared = lock.record === null || lock.record.instanceId !== stoppedInstanceId;
    if ((next.kind === "none" || next.kind === "stale") && lockCleared) break;
    if (Date.now() >= deadline) break;
    await sleep(40);
  }
  return { stopped: true, wasRunning: true };
};
