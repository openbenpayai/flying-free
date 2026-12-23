/**
 * 作品展示服务（Viewer）HTTP 服务端。
 *
 * 浏览器路由（key 为访问 key，不出现在日志 / stdout）：
 * - GET /view/<key>/                        作品空间前端（React 打包产物 viewer.html）
 * - GET /view/<key>/<projectId>/            同上（前端按地址解析当前项目）
 * - GET /view/<key>/assets/<file>           前端静态资源（key 门控；与 viewer.html 的相对路径对应）
 * - GET /view/<key>/projects.json           索引数据（项目卡片 + 版本 / 作品目录；页面轮询）
 * - GET /view/<key>/<projectId>/state       作品状态快照（页面轮询）
 * - GET /view/<key>/<projectId>/file/<path> 产出物文件（iframe 页面 / 草稿 / 成片，支持 Range）
 * - GET /view/<key>/<projectId>/download/html|zip|source 只读交付下载（离线 HTML / 作品 ZIP / 源码 ZIP）
 * - POST /view/<key>/<projectId>/export     按比例 × 分辨率导出一份 MP4（异步任务，进度走 state.busy）
 *
 * 私有管理接口（仅本机 MCP / CLI 使用，独立管理凭证，拒绝浏览器来源）：
 * - POST /internal/health                   服务身份、版本、端口与健康状态
 * - POST /internal/register                 注册或重新打开项目
 * - POST /internal/status                   服务状态、已登记项目数与正在进行的导出数
 * - POST /internal/stop                     安全停止后台服务（有 Viewer 导出进行中时拒绝）
 *
 * 边界：作品文件与状态通道只允许 GET / HEAD；只有 export 与管理接口接受 POST
 * （export 同源 + key 门控，需要 page.html）；只开放项目内非隐藏产出物
 * （.project.json / .ff 一律拒绝）；不接受创作指令，不改页面内容。
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInside } from "../shared/path-guard.ts";
import { PAGE_FILE, defaultSpecVideoFile } from "../artifacts.ts";
import { DEFAULT_VIEWER_PORT, defaultViewerFile } from "../locations.ts";
import { ensureVideoCover } from "../render/cover.ts";
import { ExportError, exportVideo, type ExportOptions, type ExportResult } from "../render/export.ts";
import { isRatio, isResolution, specOf } from "../render/specs.ts";
import { recordExport } from "../mcp/state.ts";
import { isProjectId, contentTypeOf } from "../project/project.ts";
import {
  ExportBusyError,
  acquireExportLease,
  readExportRuntimeStatus,
  type ExportLease,
} from "../project/export-coordinator.ts";
import { injectPlayerRuntime } from "./player-runtime.ts";
import { buildViewerCard, buildViewerState, type ViewerBusy, type ViewerExportError, type ViewerProjectCard } from "./state.ts";
import { buildProjectZip, buildSourceZip, buildStandaloneHtml } from "../delivery/deliver.ts";
import { createProjectStore, type ProjectEntry, type ProjectStore } from "./projects.ts";
import {
  VIEWER_ADMIN_HEADER,
  isRecord,
  loadOrCreateViewerSharedState,
  newViewerKey,
  readAppVersion,
  readViewerSharedState,
  writeViewerSharedState,
} from "./runtime.ts";

/** 私有管理接口的配置（仅 Daemon 设置；普通展示服务没有管理面） */
export interface ViewerAdminOptions {
  token: string;
  instanceId: string;
  protocolVersion: number;
  appVersion: string;
  startedAt: number;
  /** 收到合法 stop 请求且没有导出进行中时调用 */
  onStop: () => void;
}

export interface ViewerServerOptions {
  /** 默认作品根目录：用于自动发现与展示路径 */
  cwd: string;
  host?: string;
  /** 浏览器页面访问 key */
  key: string;
  projectStore: ProjectStore;
  /** 诊断日志（默认丢弃：绝不能写 stdout，会污染 MCP stdio） */
  onLog?: (line: string) => void;
  /** 作品空间前端构建产物目录（viewer.html + assets/）；默认仓库的 `web/dist` */
  viewerDist?: string;
  /** 测试注入：替换默认的视频导出实现（展示页 POST /export 会调用它） */
  runExport?: (options: ExportOptions) => Promise<ExportResult>;
  /** 独立 Daemon 需常驻（不 unref HTTP server）；进程内展示服务默认 unref，不拖住退出 */
  keepAlive?: boolean;
  admin?: ViewerAdminOptions;
}

