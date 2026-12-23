/**
 * 作品展示服务（Viewer）：绑定 127.0.0.1，供浏览器查看作品并自助交付。
 *
 * 路由（key 为进程内随机值，不出现在日志 / stdout）：
 * - GET /view/<key>/                        作品空间前端（React 打包产物 viewer.html）
 * - GET /view/<key>/<projectId>/            同上（前端按地址解析当前项目）
 * - GET /view/<key>/assets/<file>           前端静态资源（key 门控；与 viewer.html 的相对路径对应）
 * - GET /view/<key>/projects.json           索引数据（项目卡片 + 版本 / 作品目录；页面轮询）
 * - GET /view/<key>/<projectId>/state       作品状态快照（页面轮询）
 * - GET /view/<key>/<projectId>/file/<path> 产出物文件（iframe 页面 / 草稿 / 成片，支持 Range）
 * - GET /view/<key>/<projectId>/download/html|zip|source 只读交付下载（离线 HTML / 作品 ZIP / 源码 ZIP）
 * - POST /view/<key>/<projectId>/export     按比例 × 分辨率导出一份 MP4（异步任务，进度走 state.busy）
 *
 * 边界：作品文件与状态通道只允许 GET / HEAD；只有 export 接受 POST（同源 + key 门控，需要 page.html）；
 * 只开放项目内非隐藏产出物（.project.json / .ff 一律拒绝）；不接受创作指令，不改页面内容。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInside } from "../shared/path-guard.ts";
import { atomicWriteJson } from "../shared/fs.ts";
import { PAGE_FILE, defaultSpecVideoFile } from "../artifacts.ts";
import { DEFAULT_VIEWER_PORT, defaultViewerFile } from "../locations.ts";
import { ensureVideoCover } from "../render/cover.ts";
import { ExportError, exportVideo, type ExportOptions, type ExportResult } from "../render/export.ts";
import { isRatio, isResolution, specOf } from "../render/specs.ts";
import { recordExport } from "../mcp/state.ts";
import { isProjectId } from "../project/project.ts";
import { contentTypeOf } from "../project/project.ts";
import {
  ExportBusyError,
  acquireExportLease,
  readExportRuntimeStatus,
  type ExportLease,
} from "../project/export-coordinator.ts";
import { injectPlayerRuntime } from "./player-runtime.ts";
import { buildViewerCard, buildViewerState, discoverProjects, type ViewerBusy, type ViewerExportError } from "./state.ts";
import { buildProjectZip, buildSourceZip, buildStandaloneHtml } from "../delivery/deliver.ts";

export interface ViewerOptions {
  /** 工作目录：用于扫描项目索引，也允许直接访问其下的项目目录 */
  cwd: string;
  /** 监听端口，默认 31415（`0` = 系统分配空闲端口） */
  port?: number;
  host?: string;
  /** 诊断日志（默认丢弃：绝不能写 stdout，会污染 MCP stdio） */
  onLog?: (line: string) => void;
  /**
   * 共享状态文件（端口 + 访问 key，0600）；默认 `~/.flying-free/viewer.json`。
   * 同机多个 MCP 进程靠它复用同一个 Viewer 地址；`null` = 不共享（每进程随机 key）。
   */
  stateFile?: string | null;
  /** 作品空间前端构建产物目录（viewer.html + assets/）；默认仓库的 `web/dist` */
  viewerDist?: string;
  /** 测试注入：替换默认的视频导出实现（展示页 POST /export 会调用它） */
  runExport?: (options: ExportOptions) => Promise<ExportResult>;
}

export interface OpenViewerResult {
  projectId: string;
  url: string;
  port: number;
  /** 复用了已经在运行的展示服务（而不是这次新起的） */
  reused: boolean;
}

export interface ViewerService {
  open: (projectDir: string, projectId?: string) => Promise<OpenViewerResult>;
  /** 本项目已通过 open() 注册时返回展示页地址 */
  urlOf: (projectId: string) => string | undefined;
  /** 上报 / 清除项目正在进行的耗时操作（如导出进度），只影响展示页状态，不写磁盘 */
  setBusy: (projectId: string, busy: ViewerBusy | null) => void;
  close: () => Promise<void>;
}

