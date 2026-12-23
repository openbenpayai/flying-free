/**
 * 共享 Viewer Daemon / Client 测试：
 * - 端口优先策略、历史备用端口与重启重新评估；
 * - 共享作品库：默认目录自动发现、外部同名项目独立预览与持久化、路径去重、失效隐藏；
 * - 跨进程并发首次启动只产生一个 Daemon；Agent 退出后 Viewer 仍可访问；
 * - 私有管理接口安全边界（认证 / 拒绝浏览器来源 / 预览 key 不能管理 / 非法目录拒绝）；
 * - MCP 与 Viewer 导出互斥、Viewer 导出进行中拒绝 stop、停服保留项目注册表与访问 key；
 * - 失效锁恢复、按所有者清理；协议不兼容提示停止旧服务而不静默另起；
 * - MCP 接口兼容（viewerProjectId / previewUrl / 同名项目路径解析）；
 * - 两个真实 MCP 子进程（模拟 Codex / WorkBuddy）共享同一 Daemon 与作品库。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer as createNetServer, type AddressInfo as NetAddressInfo } from "node:net";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageRootOf } from "../cli/commands.ts";
import { createMcpServer, type JsonRpcResponse, type ToolResult } from "../mcp/server.ts";
import { ExportBusyError, acquireExportLease } from "../project/export-coordinator.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";
import type { ExportOptions, ExportResult, TechnicalCheck } from "../render/export.ts";
import { createViewerClient, probeViewerRuntime, viewerStatus, viewerStop } from "./client.ts";
import { startViewerDaemon, type ViewerDaemonHandle } from "./daemon.ts";
import {
  VIEWER_ADMIN_HEADER,
  VIEWER_PROTOCOL_VERSION,
  acquireInstanceLock,
  isProcessAlive,
  lockFileOf,
  readLockFile,
  readRuntimeRecord,
  readViewerSharedState,
  releaseInstanceLock,
  removeRuntimeRecordIfOwned,
  runtimeRecordFile,
  writePrivateJson,
  writeRuntimeRecord,
} from "./runtime.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const makeProject = async (
  dir: string,
  options: { id?: string; title: string; body?: string },
): Promise<string> => {
  await mkdir(dir, { recursive: true });
  const id = options.id ?? basename(dir);
  await writeFile(
    join(dir, ".project.json"),
    JSON.stringify({ id, title: options.title, canvas: "16:9", createdAt: 1, updatedAt: Date.now() }),
  );
  await writeFile(join(dir, "page.html"), options.body ?? `<!doctype html><h1>${options.title}</h1>`);
  return dir;
};

const freePort = async (): Promise<number> => {
  const server = createNetServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const port = (server.address() as NetAddressInfo).port;
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  return port;
};

const occupyPort = async (port: number): Promise<{ port: number; close: () => Promise<void> }> => {
  const server = createNetServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, "127.0.0.1", () => resolveListen());
  });
  return {
    port,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
};

const waitFor = async (predicate: () => Promise<boolean> | boolean, timeoutMs = 4000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
};

const passTechnicalCheck = (width = 1920, height = 1080, fps = 30, durationMs = 5000): TechnicalCheck => ({
  status: "pass",
  video: { width, height, fps, durationMs, codec: "h264" },
  audio: { present: false },
  checks: [
    { id: "video-resolution", status: "pass", message: `分辨率 ${width}×${height}（h264）` },
    { id: "video-fps", status: "pass", message: `帧率 ${fps} fps` },
    { id: "video-duration", status: "pass", message: `时长 ${(durationMs / 1000).toFixed(2)}s` },
    { id: "audio-track", status: "pass", message: "页面未声明音频，成片无音轨" },
  ],
});

const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  const [code] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
  assert.equal(code, 0);
  return child.pid ?? 0;
};

/* ───────── 1. 端口策略 ───────── */