export interface ViewerHttpService {
  /** 监听端口并返回实际端口；只调用一次 */
  listen: (port: number) => Promise<number>;
  port: () => number;
  urlFor: (viewerProjectId: string) => string;
  registerProject: (projectDir: string) => Promise<{ entry: ProjectEntry; url: string }>;
  listProjectCards: () => Promise<ViewerProjectCard[]>;
  /** 上报 / 清除项目正在进行的耗时操作（如导出进度），只影响展示页状态，不写磁盘 */
  setBusy: (viewerProjectId: string, busy: ViewerBusy | null) => void;
  activeExports: () => number;
  stats: () => Promise<{ projectCount: number; activeExports: number }>;
  close: () => Promise<void>;
}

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
   * 同机多个进程靠它复用同一个访问 key；`null` = 不共享（每进程随机 key）。
   */
  stateFile?: string | null;
  /** 作品空间前端构建产物目录（viewer.html + assets/）；默认仓库的 `web/dist` */
  viewerDist?: string;
  /** 测试注入：替换默认的视频导出实现（展示页 POST /export 会调用它） */
  runExport?: (options: ExportOptions) => Promise<ExportResult>;
}

export interface OpenViewerResult {
  projectId: string;
  /** Viewer 路由标识（默认作品目录内等于目录名；外部项目带稳定路径摘要） */
  viewerProjectId?: string;
  url: string;
  port: number;
  /** 复用了已经在运行的服务（而不是这次新起的） */
  reused: boolean;
}

/** MCP 使用的展示服务接口：默认由 Viewer Client（共享 Daemon）实现，测试可注入进程内实现 */
export interface ViewerService {
  open: (projectDir: string, projectId?: string) => Promise<OpenViewerResult>;
  /** 本项目已通过 open() 登记时返回展示页地址（按项目真实路径查找） */
  urlOf: (projectDir: string) => string | undefined;
  /** 上报 / 清除项目正在进行的耗时操作（如导出进度），只影响展示页状态，不写磁盘 */
  setBusy: (projectId: string, busy: ViewerBusy | null) => void;
  close: () => Promise<void>;
}