const VIEW_PREFIX = "/view";
const RANGE_RE = /^bytes=(\d*)-(\d*)$/;
/** 构建产物定位：不依赖 cwd；`web/dist` 由 `npm run build` 产出。 */
const DEFAULT_VIEWER_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
const PACKAGE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
/** 没有构建产物时的兜底壳（CI 先跑测试后构建；真实使用前都会 npm run build）。 */
const VIEWER_FALLBACK_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Flying Free · 作品空间</title>
</head>
<body>
<div id="root"></div>
</body>
</html>`;
const ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;

/** 作品目录的展示路径：主目录前缀缩写为 `~`。 */
const workDirLabelOf = (dir: string): string => {
  const home = homedir();
  if (dir === home) return "~";
  if (dir.startsWith(`${home}${sep}`)) return `~${dir.slice(home.length)}`;
  return dir;
};

const safeDecode = (value: string): string | undefined => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

const keyMatches = (presented: string, expected: string): boolean => {
  if (presented === "" || expected === "") return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

const isHead = (req: IncomingMessage): boolean => req.method === "HEAD";

const send = (
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer,
  head = false,
): void => {
  const payload = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(status, {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...headers,
    "content-length": String(payload.byteLength),
  });
  res.end(head ? undefined : payload);
};

const sendText = (res: ServerResponse, status: number, text: string, head = false, extra: Record<string, string> = {}): void => {
  send(res, status, { "content-type": "text/plain; charset=utf-8", ...extra }, text, head);
};

const sendHtml = (res: ServerResponse, html: string, head = false): void => {
  send(res, 200, { "content-type": "text/html; charset=utf-8" }, html, head);
};

const sendJson = (res: ServerResponse, value: unknown, head = false, status = 200): void => {
  send(res, status, { "content-type": "application/json; charset=utf-8" }, `${JSON.stringify(value)}\n`, head);
};

const sendJsonRevalidated = (
  req: IncomingMessage,
  res: ServerResponse,
  value: unknown,
  head = false,
): void => {
  const body = `${JSON.stringify(value)}\n`;
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 24)}"`;
  const presented = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : "";
  const matches = presented
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === etag || part === "*");
  if (matches) {
    send(res, 304, { etag, "cache-control": "no-cache" }, "", head);
    return;
  }
  send(
    res,
    200,
    {
      "content-type": "application/json; charset=utf-8",
      etag,
      "cache-control": "no-cache",
    },
    body,
    head,
  );
};

const MAX_BODY_BYTES = 16 * 1024;

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejectBody(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
  });

/** 导出进度 → 0–100 的整体百分比（与 MCP render_video 展示口径一致）。 */
const exportPercent = (progress: { phase: string; done: number; total: number }): number => {
  if (progress.phase === "render") {
    const ratio = progress.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : 0;
    return Math.max(2, Math.min(92, Math.round(2 + ratio * 90)));
  }
  if (progress.phase === "encode") return 95;
  if (progress.phase === "probe") return 99;
  return 1;
};

/** 只允许访问项目内的非隐藏文件（拒绝 .project.json、.ff、.DS_Store 等）。 */
const isHiddenRelative = (parts: readonly string[]): boolean => parts.some((part) => part === "" || part.startsWith("."));

/* ───────── 共享 Viewer 状态（~/.flying-free/viewer.json）───────── */

interface ViewerSharedState {
  port: number;
  key: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const newViewerKey = (): string => randomBytes(18).toString("base64url");

const readViewerState = async (file: string): Promise<ViewerSharedState | undefined> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!isRecord(parsed)) return undefined;
    const { port, key } = parsed;
    if (typeof key !== "string" || key.length < 16) return undefined;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
    return { port, key };
  } catch {
    return undefined;
  }
};

const writeViewerState = async (file: string, state: ViewerSharedState, exclusive = false): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  if (exclusive) {
    await writeFile(file, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } else {
    await atomicWriteJson(file, state, { mode: 0o600 });
  }
  await chmod(file, 0o600).catch(() => undefined);
};

/** 读已有 viewer.json；没有就生成一份（`wx` 防多进程同时初始化时互相覆盖 key）。 */
const loadOrCreateViewerState = async (file: string, defaultPort: number): Promise<ViewerSharedState | undefined> => {
  const existing = await readViewerState(file);
  if (existing) return existing;
  const fresh: ViewerSharedState = { port: defaultPort, key: newViewerKey() };
  try {
    await writeViewerState(file, fresh, true);
    return fresh;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const raced = await readViewerState(file);
      if (raced) return raced;
      // 文件存在但内容坏了：直接覆盖
      try {
        await writeViewerState(file, fresh);
        return fresh;
      } catch {
        return undefined;
      }
    }
    // 配置目录不可写等：不阻断本次展示，退回进程内随机 key
    return undefined;
  }
};