test("Daemon 端口策略：优先首选端口，被占用回退历史备用端口，运行期间保持复用，重启重新评估", { timeout: 30_000 }, async () => {
  const root = await tempDir("ff-daemon-port-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "端口策略" });
  const preferred = await freePort();
  const dummy = await occupyPort(preferred);
  let dummyClosed = false;
  let d1: ViewerDaemonHandle | undefined;
  let d2: ViewerDaemonHandle | undefined;
  let d3: ViewerDaemonHandle | undefined;
  try {
    // 首选端口被占：回退系统分配，实际端口写入 viewer.json（作为后续历史备用端口）
    d1 = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: preferred });
    assert.equal(d1.alreadyRunning, false);
    assert.notEqual(d1.port, preferred);
    assert.ok(d1.port > 0);
    const firstPort = d1.port;
    const viewerFile = join(cfg, "viewer.json");
    const shared1 = await readViewerSharedState(viewerFile);
    assert.equal(shared1?.port, firstPort);
    const key1 = shared1?.key;
    assert.ok(key1 && key1.length >= 16);
    if (process.platform !== "win32") assert.equal((await stat(viewerFile)).mode & 0o777, 0o600);
    const runtime1 = await readRuntimeRecord(join(cfg, "viewer-runtime"));
    assert.equal(runtime1?.port, firstPort);
    assert.equal(runtime1?.protocolVersion, VIEWER_PROTOCOL_VERSION);
    await d1.stop();
    d1 = undefined;

    // 首选仍被占：优先沿用历史备用端口
    d2 = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: preferred });
    assert.equal(d2.port, firstPort);

    // 备用端口服务运行期间首选释放：现有服务继续被复用，不主动切换端口
    await dummy.close();
    dummyClosed = true;
    const client = createViewerClient({ cwd: ws, configDir: cfg });
    const opened = await client.open(projectDir);
    assert.equal(opened.port, firstPort);
    assert.equal(opened.reused, true);
    assert.match(opened.url, new RegExp(`:${firstPort}/view/`));
    const status = await viewerStatus({ configDir: cfg });
    assert.equal(status.running, true);
    assert.equal(status.port, firstPort);
    assert.equal(status.projectCount, 1);
    assert.equal(status.activeExports, 0);
    await d2.stop();
    d2 = undefined;

    // 重启：重新执行端口优先策略；首选空闲时回到首选，访问 key 保持不变
    d3 = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: preferred });
    assert.equal(d3.port, preferred);
    assert.equal((await readViewerSharedState(viewerFile))?.key, key1);
    await d3.stop();
    d3 = undefined;
  } finally {
    if (!dummyClosed) await dummy.close().catch(() => undefined);
    await d1?.stop().catch(() => undefined);
    await d2?.stop().catch(() => undefined);
    await d3?.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("Daemon 启动：非端口占用错误明确报告，不静默回退，并清理已获取的锁", { timeout: 15_000 }, async () => {
  const root = await tempDir("ff-daemon-badport-");
  const cfg = join(root, "cfg");
  const ws = join(root, "ws");
  try {
    await assert.rejects(
      () => startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: 70_000 }),
      (error: unknown) => error instanceof Error && /port|范围|range|ERR_SOCKET_BAD_PORT/i.test(error.message),
    );
    const lock = await readLockFile(lockFileOf(join(cfg, "viewer-runtime")));
    assert.equal(lock.raw, null, "启动失败后不应遗留阻塞锁");
    assert.equal(await readRuntimeRecord(join(cfg, "viewer-runtime")), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 2. 共享作品库与同名项目 ───────── */

test("共享作品库：默认目录自动发现、外部同名项目独立预览、路径去重与失效隐藏", { timeout: 30_000 }, async () => {
  const root = await tempDir("ff-daemon-projects-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const defaultMoon = await makeProject(join(ws, "moon-mass"), {
    title: "月球质量",
    body: "<!doctype html><h1>default-moon</h1>",
  });
  await makeProject(join(ws, "auto-discovered"), { title: "自动发现" });
  const externalMoon = await makeProject(
    join(root, "WorkBuddy", "2026-12-23-17-24-17", "moon-mass"),
    { title: "月球质量", body: "<!doctype html><h1>external-moon</h1>" },
  );
  const plainDir = join(root, "plain");
  await mkdir(plainDir, { recursive: true });
  await writeFile(join(plainDir, "readme.txt"), "not a project");
  const runExport = async (options: ExportOptions): Promise<ExportResult> => {
    const output = options.output ?? "out.mp4";
    await writeFile(join(options.projectDir, output), Buffer.from(`mp4:${options.projectDir}`));
    return {
      mp4: output,
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 5000,
      totalFrames: 150,
      bytes: 10,
      durationSource: "data-duration",
      warnings: [],
      elapsedMs: 5,
      fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
      technicalCheck: passTechnicalCheck(),
    };
  };

  let daemon: ViewerDaemonHandle | undefined = await startViewerDaemon({
    configDir: cfg,
    workspaceDir: ws,
    port: 0,
    runExport,
  });
  try {
    const client = createViewerClient({ cwd: ws, configDir: cfg });
    const first = await client.open(defaultMoon);
    assert.equal(first.projectId, "moon-mass");
    assert.equal(first.viewerProjectId, "moon-mass");
    assert.match(first.url, /\/view\/[^/]+\/moon-mass\/$/);

    const external = await client.open(externalMoon);
    assert.equal(external.projectId, "moon-mass");
    assert.match(external.viewerProjectId ?? "", /^moon-mass-[0-9a-f]{8}$/);
    assert.notEqual(external.viewerProjectId, first.viewerProjectId);
    assert.match(external.url, new RegExp(`/${external.viewerProjectId}/$`));
    assert.notEqual(external.url, first.url);

    // 符号链接指向同一真实目录：去重并返回相同 ID 与链接
    const linkPath = join(root, "moon-link");
    let linkCreated = false;
    try {
      await symlink(externalMoon, linkPath, "dir");
      linkCreated = true;
    } catch {
      linkCreated = false;
    }
    if (linkCreated) {
      const viaLink = await client.open(linkPath);
      assert.equal(viaLink.viewerProjectId, external.viewerProjectId);
      assert.equal(viaLink.url, external.url);
    }

    // 任意普通目录不能登记为作品
    await assert.rejects(() => client.open(plainDir), /不是 flying-free 项目/);

    // 两个同名项目各自可预览、状态与内容互不覆盖
    assert.match(await (await fetch(`${first.url}file/page.html`)).text(), /default-moon/);
    assert.match(await (await fetch(`${external.url}file/page.html`)).text(), /external-moon/);
    const state1 = (await (await fetch(`${first.url}state`)).json()) as { projectId: string; title: string; width: number };
    const state2 = (await (await fetch(`${external.url}state`)).json()) as { projectId: string; title: string; width: number };
    assert.equal(state1.title, "月球质量");
    assert.equal(state2.title, "月球质量");
    assert.equal(state1.projectId, "moon-mass");
    assert.equal(state2.projectId, external.viewerProjectId);
    assert.equal(state1.width, 1920);
    assert.equal(state2.width, 1920);

    // 侧栏索引：默认目录自动发现 + 同名项目都出现并带来源目录提示
    const viewerState = await readViewerSharedState(join(cfg, "viewer.json"));
    const key = viewerState?.key ?? "";
    const indexUrl = `http://127.0.0.1:${daemon.port}/view/${key}/projects.json`;
    type CardsPayload = {
      projects: { projectId: string; title: string; sourceDir?: string }[];
    };
    let payload = (await (await fetch(indexUrl)).json()) as CardsPayload;
    assert.deepEqual(
      payload.projects.map((card) => card.projectId).sort(),
      ["auto-discovered", "moon-mass", external.viewerProjectId].sort(),
    );
    const sameName = payload.projects.filter((card) => card.title === "月球质量");
    assert.equal(sameName.length, 2);
    for (const card of sameName) assert.ok(card.sourceDir && card.sourceDir.length > 0);
    assert.notEqual(sameName[0]?.sourceDir, sameName[1]?.sourceDir);
    const auto = payload.projects.find((card) => card.projectId === "auto-discovered");
    assert.equal(auto?.title, "自动发现");

    // 外部项目持久化：真实路径与稳定 ID，权限 0600
    const projectsFile = join(cfg, "viewer-runtime", "projects.json");
    const persisted = JSON.parse(await readFile(projectsFile, "utf8")) as {
      projects: { viewerProjectId: string; dir: string; source: string; name: string }[];
    };
    const record = persisted.projects.find((item) => item.viewerProjectId === external.viewerProjectId);
    assert.ok(record);
    assert.equal(record.dir, await realpath(externalMoon));
    assert.equal(record.source, "external");
    assert.equal(record.name, "moon-mass");
    if (process.platform !== "win32") assert.equal((await stat(projectsFile)).mode & 0o777, 0o600);

    // 同名项目各自可下载离线 HTML、独立导出同一规格，内容与成片写回各自项目目录
    for (const [url, marker] of [
      [first.url, "default-moon"],
      [external.url, "external-moon"],
    ] as const) {
      const download = await fetch(`${url}download/html`);
      assert.equal(download.status, 200);
      assert.match(await download.text(), new RegExp(marker));
    }
    for (const [url, dir] of [
      [first.url, defaultMoon],
      [external.url, externalMoon],
    ] as const) {
      const accepted = await fetch(`${url}export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
      });
      assert.equal(accepted.status, 202);
      let exported: { specKey: string; mp4: string } | undefined;
      const done = await waitFor(async () => {
        const snapshot = (await (await fetch(`${url}state`)).json()) as {
          busy: unknown;
          exports: { specKey: string; mp4: string }[];
        };
        if (snapshot.busy === null && snapshot.exports.length > 0) {
          exported = snapshot.exports[0];
          return true;
        }
        return false;
      });
      assert.equal(done, true, `${url} 应完成独立导出`);
      assert.equal(exported?.specKey, "16x9-1080p");
      const realDir = await realpath(dir);
      assert.equal(
        await readFile(join(realDir, exported?.mp4 ?? "")).then((buffer) => buffer.toString()),
        `mp4:${realDir}`,
      );
    }

    // 目录暂时不可访问：侧栏隐藏、记录保留；恢复后重新可见
    const moved = join(root, "moon-moved");
    await rename(externalMoon, moved);
    payload = (await (await fetch(indexUrl)).json()) as CardsPayload;
    assert.equal(payload.projects.some((card) => card.projectId === external.viewerProjectId), false);
    const kept = JSON.parse(await readFile(projectsFile, "utf8")) as {
      projects: { viewerProjectId: string }[];
    };
    assert.ok(kept.projects.some((item) => item.viewerProjectId === external.viewerProjectId));
    await rename(moved, externalMoon);
    payload = (await (await fetch(indexUrl)).json()) as CardsPayload;
    assert.ok(payload.projects.some((card) => card.projectId === external.viewerProjectId));

    // 重启后已登记 ID 保持不变
    await daemon.stop();
    daemon = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: 0 });
    const keyAfter = (await readViewerSharedState(join(cfg, "viewer.json")))?.key ?? "";
    const restartedPayload = (await (
      await fetch(`http://127.0.0.1:${daemon.port}/view/${keyAfter}/projects.json`)
    ).json()) as CardsPayload;
    assert.ok(restartedPayload.projects.some((card) => card.projectId === external.viewerProjectId));
    const reopened = await client.open(externalMoon);
    assert.equal(reopened.viewerProjectId, external.viewerProjectId);
  } finally {
    await daemon.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 3. 跨进程并发首次启动 ───────── */

const runClientWorker = async (
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> => {
  const clientUrl = pathToFileURL(join(REPO_ROOT, "src", "viewer", "client.ts")).href;
  const script = `
import { createViewerClient } from ${JSON.stringify(clientUrl)};
const client = createViewerClient({ cwd: process.env.FF_WS, configDir: process.env.FF_CFG, port: 0 });
try {
  const result = await client.open(process.env.FF_PROJ);
  await client.close();
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stderr.write(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
}
`;
  return await new Promise((resolveRun, rejectRun) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectRun);
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
};

test("跨进程并发首次启动：只产生一个 Daemon，共享端口 / PID，Agent 退出后仍可访问", { timeout: 40_000 }, async () => {
  const root = await tempDir("ff-daemon-concurrent-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const alpha = await makeProject(join(ws, "alpha"), { title: "Alpha" });
  const beta = await makeProject(join(ws, "beta"), { title: "Beta" });
  try {
    const env = { FF_WS: ws, FF_CFG: cfg };
    const results = await Promise.all([
      runClientWorker({ ...env, FF_PROJ: alpha }),
      runClientWorker({ ...env, FF_PROJ: beta }),
      runClientWorker({ ...env, FF_PROJ: alpha }),
    ]);
    for (const result of results) {
      assert.equal(result.code, 0, result.stderr);
    }
    type Opened = { projectId: string; viewerProjectId: string; url: string; port: number; reused: boolean };
    const opened = results.map((result) => JSON.parse(result.stdout) as Opened);
    const ports = new Set(opened.map((item) => item.port));
    assert.equal(ports.size, 1, "并发首次启动只能有一个监听端口");
    const port = opened[0]?.port ?? 0;
    assert.ok(port > 0);
    assert.equal(opened[0]?.url, opened[2]?.url, "同一项目并发打开应返回同一链接");
    assert.notEqual(opened[0]?.viewerProjectId, opened[1]?.viewerProjectId);
    const runtime = await readRuntimeRecord(join(cfg, "viewer-runtime"));
    assert.ok(runtime);
    assert.equal(runtime.port, port);
    const status = await viewerStatus({ configDir: cfg });
    assert.equal(status.running, true);
    assert.equal(status.pid, runtime.pid);
    assert.equal(status.port, port);
    assert.equal(status.projectCount, 2);
    assert.equal(status.activeExports, 0);
    const lock = await readLockFile(lockFileOf(join(cfg, "viewer-runtime")));
    assert.equal(lock.record?.pid, runtime.pid);
    assert.equal(lock.record?.instanceId, runtime.instanceId);
    const projects = JSON.parse(await readFile(join(cfg, "viewer-runtime", "projects.json"), "utf8")) as {
      projects: { viewerProjectId: string }[];
    };
    assert.deepEqual(
      projects.projects.map((item) => item.viewerProjectId).sort(),
      [opened[0]?.viewerProjectId ?? "", opened[1]?.viewerProjectId ?? ""].sort(),
    );
    // 所有客户端进程已退出：Viewer 仍然可访问
    assert.equal((await fetch(`${opened[0]?.url}state`)).status, 200);
    assert.equal((await fetch(`${opened[1]?.url}state`)).status, 200);
  } finally {
    await viewerStop({ configDir: cfg }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
  assert.equal((await viewerStatus({ configDir: cfg })).running, false);
});

/* ───────── 4. 私有管理接口安全边界 ───────── */

test("私有管理接口：未认证 / 错误凭证 / 浏览器来源拒绝，预览 key 不能管理，非法目录拒绝登记", { timeout: 20_000 }, async () => {
  const root = await tempDir("ff-daemon-sec-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "安全边界" });
  const plainDir = join(root, "plain-dir");
  await mkdir(plainDir, { recursive: true });
  await writeFile(join(plainDir, "a.txt"), "x");
  const daemon = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: 0 });
  try {
    const client = createViewerClient({ cwd: ws, configDir: cfg });
    const opened = await client.open(projectDir);
    const runtime = await readRuntimeRecord(join(cfg, "viewer-runtime"));
    assert.ok(runtime);
    const key = (await readViewerSharedState(join(cfg, "viewer.json")))?.key ?? "";
    const post = (action: string, headers: Record<string, string>, body: unknown = {}) =>
      fetch(`http://127.0.0.1:${daemon.port}/internal/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const adminHeaders = { [VIEWER_ADMIN_HEADER]: runtime.adminToken };

    // 未认证 / 错误凭证
    assert.equal((await post("health", {})).status, 401);
    assert.equal((await post("health", { [VIEWER_ADMIN_HEADER]: "wrong-token" })).status, 401);
    assert.equal((await post("stop", {})).status, 401);
    assert.equal((await post("health", { [VIEWER_ADMIN_HEADER]: key })).status, 401, "预览访问 key 不能当管理凭证");
    // 浏览器来源（带 Origin / Sec-Fetch-Site）即使有管理凭证也拒绝
    const withOrigin = await post("health", { ...adminHeaders, origin: `http://127.0.0.1:${daemon.port}` });
    assert.equal(withOrigin.status, 403);
    assert.equal(((await withOrigin.json()) as { error: string }).error, "FORBIDDEN_ORIGIN");
    const withFetchMeta = await post("health", { ...adminHeaders, "sec-fetch-site": "same-origin" });
    assert.equal(withFetchMeta.status, 403);
    // 非 POST
    const getHealth = await fetch(`http://127.0.0.1:${daemon.port}/internal/health`, {
      method: "GET",
      headers: adminHeaders,
    });
    assert.equal(getHealth.status, 405);
    // 合法请求
    const health = await post("health", adminHeaders);
    assert.equal(health.status, 200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      instanceId: string;
      pid: number;
      port: number;
      protocolVersion: number;
      adminToken?: unknown;
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.instanceId, runtime.instanceId);
    assert.equal(healthJson.pid, runtime.pid);
    assert.equal(healthJson.port, daemon.port);
    assert.equal(healthJson.protocolVersion, VIEWER_PROTOCOL_VERSION);
    assert.equal(healthJson.adminToken, undefined, "health 不应暴露管理凭证");

    // 只持有预览链接的浏览器不能调用管理路由
    const viaPreview = await fetch(`${opened.url.replace(`:${daemon.port}`, `:${daemon.port}`)}internal/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.notEqual(viaPreview.status, 200);

    // 非法目录通过合法管理凭证也不能登记为作品
    const invalid = await post("register", adminHeaders, { projectDir: plainDir });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { error: string }).error, "INVALID_PROJECT");
    const projectsFile = join(cfg, "viewer-runtime", "projects.json");
    if (existsSync(projectsFile)) {
      const persisted = JSON.parse(await readFile(projectsFile, "utf8")) as {
        projects: { dir: string }[];
      };
      assert.equal(persisted.projects.some((item) => item.dir === plainDir), false);
    }
    // 服务仍健康
    assert.equal((await viewerStatus({ configDir: cfg })).running, true);
  } finally {
    await daemon.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 5. 导出互斥、停止保护与重启恢复 ───────── */

test("导出与生命周期：MCP / Viewer 导出互斥，Viewer 导出中拒绝 stop，停服保留项目与 key，重启恢复", { timeout: 40_000 }, async () => {
  const root = await tempDir("ff-daemon-export-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "导出保护" });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const calls: ExportOptions[] = [];
  const runExport = async (options: ExportOptions): Promise<ExportResult> => {
    calls.push(options);
    options.onProgress?.({ phase: "render", done: 1, total: 4, text: "渲染 1 / 4 帧" });
    await gate;
    const output = options.output ?? "out.mp4";
    await writeFile(join(options.projectDir, output), Buffer.from("viewer-mp4"));
    return {
      mp4: output,
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 8000,
      totalFrames: 240,
      bytes: 10,
      durationSource: "data-duration",
      warnings: [],
      elapsedMs: 10,
      fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
      technicalCheck: passTechnicalCheck(1920, 1080, 30, 8000),
    };
  };
  const daemon = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: 0, runExport });
  try {
    const client = createViewerClient({ cwd: ws, configDir: cfg });
    const opened = await client.open(projectDir);

    // MCP 进程持有导出锁：Viewer POST /export 互斥返回 409
    const lease = await acquireExportLease(projectDir, { kind: "export", progress: 1, text: "MCP 正在导出" });
    await assert.rejects(() => acquireExportLease(projectDir, { kind: "export", progress: 1 }), (e: unknown) => e instanceof ExportBusyError);
    const conflict = await fetch(`${opened.url}export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { error: string }).error, "EXPORT_BUSY");
    await lease.finish(null);

    // Viewer 发起导出：异步 202，进度对状态 / 侧栏可见
    const accepted = await fetch(`${opened.url}export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
    });
    assert.equal(accepted.status, 202);
    assert.equal(calls.length, 1);
    const runningState = (await (await fetch(`${opened.url}state`)).json()) as {
      busy: { specKey?: string; ratio?: string; resolution?: string; progress: number } | null;
    };
    assert.equal(runningState.busy?.specKey, "16x9-1080p");
    assert.equal(runningState.busy?.ratio, "16:9");
    assert.ok((runningState.busy?.progress ?? 0) > 0);
    const runningStatus = await viewerStatus({ configDir: cfg });
    assert.equal(runningStatus.activeExports, 1);
    // 反向互斥：Viewer 导出进行中，MCP 进程也拿不到项目导出锁
    await assert.rejects(
      () => acquireExportLease(projectDir, { kind: "export", progress: 1 }),
      (error: unknown) => error instanceof ExportBusyError,
    );

    // 有导出进行中：stop 拒绝并说明原因
    await assert.rejects(() => viewerStop({ configDir: cfg }), /导出任务在进行中.*不能停止/);
    assert.equal((await viewerStatus({ configDir: cfg })).running, true);

    // 完成导出
    release();
    type DoneState = {
      busy: unknown;
      exports: { specKey: string; mp4: string }[];
    };
    let done: DoneState | undefined;
    await waitFor(async () => {
      const state = (await (await fetch(`${opened.url}state`)).json()) as DoneState;
      if (state.busy === null && state.exports.length > 0) {
        done = state;
        return true;
      }
      return false;
    });
    assert.ok(done);
    assert.equal(done.exports[0]?.specKey, "16x9-1080p");
    assert.equal(await readFile(join(projectDir, done.exports[0]?.mp4 ?? "")).then((b) => b.toString()), "viewer-mp4");

    // 正常 stop：释放端口、清理当前实例锁与运行记录，保留项目注册表与访问 key
    const viewerFile = join(cfg, "viewer.json");
    const projectsFile = join(cfg, "viewer-runtime", "projects.json");
    const savedState = await readViewerSharedState(viewerFile);
    const savedProjects = await readFile(projectsFile, "utf8");
    const stopResult = await viewerStop({ configDir: cfg });
    assert.deepEqual(stopResult, { stopped: true, wasRunning: true });
    assert.equal((await viewerStatus({ configDir: cfg })).running, false);
    assert.equal(await readRuntimeRecord(join(cfg, "viewer-runtime")), undefined);
    assert.equal((await readLockFile(lockFileOf(join(cfg, "viewer-runtime")))).raw, null);
    assert.equal((await readViewerSharedState(viewerFile))?.key, savedState?.key);
    assert.equal(await readFile(projectsFile, "utf8"), savedProjects);
    // 端口已释放，可重新监听
    const reclaimed = await occupyPort(opened.port);
    await reclaimed.close();

    // 再次 open：自动重新启动，恢复已登记项目并保留访问 key
    const restartedClient = createViewerClient({ cwd: ws, configDir: cfg, port: 0 });
    const reopened = await restartedClient.open(projectDir);
    assert.equal(reopened.reused, false);
    assert.equal(reopened.viewerProjectId, "demo");
    assert.ok(opened.url.includes(encodeURIComponent(savedState?.key ?? "")));
    assert.ok(reopened.url.includes(encodeURIComponent(savedState?.key ?? "")));
    const restored = (await (await fetch(`${reopened.url}state`)).json()) as { title: string };
    assert.equal(restored.title, "导出保护");
    const restoredStatus = await viewerStatus({ configDir: cfg });
    assert.equal(restoredStatus.projectCount, 1);
    await viewerStop({ configDir: cfg });
  } finally {
    await daemon.stop().catch(() => undefined);
    await viewerStop({ configDir: cfg }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 6. 锁恢复、所有者校验、协议不兼容 ───────── */

test("失效锁恢复与按所有者清理：死 PID 锁自动恢复，不阻塞后续启动", { timeout: 40_000 }, async () => {
  const root = await tempDir("ff-daemon-lock-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "锁恢复" });
  const runtimeDir = join(cfg, "viewer-runtime");
  const oldKey = "legacy-access-key-0123456789";
  // 旧配置里 key 合法但端口非法 / 缺失：仍应保留访问 key，监听后写回实际端口
  await writePrivateJson(join(cfg, "viewer.json"), { key: oldKey });
  const dead = await deadPid();
  await writePrivateJson(lockFileOf(runtimeDir), { pid: dead, instanceId: "dead-instance", createdAt: 1 });
  await writeRuntimeRecord(runtimeDir, {
    pid: dead,
    instanceId: "dead-instance",
    protocolVersion: VIEWER_PROTOCOL_VERSION,
    appVersion: "0.0.1",
    port: 1,
    host: "127.0.0.1",
    startedAt: 1,
    adminToken: "dead-token-0123456789",
  });
  try {
    const client = createViewerClient({ cwd: ws, configDir: cfg, port: 0 });
    const opened = await client.open(projectDir);
    assert.equal(opened.viewerProjectId, "demo");
    assert.match(opened.url, new RegExp(`/view/${oldKey}/`), "旧 viewer.json 中的访问 key 应保留");
    assert.equal((await readViewerSharedState(join(cfg, "viewer.json")))?.port, opened.port);
    const runtime = await readRuntimeRecord(runtimeDir);
    assert.ok(runtime);
    assert.notEqual(runtime.instanceId, "dead-instance");
    assert.notEqual(runtime.pid, dead);
    assert.equal(isProcessAlive(runtime.pid), true);
    const lock = await readLockFile(lockFileOf(runtimeDir));
    assert.equal(lock.record?.pid, runtime.pid);
    assert.equal(lock.record?.instanceId, runtime.instanceId);
    assert.equal((await fetch(`${opened.url}state`)).status, 200);
    await viewerStop({ configDir: cfg });
  } finally {
    await viewerStop({ configDir: cfg }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }

  // 所有者校验：错误实例标识不能清理锁或运行记录
  const unitDir = join(root, "unit");
  const lockFile = lockFileOf(unitDir);
  const first = await acquireInstanceLock(lockFile, { pid: process.pid, instanceId: "inst-1", createdAt: Date.now() });
  assert.equal(first.acquired, true);
  const second = await acquireInstanceLock(lockFile, { pid: process.pid, instanceId: "inst-2", createdAt: Date.now() });
  assert.equal(second.acquired, false);
  assert.equal(second.acquired ? undefined : second.holder?.instanceId, "inst-1");
  await releaseInstanceLock(lockFile, "inst-2");
  assert.equal((await readLockFile(lockFile)).record?.instanceId, "inst-1");
  await releaseInstanceLock(lockFile, "inst-1");
  assert.equal((await readLockFile(lockFile)).raw, null);

  await writeRuntimeRecord(unitDir, {
    pid: process.pid,
    instanceId: "inst-1",
    protocolVersion: VIEWER_PROTOCOL_VERSION,
    appVersion: "0.1.1",
    port: 1234,
    host: "127.0.0.1",
    startedAt: 1,
    adminToken: "token-0123456789abcdef",
  });
  await removeRuntimeRecordIfOwned(unitDir, "inst-2");
  assert.ok(existsSync(runtimeRecordFile(unitDir)), "错误实例不能删除运行记录");
  await removeRuntimeRecordIfOwned(unitDir, "inst-1");
  assert.equal(existsSync(runtimeRecordFile(unitDir)), false);

  // 持有者 PID 存活但并非 Viewer（PID 被复用）且超出启动宽限期：凭实例身份与健康检查恢复失效锁
  const root2 = await tempDir("ff-daemon-lock-reuse-");
  const ws2 = join(root2, "ws");
  const cfg2 = join(root2, "cfg");
  const project2 = await makeProject(join(ws2, "demo"), { title: "PID 复用" });
  const runtimeDir2 = join(cfg2, "viewer-runtime");
  await writePrivateJson(lockFileOf(runtimeDir2), {
    pid: process.pid,
    instanceId: "reused-old",
    createdAt: Date.now() - 60_000,
  });
  await writeRuntimeRecord(runtimeDir2, {
    pid: process.pid,
    instanceId: "reused-old",
    protocolVersion: VIEWER_PROTOCOL_VERSION,
    appVersion: "0.0.1",
    port: 1,
    host: "127.0.0.1",
    startedAt: 1,
    adminToken: "old-admin-token",
  });
  let daemon2: ViewerDaemonHandle | undefined;
  try {
    daemon2 = await startViewerDaemon({ configDir: cfg2, workspaceDir: ws2, port: 0 });
    assert.equal(daemon2.alreadyRunning, false);
    const recovered = await readRuntimeRecord(runtimeDir2);
    assert.ok(recovered);
    assert.notEqual(recovered.instanceId, "reused-old");
    const recoveredLock = await readLockFile(lockFileOf(runtimeDir2));
    assert.equal(recoveredLock.record?.instanceId, recovered.instanceId);
    assert.equal(recoveredLock.record?.pid, recovered.pid);
    const client2 = createViewerClient({ cwd: ws2, configDir: cfg2 });
    const opened2 = await client2.open(project2);
    assert.equal(opened2.viewerProjectId, "demo");
    assert.equal((await fetch(`${opened2.url}state`)).status, 200);
  } finally {
    await daemon2?.stop().catch(() => undefined);
    await rm(root2, { recursive: true, force: true });
  }
});

test("协议不兼容：提示停止旧服务后重试，不静默启动第二个新版 Daemon", { timeout: 20_000 }, async () => {
  const root = await tempDir("ff-daemon-incompat-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "协议检查" });
  const runtimeDir = join(cfg, "viewer-runtime");
  const fake = createHttpServer((req, res) => {
    if (req.method === "POST" && req.url === "/internal/health") {
      const port = (fake.address() as NetAddressInfo).port;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          instanceId: "old-instance",
          pid: process.pid,
          port,
          appVersion: "0.0.1",
          protocolVersion: 999,
          startedAt: 1,
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
  await new Promise<void>((resolveListen) => fake.listen(0, "127.0.0.1", () => resolveListen()));
  const fakePort = (fake.address() as NetAddressInfo).port;
  try {
    await writeRuntimeRecord(runtimeDir, {
      pid: process.pid,
      instanceId: "old-instance",
      protocolVersion: 999,
      appVersion: "0.0.1",
      port: fakePort,
      host: "127.0.0.1",
      startedAt: 1,
      adminToken: "old-admin-token-0123456789",
    });
    const client = createViewerClient({ cwd: ws, configDir: cfg, port: 0 });
    await assert.rejects(() => client.open(projectDir), /不兼容.*viewer stop/s);
    // 没有另起第二个 Daemon：没有锁、runtime 仍是旧的
    assert.equal((await readLockFile(lockFileOf(runtimeDir))).raw, null);
    assert.equal((await readRuntimeRecord(runtimeDir))?.instanceId, "old-instance");
    const status = await viewerStatus({ configDir: cfg });
    assert.equal(status.running, true);
    assert.equal(status.compatible, false);
    assert.match(status.warning ?? "", /协议不兼容/);
    assert.equal(status.protocolVersion, 999);
  } finally {
    await new Promise<void>((resolveClose) => fake.close(() => resolveClose()));
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 7. MCP 接口兼容与同名项目 previewUrl ───────── */

test("MCP 接口兼容：同目录名项目返回独立 viewerProjectId / url / previewUrl，后续工具按真实路径解析", { timeout: 20_000 }, async () => {
  const root = await tempDir("ff-daemon-mcp-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const dirA = await makeProject(join(root, "WorkBuddy", "2026-12-23-17-24-17", "moon-mass"), {
    title: "月球质量",
    body: "<!doctype html><h1>A</h1>",
  });
  const dirB = await makeProject(join(root, "Codex", "project-a", "moon-mass"), {
    title: "月球质量",
    body: "<!doctype html><h1>B</h1>",
  });
  const daemon = await startViewerDaemon({ configDir: cfg, workspaceDir: ws, port: 0 });
  try {
    const viewer = createViewerClient({ cwd: ws, configDir: cfg });
    const server = createMcpServer({ packageRoot: packageRootOf(), cwd: ws, viewer });
    const rpc = async (method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> => {
      const response = await server.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params === undefined ? {} : { params }),
      });
      assert.ok(response !== null && !Array.isArray(response));
      return response as JsonRpcResponse;
    };
    const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
      const response = await rpc("tools/call", { name, arguments: args });
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      return response.result as ToolResult;
    };
    const okJson = <T = Record<string, unknown>>(result: ToolResult): T => {
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      const block = result.content.find((item) => item.type === "text");
      assert.ok(block && block.type === "text");
      return JSON.parse(block.text) as T;
    };

    const first = okJson<{
      success: boolean;
      projectId: string;
      viewerProjectId: string;
      url: string;
      previewUrl: string;
      port: number;
      reused: boolean;
    }>(await callTool("open_viewer", { project: dirA }));
    assert.equal(first.success, true);
    assert.equal(first.projectId, "moon-mass");
    assert.match(first.viewerProjectId, /^moon-mass-[0-9a-f]{8}$/);
    assert.equal(first.previewUrl, first.url);
    assert.equal(first.port, daemon.port);
    assert.equal(first.reused, true, "已运行的 Daemon 应被复用");

    const second = okJson<{
      projectId: string;
      viewerProjectId: string;
      url: string;
      previewUrl: string;
      port: number;
    }>(await callTool("open_viewer", { project: dirB }));
    assert.equal(second.projectId, "moon-mass");
    assert.match(second.viewerProjectId, /^moon-mass-[0-9a-f]{8}$/);
    assert.notEqual(second.viewerProjectId, first.viewerProjectId);
    assert.notEqual(second.url, first.url);
    assert.equal(second.port, first.port);
    assert.equal(second.previewUrl, second.url);

    // 后续工具结果带的 previewUrl 按项目真实路径对应，不再只按目录名查找
    const updatedA = okJson<{ previewUrl?: string }>(
      await callTool("update_page", { project: dirA, content: "<!doctype html><h1>A2</h1>" }),
    );
    assert.equal(updatedA.previewUrl, first.url);
    const updatedB = okJson<{ previewUrl?: string }>(
      await callTool("update_page", { project: dirB, content: "<!doctype html><h1>B2</h1>" }),
    );
    assert.equal(updatedB.previewUrl, second.url);
    const gotA = okJson<{ previewUrl?: string }>(await callTool("get_project", { project: dirA }));
    assert.equal(gotA.previewUrl, first.url);
    const gotB = okJson<{ previewUrl?: string }>(await callTool("get_project", { project: dirB }));
    assert.equal(gotB.previewUrl, second.url);
    // 各自预览内容独立
    assert.match(await (await fetch(`${first.url}file/page.html`)).text(), /A2/);
    assert.match(await (await fetch(`${second.url}file/page.html`)).text(), /B2/);
  } finally {
    await daemon.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 8. 两个真实 MCP 子进程端到端 ───────── */

interface McpProcess {
  child: ChildProcess;
  result: { success: boolean; projectId: string; viewerProjectId: string; url: string; port: number; reused: boolean };
  stderr: () => string;
}

const openViaMcpProcess = async (options: {
  workspace: string;
  configDir: string;
  project: string;
}): Promise<McpProcess> => {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", join(REPO_ROOT, "src", "mcp", "index.ts")],
    {
      env: {
        ...process.env,
        FLYING_FREE_HOME: options.workspace,
        FLYING_FREE_CONFIG_DIR: options.configDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  let buffer = "";
  const waiters = new Map<number, (message: Record<string, unknown>) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const id = message.id;
      if (typeof id === "number" && waiters.has(id)) {
        const waiter = waiters.get(id);
        waiters.delete(id);
        waiter?.(message);
      }
    }
  });
  const waitForId = (id: number, timeoutMs: number): Promise<Record<string, unknown>> =>
    new Promise((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        rejectWait(new Error(`等待 MCP 响应超时（id=${id}）：${stderr}`));
      }, timeoutMs);
      waiters.set(id, (message) => {
        clearTimeout(timer);
        resolveWait(message);
      });
    });
  const write = (message: unknown): void => {
    child.stdin?.write(`${JSON.stringify(message)}\n`);
  };

  write({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } },
  });
  await waitForId(1, 15_000);
  write({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  write({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "open_viewer", arguments: { project: options.project } },
  });
  const response = await waitForId(2, 25_000);
  const result = response.result as ToolResult | undefined;
  assert.ok(result, `MCP 响应缺少 result：${JSON.stringify(response)} ${stderr}`);
  const block = result.content.find((item) => item.type === "text");
  assert.ok(block && block.type === "text", `open_viewer 返回缺少文本：${stderr}`);
  assert.notEqual(result.isError, true, block.text);
  const parsed = JSON.parse(block.text) as McpProcess["result"];
  return { child, result: parsed, stderr: () => stderr };
};

test("两个真实 MCP 子进程（Codex / WorkBuddy）：共享同一 Daemon 与作品库，进程退出后 Viewer 仍可访问", { timeout: 60_000 }, async () => {
  const root = await tempDir("ff-daemon-e2e-");
  const cfg = join(root, "cfg");
  const wsA = join(root, "codex-home");
  const wsB = join(root, "workbuddy-home");
  await makeProject(join(wsA, "alpha"), { title: "Alpha 作品", body: "<!doctype html><h1>Alpha</h1>" });
  await makeProject(join(wsB, "beta"), { title: "Beta 作品", body: "<!doctype html><h1>Beta</h1>" });
  let codex: McpProcess | undefined;
  let workbuddy: McpProcess | undefined;
  try {
    [codex, workbuddy] = await Promise.all([
      openViaMcpProcess({ workspace: wsA, configDir: cfg, project: "alpha" }),
      openViaMcpProcess({ workspace: wsB, configDir: cfg, project: "beta" }),
    ]);
    const a = codex.result;
    const b = workbuddy.result;
    assert.equal(a.success, true, codex.stderr());
    assert.equal(b.success, true, workbuddy.stderr());
    assert.equal(a.port, b.port, "不同 Agent 必须连接到同一个 Daemon 端口");
    const runtime = await readRuntimeRecord(join(cfg, "viewer-runtime"));
    assert.ok(runtime);
    assert.equal(runtime.port, a.port);
    assert.ok(a.url.includes(`:${a.port}/view/`));
    assert.ok(b.url.includes(`:${b.port}/view/`));
    assert.notEqual(a.url, b.url);
    assert.equal(a.projectId, "alpha");
    assert.equal(b.projectId, "beta");
    const status = await viewerStatus({ configDir: cfg });
    assert.equal(status.running, true);
    assert.equal(status.pid, runtime.pid);
    assert.equal(status.projectCount, 2);
    const observed: Record<string, unknown>[] = [];
    for (const url of [a.url, b.url]) {
      const response = await fetch(`${url}state`);
      assert.equal(response.status, 200);
      observed.push((await response.json()) as Record<string, unknown>);
    }
    assert.deepEqual(observed.map((item) => item.title).sort(), ["Alpha 作品", "Beta 作品"].sort());
    const payload = (await (
      await fetch(`http://127.0.0.1:${a.port}/view/${new URL(a.url).pathname.split("/")[2]}/projects.json`)
    ).json()) as { projects: { projectId: string; title: string }[] };
    assert.equal(payload.projects.length, 2);

    // 所有 Agent 退出（关闭 MCP 子进程）：Viewer 仍然可访问
    for (const proc of [codex, workbuddy]) {
      proc.child.stdin?.end();
      proc.child.kill();
    }
    await Promise.all([once(codex.child, "exit"), once(workbuddy.child, "exit")]);
    assert.equal((await fetch(`${a.url}state`)).status, 200);
    assert.equal((await fetch(`${b.url}state`)).status, 200);
    const afterExit = await viewerStatus({ configDir: cfg });
    assert.equal(afterExit.running, true);
    assert.equal(afterExit.pid, runtime.pid);
  } finally {
    for (const proc of [codex, workbuddy]) {
      if (proc && proc.child.exitCode === null) proc.child.kill();
    }
    await viewerStop({ configDir: cfg }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/* ───────── 9. 发布包与源码混合模式（存在 dist 时） ───────── */

test("混合模式：编译产物 Daemon 与源码 Client 协议兼容时复用同一服务", { timeout: 30_000 }, async (t) => {
  const distDaemon = join(REPO_ROOT, "dist", "viewer", "daemon.js");
  if (!existsSync(distDaemon)) {
    t.skip("dist 尚未构建（npm run build:server 后覆盖）");
    return;
  }
  const root = await tempDir("ff-daemon-mixed-");
  const ws = join(root, "ws");
  const cfg = join(root, "cfg");
  const projectDir = await makeProject(join(ws, "demo"), { title: "混合模式" });
  let compiledChild: ChildProcess | undefined;
  try {
    compiledChild = spawn(
      process.execPath,
      [distDaemon, "--workspace", ws, "--config-dir", cfg, "--port", "0"],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    compiledChild.unref();
    const runtimeDir = join(cfg, "viewer-runtime");
    const ready = await waitFor(async () => (await probeViewerRuntime(runtimeDir)).kind === "healthy", 8000);
    assert.equal(ready, true, "编译产物 Daemon 应正常启动");
    const runtime = await readRuntimeRecord(runtimeDir);
    assert.ok(runtime);
    assert.notEqual(runtime.pid, process.pid);
    const client = createViewerClient({ cwd: ws, configDir: cfg, port: await freePort() });
    const opened = await client.open(projectDir);
    assert.equal(opened.reused, true, "源码 Client 应直接复用编译产物 Daemon");
    assert.equal(opened.port, runtime.port);
    assert.equal((await viewerStatus({ configDir: cfg })).pid, runtime.pid);
    assert.equal((await fetch(`${opened.url}state`)).status, 200);
    await viewerStop({ configDir: cfg });
  } finally {
    await viewerStop({ configDir: cfg }).catch(() => undefined);
    if (compiledChild && compiledChild.exitCode === null) compiledChild.kill();
    await rm(root, { recursive: true, force: true });
  }
});