const VIEW_PREFIX = "/view";
const RANGE_RE = /^bytes=(\d*)-(\d*)$/;
/** 构建产物定位：不依赖 cwd；`web/dist` 由 `npm run build` 产出。 */
const DEFAULT_VIEWER_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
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
export const workDirLabelOf = (dir: string): string => {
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

export const createViewerHttpServer = (options: ViewerServerOptions): ViewerHttpService => {
  const cwd = resolve(options.cwd);
  const host = options.host ?? "127.0.0.1";
  const viewerDist = options.viewerDist ?? DEFAULT_VIEWER_DIST;
  const key = options.key;
  const log = options.onLog ?? (() => undefined);
  const store = options.projectStore;
  const admin = options.admin;
  /** viewerProjectId → 正在进行中的耗时操作（导出进度等），仅存内存 */
  const busyRegistry = new Map<string, ViewerBusy>();
  /** viewerProjectId → 最近一次展示页导出失败原因，仅存内存 */
  const exportErrors = new Map<string, ViewerExportError>();
  let httpServer: Server | undefined;
  let actualPort = 0;
  let activeExportCount = 0;
  let versionPromise: Promise<string> | undefined;

  const appVersion = (): Promise<string> => {
    if (admin) return Promise.resolve(admin.appVersion);
    versionPromise ??= readAppVersion();
    return versionPromise;
  };

  const origin = (): string => `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${actualPort}`;
  const baseUrlOf = (viewerProjectId: string): string =>
    `${origin()}${VIEW_PREFIX}/${encodeURIComponent(key)}/${encodeURIComponent(viewerProjectId)}/`;

  /** 解析 URL 里的 Viewer 项目 ID：按项目注册表（持久化 + 默认目录自动发现）查找真实目录。 */
  const resolveProjectDir = async (viewerProjectId: string): Promise<string | undefined> => {
    if (!isProjectId(viewerProjectId)) return undefined;
    const dir = await store.resolveDir(viewerProjectId);
    if (dir === undefined) return undefined;
    const info = await stat(dir).catch(() => undefined);
    return info?.isDirectory() ? dir : undefined;
  };

  const listProjectCards = async (): Promise<ViewerProjectCard[]> => {
    const entries = await store.list();
    const shown: Array<{ card: ViewerProjectCard; entry: ProjectEntry }> = [];
    for (let index = 0; index < entries.length; index += 6) {
      const batch = await Promise.all(
        entries.slice(index, index + 6).map(async (entry) => {
          const runtime = await readExportRuntimeStatus(entry.dir);
          const card = await buildViewerCard(entry.dir, entry.viewerProjectId, {
            busy: busyRegistry.get(entry.viewerProjectId) ?? runtime.busy,
            fallbackId: entry.name,
          });
          return card === null ? undefined : { card, entry };
        }),
      );
      for (const item of batch) if (item) shown.push(item);
    }
    shown.sort(
      (a, b) =>
        b.card.updatedAt - a.card.updatedAt || a.card.projectId.localeCompare(b.card.projectId),
    );
    const titleCounts = new Map<string, number>();
    for (const { card } of shown) titleCounts.set(card.title, (titleCounts.get(card.title) ?? 0) + 1);
    return shown.map(({ card, entry }) =>
      (titleCounts.get(card.title) ?? 0) > 1
        ? { ...card, sourceDir: workDirLabelOf(dirname(entry.dir)) }
        : card,
    );
  };

  const stats = async (): Promise<{ projectCount: number; activeExports: number }> => {
    const entries = await store.list();
    const present = await Promise.all(
      entries.map(async (entry) => (await stat(entry.dir).catch(() => undefined))?.isDirectory() === true),
    );
    return { projectCount: present.filter(Boolean).length, activeExports: activeExportCount };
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
    viewerProjectId: string,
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
    if (busyRegistry.has(viewerProjectId)) {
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
    exportErrors.delete(viewerProjectId);
    busyRegistry.set(viewerProjectId, {
      kind: "export",
      progress: 1,
      text: "准备导出…",
      ratio,
      resolution,
      specKey: spec.key,
    });
    activeExportCount += 1;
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
            busyRegistry.set(viewerProjectId, {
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
        exportErrors.set(viewerProjectId, failure);
        await lease.finish(failure).catch(() => undefined);
        log(`[viewer] 导出失败（${viewerProjectId} · ${spec.key}）：${message}`);
      } finally {
        busyRegistry.delete(viewerProjectId);
        activeExportCount = Math.max(0, activeExportCount - 1);
      }
    })();
    sendJson(
      res,
      { accepted: true, specKey: spec.key, ratio, resolution, width: spec.width, height: spec.height, output },
      false,
      202,
    );
  };

  /** 私有管理接口：仅本机管理凭证 + 拒绝浏览器来源。 */
  const handleAdmin = async (
    req: IncomingMessage,
    res: ServerResponse,
    action: string | undefined,
    head: boolean,
  ): Promise<void> => {
    const method = req.method ?? "GET";
    if (method !== "POST") {
      res.setHeader("allow", "POST");
      sendJson(res, { error: "METHOD_NOT_ALLOWED", message: "管理接口只支持 POST。" }, head, 405);
      return;
    }
    // 浏览器发出的请求带 Origin 或 Sec-Fetch-Site / Dest；Node fetch 只带 sec-fetch-mode: cors
    const fromBrowser =
      req.headers.origin !== undefined ||
      req.headers["sec-fetch-site"] !== undefined ||
      req.headers["sec-fetch-dest"] !== undefined;
    if (fromBrowser) {
      sendJson(res, { error: "FORBIDDEN_ORIGIN", message: "管理接口拒绝浏览器来源请求。" }, head, 403);
      return;
    }
    const presented = typeof req.headers[VIEWER_ADMIN_HEADER] === "string" ? req.headers[VIEWER_ADMIN_HEADER] : "";
    if (!admin || !keyMatches(presented, admin.token)) {
      sendJson(res, { error: "UNAUTHORIZED", message: "未认证的管理请求。" }, head, 401);
      return;
    }
    if (action === "health") {
      sendJson(
        res,
        {
          ok: true,
          instanceId: admin.instanceId,
          pid: process.pid,
          port: actualPort,
          appVersion: admin.appVersion,
          protocolVersion: admin.protocolVersion,
          startedAt: admin.startedAt,
        },
        head,
      );
      return;
    }
    if (action === "status") {
      const current = await stats();
      sendJson(
        res,
        {
          ok: true,
          running: true,
          instanceId: admin.instanceId,
          pid: process.pid,
          port: actualPort,
          appVersion: admin.appVersion,
          protocolVersion: admin.protocolVersion,
          startedAt: admin.startedAt,
          projectCount: current.projectCount,
          activeExports: current.activeExports,
        },
        head,
      );
      return;
    }
    if (action === "register") {
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, { error: "INVALID_BODY", message: "请求体需要是 JSON（projectDir）。" }, head, 400);
        return;
      }
      const projectDir = isRecord(payload) && typeof payload.projectDir === "string" ? payload.projectDir.trim() : "";
      if (projectDir === "") {
        sendJson(res, { error: "INVALID_BODY", message: "缺少 projectDir。" }, head, 400);
        return;
      }
      try {
        const { entry } = await store.register(projectDir);
        sendJson(
          res,
          {
            ok: true,
            viewerProjectId: entry.viewerProjectId,
            projectId: entry.name,
            port: actualPort,
            url: baseUrlOf(entry.viewerProjectId),
          },
          head,
        );
      } catch (error) {
        sendJson(
          res,
          { error: "INVALID_PROJECT", message: error instanceof Error ? error.message : String(error) },
          head,
          400,
        );
      }
      return;
    }
    if (action === "stop") {
      if (activeExportCount > 0) {
        sendJson(
          res,
          {
            error: "EXPORT_ACTIVE",
            message: `仍有 ${activeExportCount} 个导出任务在进行中，暂时不能停止 Viewer 服务。`,
          },
          head,
          409,
        );
        return;
      }
      sendJson(res, { ok: true, stopping: true }, head);
      setImmediate(() => admin.onStop());
      return;
    }
    sendJson(res, { error: "NOT_FOUND", message: "未知的管理操作。" }, head, 404);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const head = isHead(req);
    const url = new URL(req.url ?? "/", `http://${host}`);
    const rawPath = url.pathname;
    const segments = rawPath.split("/").filter((part) => part !== "");
    if (segments[0] === "internal") {
      const action = segments.length === 2 ? safeDecode(segments[1] ?? "") : undefined;
      if (action === undefined) {
        sendJson(res, { error: "NOT_FOUND", message: "Not Found" }, head, 404);
        return;
      }
      await handleAdmin(req, res, action, head);
      return;
    }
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
        res.writeHead(308, { location: `${VIEW_PREFIX}/${encodeURIComponent(key)}/`, "cache-control": "no-store" });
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
        res.writeHead(308, { location: `${VIEW_PREFIX}/${encodeURIComponent(key)}/${encodeURIComponent(projectId)}/`, "cache-control": "no-store" });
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
        fallbackId: basename(projectDir),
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

  const listen = (port: number): Promise<number> =>
    new Promise<number>((resolveStart, rejectStart) => {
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
        if (!options.keepAlive) server.unref();
        const address = server.address();
        actualPort = typeof address === "object" && address !== null ? address.port : port;
        httpServer = server;
        log(`[viewer] listening on ${origin()}`);
        resolveStart(actualPort);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

  const close = async (): Promise<void> => {
    const server = httpServer;
    httpServer = undefined;
    actualPort = 0;
    busyRegistry.clear();
    exportErrors.clear();
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  };

  return {
    listen,
    port: () => actualPort,
    urlFor: (viewerProjectId: string) => baseUrlOf(viewerProjectId),
    registerProject: async (projectDir: string) => {
      const { entry } = await store.register(projectDir);
      return { entry, url: baseUrlOf(entry.viewerProjectId) };
    },
    listProjectCards,
    setBusy: (viewerProjectId: string, busy: ViewerBusy | null): void => {
      if (busy === null) busyRegistry.delete(viewerProjectId);
      else busyRegistry.set(viewerProjectId, busy);
    },
    activeExports: () => activeExportCount,
    stats,
    close,
  };
};

/**
 * 进程内展示服务（单进程生命周期，不派生后台 Daemon）。
 * 保留给测试注入与工具内直接使用；MCP 默认通过 Viewer Client 连接共享 Daemon。
 */
export const createViewerService = (options: ViewerOptions): ViewerService => {
  const cwd = resolve(options.cwd);
  const host = options.host;
  const configuredStateFile = options.stateFile === undefined ? defaultViewerFile() : options.stateFile;
  const log = options.onLog ?? (() => undefined);
  const store = createProjectStore({ workspaceDir: cwd, file: null });
  const urlByDir = new Map<string, string>();
  const urlByViewerId = new Map<string, string>();
  let key = newViewerKey();
  let preferredPort = options.port;
  let stateFile: string | null = null;
  let identityReady = false;
  let server: ViewerHttpService | undefined;
  let starting: Promise<void> | undefined;

  const prepareIdentity = async (): Promise<void> => {
    if (identityReady) return;
    identityReady = true;
    if (configuredStateFile === null) {
      preferredPort ??= DEFAULT_VIEWER_PORT;
      return;
    }
    const shared = await loadOrCreateViewerSharedState(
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

  const ensureStarted = async (): Promise<{ reused: boolean }> => {
    if (server && server.port() > 0) return { reused: true };
    if (starting) {
      await starting;
      return { reused: true };
    }
    starting = (async () => {
      await prepareIdentity();
      const http = createViewerHttpServer({
        cwd,
        ...(host === undefined ? {} : { host }),
        key,
        projectStore: store,
        onLog: log,
        ...(options.viewerDist === undefined ? {} : { viewerDist: options.viewerDist }),
        ...(options.runExport === undefined ? {} : { runExport: options.runExport }),
      });
      const desired = preferredPort ?? DEFAULT_VIEWER_PORT;
      try {
        if (desired === 0) {
          await http.listen(0);
        } else {
          const stored = configuredStateFile !== null ? await readViewerSharedState(configuredStateFile) : undefined;
          const candidates = [desired];
          if (stored !== undefined && stored.port !== desired) candidates.push(stored.port);
          candidates.push(0);
          let bound = false;
          let lastError: unknown;
          for (const candidate of candidates) {
            try {
              await http.listen(candidate);
              bound = true;
              break;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
              lastError = error;
            }
          }
          if (!bound) throw lastError;
        }
      } catch (error) {
        await http.close().catch(() => undefined);
        throw new Error(`启动作品展示服务失败：${error instanceof Error ? error.message : String(error)}`);
      }
      server = http;
      if (stateFile) {
        await writeViewerSharedState(stateFile, { port: http.port(), key }).catch(() => undefined);
      }
    })();
    try {
      await starting;
    } finally {
      starting = undefined;
    }
    return { reused: false };
  };

  const open = async (projectDir: string, projectId?: string): Promise<OpenViewerResult> => {
    const dir = resolve(projectDir);
    const info = await stat(dir).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`项目目录不存在：${dir}`);
    let registered;
    try {
      registered = await store.register(dir);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    const viewerProjectId = registered.entry.viewerProjectId;
    const started = await ensureStarted();
    const active = server;
    if (!active) throw new Error("启动作品展示服务失败：服务未就绪");
    const url = active.urlFor(viewerProjectId);
    urlByDir.set(dir, url);
    urlByDir.set(registered.entry.dir, url);
    urlByViewerId.set(viewerProjectId, url);
    return {
      projectId: projectId ?? basename(dir),
      viewerProjectId,
      url,
      port: active.port(),
      reused: started.reused,
    };
  };

  return {
    open,
    urlOf: (projectDir: string): string | undefined => {
      const dir = resolve(projectDir);
      return urlByDir.get(dir) ?? urlByDir.get(projectDir) ?? urlByViewerId.get(projectDir);
    },
    setBusy: (projectId: string, busy: ViewerBusy | null): void => {
      server?.setBusy(projectId, busy);
    },
    close: async (): Promise<void> => {
      const active = server;
      server = undefined;
      urlByDir.clear();
      urlByViewerId.clear();
      if (active) await active.close();
    },
  };
};