const probeViewer = async (port: number, key: string, resource: string, timeoutMs = 500): Promise<boolean> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/view/${encodeURIComponent(key)}/${resource}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { connection: "close" },
    });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
};

/** 等另一个进程刚起好的共享 Viewer 开始响应（并发打开时的短暂竞态）。 */
const waitForViewerAlive = async (port: number, key: string, timeoutMs = 1500): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await probeViewer(port, key, "projects.json", 400)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
  }
};

export const createViewerService = (options: ViewerOptions): ViewerService => {
  const cwd = resolve(options.cwd);
  const host = options.host ?? "127.0.0.1";
  const viewerDist = options.viewerDist ?? DEFAULT_VIEWER_DIST;
  let versionPromise: Promise<string> | undefined;
  const appVersion = (): Promise<string> => {
    versionPromise ??= readFile(PACKAGE_FILE, "utf8")
      .then((text) => {
        const parsed: unknown = JSON.parse(text);
        const version =
          typeof parsed === "object" && parsed !== null && typeof (parsed as { version?: unknown }).version === "string"
            ? (parsed as { version: string }).version
            : "";
        return version || "0.0.0";
      })
      .catch(() => "0.0.0");
    return versionPromise;
  };
  const configuredStateFile = options.stateFile === undefined ? defaultViewerFile() : options.stateFile;
  const log = options.onLog ?? (() => undefined);
  /** projectId → 实际项目目录（open() 注册，允许项目在 cwd 之外） */
  const registry = new Map<string, string>();
  /** projectId → 正在进行的耗时操作（导出进度等），仅存内存 */
  const busyRegistry = new Map<string, ViewerBusy>();
  /** projectId → 最近一次展示页导出失败原因，仅存内存 */
  const exportErrors = new Map<string, ViewerExportError>();
  let httpServer: Server | undefined;
  let actualPort = 0;
  let starting: Promise<void> | undefined;
  let key = newViewerKey();
  let preferredPort = options.port;
  let stateFile: string | null = null;
  let identityReady = false;
  /** 当前端口上是别的进程的 Viewer（只读复用，不归本进程关闭） */
  let external = false;

  const origin = (): string => `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${actualPort}`;
  const baseUrlOf = (projectId: string): string => `${origin()}${VIEW_PREFIX}/${key}/${encodeURIComponent(projectId)}/`;

  /** 解析 URL 里的项目：先查注册表，再允许 cwd 下看起来像 flying-free 项目的子目录。 */
  const resolveProjectDir = async (projectId: string): Promise<string | undefined> => {
    if (!isProjectId(projectId)) return undefined;
    const registered = registry.get(projectId);
    if (registered !== undefined) {
      const info = await stat(registered).catch(() => undefined);
      return info?.isDirectory() ? registered : undefined;
    }
    if (projectId === "." || projectId === "..") return undefined;
    const candidate = join(cwd, projectId);
    const info = await stat(candidate).catch(() => undefined);
    if (!info?.isDirectory()) return undefined;
    if (!existsSync(join(candidate, ".project.json")) && !existsSync(join(candidate, ".ff"))) return undefined;
    return candidate;
  };

  const listProjectCards = async () => {
    const projects = new Map<string, string>();
    for (const [id, dir] of registry) projects.set(id, dir);
    for (const item of await discoverProjects(cwd)) {
      if (!projects.has(item.projectId)) projects.set(item.projectId, item.dir);
    }
    const entries = [...projects];
    const cards = [];
    for (let index = 0; index < entries.length; index += 6) {
      const batch = await Promise.all(
        entries.slice(index, index + 6).map(async ([id, dir]) => {
          const runtime = await readExportRuntimeStatus(dir);
          return buildViewerCard(dir, id, { busy: busyRegistry.get(id) ?? runtime.busy });
        }),
      );
      for (const card of batch) if (card) cards.push(card);
    }
    cards.sort((a, b) => b.updatedAt - a.updatedAt || a.projectId.localeCompare(b.projectId));
    return cards;
  };

  /** 前端壳：读取构建好的 viewer.html，并在 <head> 里注入 `<base href="/view/<key>/">` 让资源与路由都落在 key 下。 */
  const viewerHtml = async (): Promise<string> => {
    const raw = await readFile(join(viewerDist, "viewer.html"), "utf8").catch(() => undefined);
    const html = raw ?? VIEWER_FALLBACK_HTML;
    const baseTag = `<base href="${VIEW_PREFIX}/${encodeURIComponent(key)}/">`;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (match) => `${match}\n${baseTag}`) : `${baseTag}${html}`;
  };

  /** 前端静态资源：只开放 assets/<文件名>（不能带路径分隔符）。 */
  const serveAsset = async (name: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const head = isHead(req);
    if (!ASSET_NAME_RE.test(name) || name === "." || name === "..") {
      sendText(res, 404, "Not Found", head);
      return;
    }
    const body = await readFile(join(viewerDist, "assets", name)).catch(() => undefined);
    if (body === undefined) {
      sendText(res, 404, "Not Found", head);
      return;
    }
    send(
      res,
      200,
      { "content-type": contentTypeOf(name), "cache-control": "public, max-age=31536000, immutable" },
      body,
      head,
    );
  };

  const serveFile = async (
    projectDir: string,
    relativeParts: readonly string[],
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    const head = isHead(req);
    if (relativeParts.length === 0 || isHiddenRelative(relativeParts)) {
      sendText(res, 403, "不允许访问该项目文件", head);
      return;
    }
    const relativePath = relativeParts.join("/");
    let absolute: string;
    try {
      absolute = await resolveInside(projectDir, relativePath);
    } catch {
      sendText(res, 400, "路径越出项目目录", head);
      return;
    }
    const body = await readFile(absolute).catch(() => undefined);
    if (body === undefined) {
      sendText(res, 404, `文件不存在：${relativePath}`, head);
      return;
    }
    const contentType = contentTypeOf(relativePath);
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range.trim() : undefined;
    // 作品 HTML 注入播放运行时：iframe 预览可由 Viewer 驱动时间轴 / 章节，下载后的独立 HTML 也能播放与翻页
    const served =
      contentType.startsWith("text/html") && rangeHeader === undefined
        ? Buffer.from(injectPlayerRuntime(body.toString("utf8")), "utf8")
        : body;
    const headers: Record<string, string> = {
      "content-type": contentType,
      "accept-ranges": "bytes",
    };
    if (url.searchParams.get("download") === "1") {
      const name = relativePath.split("/").pop() ?? "download";
      headers["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    }
    const range = rangeHeader !== undefined ? RANGE_RE.exec(rangeHeader) : null;
    if (range) {
      const total = served.byteLength;
      const startText = range[1] ?? "";
      const endText = range[2] ?? "";
      let start: number;
      let end: number;
      if (startText === "" && endText !== "") {
        const suffix = Number(endText);
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(startText);
        end = endText === "" ? total - 1 : Math.min(total - 1, Number(endText));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= total || total === 0) {
        res.writeHead(416, { "content-range": `bytes */${total}`, "cache-control": "no-store" });
        res.end();
        return;
      }
      const chunk = served.subarray(start, end + 1);
      res.writeHead(206, {
        ...headers,
        "content-range": `bytes ${start}-${end}/${total}`,
        "content-length": String(chunk.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(head ? undefined : chunk);
      return;
    }
    send(res, 200, headers, served, head);
  };

  /** 展示页发起导出：校验 → 启动异步任务 → 立即返回 202，进度 / 结果通过 state 轮询。 */
  const handleExport = async (
    projectDir: string,
    projectId: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const requestOrigin = req.headers.origin;
    if (typeof requestOrigin === "string" && requestOrigin !== origin()) {
      sendJson(res, { error: "BAD_ORIGIN", message: "只允许从作品空间页面发起导出。" }, false, 403);
      return;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, { error: "INVALID_BODY", message: "导出参数需要是 JSON（ratio / resolution）。" }, false, 400);
      return;
    }
    const body = isRecord(payload) ? payload : {};
    const ratio = body.ratio;
    const resolution = body.resolution;
    if (!isRatio(ratio) || !isResolution(resolution)) {
      sendJson(res, { error: "INVALID_SPEC", message: "比例或分辨率不合法。" }, false, 400);
      return;
    }
    if (!existsSync(join(projectDir, PAGE_FILE))) {
      sendJson(res, { error: "NO_PAGE", message: "项目还没有 page.html，先让 Agent 生成页面再导出。" }, false, 400);
      return;
    }
    if (busyRegistry.has(projectId)) {
      sendJson(res, { error: "EXPORT_BUSY", message: "已有导出任务在进行中，请稍候。" }, false, 409);
      return;
    }
    const spec = specOf(ratio, resolution);
    const output = await defaultSpecVideoFile(projectDir, spec.key);
    let lease: ExportLease;
    try {
      lease = await acquireExportLease(projectDir, {
        kind: "export",
        progress: 1,
        text: "准备导出…",
        ratio,
        resolution,
        specKey: spec.key,
      });
    } catch (error) {
      if (error instanceof ExportBusyError) {
        sendJson(res, { error: "EXPORT_BUSY", message: error.message }, false, 409);
        return;
      }
      throw error;
    }
    exportErrors.delete(projectId);
    busyRegistry.set(projectId, {
      kind: "export",
      progress: 1,
      text: "准备导出…",
      ratio,
      resolution,
      specKey: spec.key,
    });
    const run = options.runExport ?? exportVideo;
    void (async () => {
      try {
        const result = await run({
          projectDir,
          output,
          canvas: { width: spec.width, height: spec.height },
          onProgress: (progress) => {
            const nextBusy = {
              kind: "export" as const,
              progress: exportPercent(progress),
              text: progress.text,
              ratio,
              resolution,
              specKey: spec.key,
            };
            lease.update(nextBusy);
            busyRegistry.set(projectId, {
              ...nextBusy,
            });
          },
        });
        await recordExport(projectDir, {
          mp4: result.mp4,
          durationMs: result.durationMs,
          width: result.width,
          height: result.height,
          spec: spec.key,
          ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
        }).catch(() => null);
        await ensureVideoCover(projectDir, result.mp4, { durationMs: result.durationMs }).catch(() => false);
        await lease.finish(null);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failure = {
          specKey: spec.key,
          ...(error instanceof ExportError ? { code: error.code } : {}),
          message,
          at: Date.now(),
        };
        exportErrors.set(projectId, failure);
        await lease.finish(failure).catch(() => undefined);
        log(`[viewer] 导出失败（${projectId} · ${spec.key}）：${message}`);
      } finally {
        busyRegistry.delete(projectId);
      }
    })();
    sendJson(
      res,
      { accepted: true, specKey: spec.key, ratio, resolution, width: spec.width, height: spec.height, output },
      false,
      202,
    );
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const head = isHead(req);
    const url = new URL(req.url ?? "/", `http://${host}`);
    const rawPath = url.pathname;
    const segments = rawPath.split("/").filter((part) => part !== "");
    const isExportPath = segments[0] === "view" && segments.length === 4 && segments[3] === "export";
    if (method !== "GET" && method !== "HEAD" && !(method === "POST" && isExportPath)) {
      res.setHeader("allow", "GET, HEAD");
      sendText(res, 405, "作品展示服务只支持 GET / HEAD（导出请用 POST .../export）", head);
      return;
    }
    if (segments[0] !== "view") {
      sendText(res, 404, "Not Found", head);
      return;
    }
    const presentedKey = segments[1] === undefined ? "" : safeDecode(segments[1]) ?? "";
    if (!keyMatches(presentedKey, key)) {
      // 不区分 key 错和项目不存在：不给探测者信息
      sendText(res, 404, "Not Found", head);
      return;
    }
    // 索引页：/view/<key>/ 或 /view/<key>
    if (segments.length === 2) {
      if (!rawPath.endsWith("/")) {
        res.writeHead(308, { location: `${VIEW_PREFIX}/${key}/`, "cache-control": "no-store" });
        res.end();
        return;
      }
      sendHtml(res, await viewerHtml(), head);
      return;
    }
    // 索引数据（项目卡片 + 版本 / 作品目录）
    if (segments.length === 3 && segments[2] === "projects.json") {
      sendJsonRevalidated(
        req,
        res,
        {
          projects: await listProjectCards(),
          app: { version: await appVersion(), workCwd: cwd, workDirLabel: workDirLabelOf(cwd) },
        },
        head,
      );
      return;
    }
    // 前端静态资源（`/view/<key>/assets/<file>`）
    if (segments.length === 4 && segments[2] === "assets") {
      await serveAsset(safeDecode(segments[3] ?? "") ?? "", req, res);
      return;
    }
    const projectId = safeDecode(segments[2] ?? "");
    if (projectId === undefined || !isProjectId(projectId)) {
      sendText(res, 404, "项目不存在", head);
      return;
    }
    const projectDir = await resolveProjectDir(projectId);
    if (projectDir === undefined) {
      sendText(res, 404, "项目不存在", head);
      return;
    }
    // 项目展示页
    if (segments.length === 3) {
      if (!rawPath.endsWith("/")) {
        res.writeHead(308, { location: `${VIEW_PREFIX}/${key}/${encodeURIComponent(projectId)}/`, "cache-control": "no-store" });
        res.end();
        return;
      }
      sendHtml(res, await viewerHtml(), head);
      return;
    }
    const action = safeDecode(segments[3] ?? "");
    if (action === "export" && segments.length === 4) {
      if (method !== "POST") {
        res.setHeader("allow", "POST");
        sendText(res, 405, "导出请使用 POST", head);
        return;
      }
      await handleExport(projectDir, projectId, req, res);
      return;
    }
    if (action === "state" && segments.length === 4) {
      const runtime = await readExportRuntimeStatus(projectDir);
      const snapshot = await buildViewerState(projectDir, projectId, {
        busy: busyRegistry.get(projectId) ?? runtime.busy,
        exportError: exportErrors.get(projectId) ?? runtime.error,
      });
      if (!snapshot) {
        sendJson(res, { error: "项目不存在" }, head);
        return;
      }
      sendJsonRevalidated(req, res, snapshot, head);
      return;
    }
    if (action === "download" && segments.length === 5) {
      const kind = safeDecode(segments[4] ?? "");
      try {
        if (kind === "html") {
          const standalone = await buildStandaloneHtml(projectDir);
          send(
            res,
            200,
            {
              "content-type": "text/html; charset=utf-8",
              "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(projectId)}.html`,
            },
            standalone.html,
            head,
          );
          return;
        }
        if (kind === "zip" || kind === "source") {
          const built = kind === "zip" ? await buildProjectZip(projectDir) : await buildSourceZip(projectDir);
          send(
            res,
            200,
            {
              "content-type": "application/zip",
              "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(projectId)}${kind === "source" ? "-source" : ""}.zip`,
            },
            built.buffer,
            head,
          );
          return;
        }
        sendText(res, 404, "不支持的下载类型", head);
      } catch (error) {
        sendText(res, 409, error instanceof Error ? error.message : String(error), head);
      }
      return;
    }
    if (action === "file") {
      const parts = segments.slice(4).map((part) => safeDecode(part));
      if (parts.some((part) => part === undefined) || parts.length === 0) {
        sendText(res, 400, "路径不合法", head);
        return;
      }
      await serveFile(projectDir, parts as string[], req, res, url);
      return;
    }
    sendText(res, 404, "Not Found", head);
  };

  /** 读取 / 创建共享状态（只做一次）：key 与首选端口来自 viewer.json。 */
  const prepareIdentity = async (): Promise<void> => {
    if (identityReady) return;
    identityReady = true;
    if (configuredStateFile === null) {
      preferredPort ??= DEFAULT_VIEWER_PORT;
      return;
    }
    const shared = await loadOrCreateViewerState(
      configuredStateFile,
      options.port !== undefined && options.port > 0 ? options.port : DEFAULT_VIEWER_PORT,
    );
    if (!shared) {
      preferredPort ??= DEFAULT_VIEWER_PORT;
      return;
    }
    stateFile = configuredStateFile;
    key = shared.key;
  };

  const persistActualPort = async (): Promise<void> => {
    if (!stateFile) return;
    // 成功监听后把实际端口写回：显式 0 端口 / 主端口被占退回临时端口时，其他进程也能找到它
    await writeViewerState(stateFile, { port: actualPort, key }).catch(() => undefined);
  };

  const listen = (port: number): Promise<void> =>
    new Promise<void>((resolveStart, rejectStart) => {
      const server = createServer((req, res) => {
        void handle(req, res).catch((error: unknown) => {
          log(`[viewer] 请求失败：${error instanceof Error ? error.message : String(error)}`);
          if (!res.headersSent) sendText(res, 500, "展示服务出错", false);
          else res.end();
        });
      });
      const onError = (error: NodeJS.ErrnoException): void => {
        server.off("listening", onListening);
        rejectStart(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        // 不让展示服务拖住进程退出：MCP 客户端关闭 stdin 后进程要能正常结束
        server.unref();
        const address = server.address();
        actualPort = typeof address === "object" && address !== null ? address.port : port;
        httpServer = server;
        external = false;
        log(`[viewer] listening on ${origin()}${VIEW_PREFIX}/<key>/`);
        resolveStart();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

  const ensureStarted = async (projectId: string): Promise<{ reused: boolean }> => {
    if (actualPort > 0) {
      if (!external) return { reused: true };
      // 复用了别的进程的共享 Viewer：它可能随宿主进程退出，还在就直接复用，不在了自己重新拉起
      if (await probeViewer(actualPort, key, `${encodeURIComponent(projectId)}/state`, 500)) {
        return { reused: true };
      }
      actualPort = 0;
      external = false;
      httpServer = undefined;
    }
    if (starting) {
      await starting;
      return { reused: true };
    }
    const failStart = (cause: unknown): Error =>
      new Error(`启动作品展示服务失败：${cause instanceof Error ? cause.message : String(cause)}`);
    let reused = false;
    starting = (async () => {
      await prepareIdentity();
      // 默认端口固定优先 31415（除非显式指定）；读上次的 viewer.json 只用于「复用运行中的共享 Viewer」
      const desired = preferredPort ?? DEFAULT_VIEWER_PORT;
      try {
        await listen(desired);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE") throw failStart(error);
        const stored = configuredStateFile !== null ? await readViewerState(configuredStateFile) : undefined;
        // 端口被占：若同机另一个 flying-free Viewer（viewer.json 同一个 key）在跑且能展示这个项目，就复用它
        if (configuredStateFile !== null) {
          const sharedKey = stored?.key ?? key;
          const candidates = stored !== undefined && stored.port !== desired ? [desired, stored.port] : [desired];
          for (const candidate of candidates) {
            const waitMs = candidate === desired ? 1500 : 300;
            if (!(await waitForViewerAlive(candidate, sharedKey, waitMs))) continue;
            if (await probeViewer(candidate, sharedKey, `${encodeURIComponent(projectId)}/state`, 500)) {
              key = sharedKey;
              actualPort = candidate;
              external = true;
              reused = true;
              return;
            }
          }
        }
        // 端口被别的程序占了 / 对方的 Viewer 看不到这个项目：优先沿用上次的备用端口，再退回临时端口
        log(`[viewer] 端口 ${desired} 不可复用，改用备用端口`);
        if (stored !== undefined && stored.port !== desired) {
          try {
            await listen(stored.port);
          } catch (reuseError) {
            if ((reuseError as NodeJS.ErrnoException).code !== "EADDRINUSE") throw failStart(reuseError);
            try {
              await listen(0);
            } catch (fallbackError) {
              throw failStart(fallbackError);
            }
          }
        } else {
          try {
            await listen(0);
          } catch (fallbackError) {
            throw failStart(fallbackError);
          }
        }
      }
      await persistActualPort();
    })();
    try {
      await starting;
    } finally {
      starting = undefined;
    }
    return { reused };
  };

  const open = async (projectDir: string, projectId?: string): Promise<OpenViewerResult> => {
    const dir = resolve(projectDir);
    const info = await stat(dir).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`项目目录不存在：${dir}`);
    const id = projectId ?? basename(dir);
    if (!isProjectId(id)) throw new Error(`项目目录名「${id}」不能作为展示项目 id（需字母或数字开头，只含字母数字 . _ -）。`);
    registry.set(id, dir);
    const started = await ensureStarted(id);
    return { projectId: id, url: baseUrlOf(id), port: actualPort, reused: started.reused };
  };

  const close = async (): Promise<void> => {
    const server = httpServer;
    httpServer = undefined;
    actualPort = 0;
    external = false;
    starting = undefined;
    registry.clear();
    busyRegistry.clear();
    // 不删除共享 viewer.json：key / 端口留给下一个进程，展示地址保持稳定
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  };

  return {
    open,
    urlOf: (projectId: string): string | undefined => {
      if (actualPort <= 0 || !registry.has(projectId)) return undefined;
      return baseUrlOf(projectId);
    },
    setBusy: (projectId: string, busy: ViewerBusy | null): void => {
      if (busy === null) busyRegistry.delete(projectId);
      else busyRegistry.set(projectId, busy);
    },
    close,
  };
};
