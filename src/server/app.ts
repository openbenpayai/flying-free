/**
 * REST + SSE 壳（agent-design-v1 §12、front-design-v0 §1.1"一条 SSE"）。
 *
 * 约定：
 * - 只监听 127.0.0.1，并且所有请求过 `guard.ts` 的 Host 白名单 + 非 GET 的 Origin 校验
 *   （只绑 loopback 挡不住浏览器里的任意网页：盲 CSRF 与 DNS rebinding，见 guard.ts 的注释）。
 *   要绑非 loopback，必须同时给 `security.allowedHosts`，否则请求会被全部拒绝。
 * - 事件流 `GET /api/sessions/:id/events`：`data: {id, sessionId, ts, event}`，
 *   `id:` 行给 Last-Event-ID；断线重连从缓冲续传，缓冲有缺口就发 `reset`（前端从 JSONL 重建）。
 * - `tool_update` 服务端合并 150ms、背压丢中间态；heartbeat 30s。
 * - 构建过的前端（`web/dist`）由这里托管，单端口即可访问；开发时走 Vite dev + 代理。
 *
 * 创作台的数据面分三组：
 * - `/api/bootstrap`  一次性给全量：设置 + 项目列表 + 当前项目快照 + 可用模型 + 密钥掩码 + 导出依赖自检；
 * - `/api/projects/*` 项目快照、文件内容、选稿、重命名、归档；
 * - `/api/settings/*` 工作目录、目录浏览、LLM 端点、TTS / 联网搜索密钥、默认模型。
 * 密钥只写不读：接口回给前端的永远是 `set` + 末四位。
 *
 * 模型只来自用户自己配的 LLM 端点（设置 › 模型）：这里不注册任何内置厂商。
 */
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEventEnvelope } from "../agent/events.ts";
import { resolveInside } from "../agent/tools/path-guard.ts";
import {
  createModelRegistry,
  FileCredentialStore,
  registerCustomEndpoint,
  registerEndpointProvider,
  toModelInfo,
  type CustomEndpointConfig,
  type LlmEndpointConfig,
  type ModelInfo,
} from "../agent/models.ts";
import { loadSkills, type SkillIndex } from "../agent/skills/index.ts";
import { builtinToolCatalog } from "../agent/tools/index.ts";
import { createDirectory, DirError, listDirectories } from "./dirs.ts";
import { guardMiddleware, type GuardOptions } from "./guard.ts";
import {
  ensureProject,
  isProjectId,
  isSessionId,
  latestConversationSession,
  listProjects,
  newProjectId,
  projectDirOf,
  projectSessionsDir,
  sessionFileOf,
  inferReachedStage,
  projectStateOf,
  readProjectSnapshot,
  readDrafts,
  readTextFile,
  resolveProjectFile,
  selectDraft,
  writeProjectMeta,
  contentTypeOf,
  type ProjectSnapshot,
  type ProjectSummary,
} from "./project.ts";
import { ExportManager } from "./export.ts";
import { preflight } from "../render/deps.ts";
import { HttpError, SessionRegistry, type SessionRegistryOptions } from "./registry.ts";
import {
  defaultAppKeysFile,
  isEndpointId,
  maskAppKeys,
  maskSecret,
  nextEndpointId,
  readAppKeys,
  SettingsStore,
  updateAppKeys,
  type AppSettings,
} from "./settings.ts";
import type { Session } from "../agent/session.ts";
import { WorkflowBinding } from "../studio/binding.ts";
import { Workflow, WorkflowError, parseChoiceAction, type WorkflowAction } from "../studio/workflow.ts";
import type { Api, Model, Models, MutableModels } from "../agent/types.ts";

const HEARTBEAT_MS = 30_000;
const TOOL_UPDATE_COALESCE_MS = 150;

/* ───────── 附件上传（/api/studio/assets）───────── */

/** 附件落在项目目录下的 `assets/`：agent 能 list_dir / read_file，前端能直接预览与下载。 */
const ASSETS_DIR = "assets";
const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** 只收创作台用得上的类型：图片 / 音频 / 视频 / 文本类 / PDF。 */
const UPLOAD_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "svg", "avif",
  "mp3", "wav", "m4a",
  "mp4", "webm", "mov",
  "txt", "md", "markdown", "json", "csv", "yml", "yaml", "html", "htm", "css", "js", "ts",
  "pdf",
]);

/** multipart 里的一个文件（结构化收窄，不依赖运行时是否真有全局 File）。 */
interface UploadedFile {
  name: string;
  type: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

const isUploadedFile = (value: unknown): value is UploadedFile =>
  typeof value === "object" && value !== null
  && typeof (value as UploadedFile).arrayBuffer === "function"
  && typeof (value as UploadedFile).size === "number";

/**
 * 文件名清洗：丢掉目录部分与前导点，只留字母 / 数字 / 中文 / `.` `-` `_`。
 * 扩展名单独保留，主体超长时只截主体。
 */
const safeAssetName = (raw: string): string => {
  const base = (raw.split(/[\\/]/).pop() ?? "").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^\.+/, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return base.slice(0, 120);
  return `${base.slice(0, dot).slice(0, 100)}${base.slice(dot)}`;
};

/** 同名不覆盖：依次试 `name`、`name-1`、`name-2`…；返回项目内绝对路径（经路径守卫）。 */
const uniqueAssetPath = async (projectDir: string, name: string): Promise<{ name: string; absolute: string }> => {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let index = 0; index < 500; index += 1) {
    const candidate = index === 0 ? name : `${stem}-${index}${ext}`;
    const absolute = await resolveInside(projectDir, `${ASSETS_DIR}/${candidate}`);
    if (!existsSync(absolute)) return { name: candidate, absolute };
  }
  throw new HttpError(409, `同名文件太多，换个名字再试：${name}`);
};

/** 前端构建产物目录（相对本文件定位，不依赖 cwd）。 */
const WEB_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

export interface ServerConfig {
  /** 会话文件的根目录，默认 `~/.flying-free/projects` */
  projectsRoot?: string;
  /** 设置文件；默认 `~/.flying-free/settings.json` */
  settingsFile?: string;
  /** TTS / 联网搜索密钥文件；默认 `~/.flying-free/app-keys.json` */
  appKeysFile?: string;
  /** 测试用：换掉导出实现（默认 `render/export.ts` 的 `exportVideo`） */
  exportVideo?: typeof import("../render/export.ts").exportVideo;
  registry?: SessionRegistryOptions;
  keysFile?: string;
  skillsDir?: string;
  /** 启动时直接注入一个端点（环境变量 / 测试）；设置里同名端点会被它覆盖 */
  customEndpoint?: CustomEndpointConfig;
  /** 测试用：注入现成的 Models */
  models?: MutableModels;
  /** 测试用：注入凭据存储（默认读写 keys.json） */
  credentials?: FileCredentialStore;
  /** 请求守卫（Host 白名单 / Origin 校验）；默认只放 loopback，见 `guard.ts` */
  security?: GuardOptions;
}

export interface CreateAppOptions extends Omit<ServerConfig, "registry"> {
  registry: SessionRegistry;
  models: MutableModels;
  skills: SkillIndex;
  resolveModel: (provider?: string, modelId?: string) => Promise<Model<Api>>;
  /** 前端构建产物目录；默认 `web/dist`；`null` 表示不托管静态资源（测试用） */
  webDist?: string | null;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const errorResponse = (error: unknown): Response => {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  if (error instanceof DirError) return json({ error: error.message }, error.status);
  const message = error instanceof Error ? error.message : String(error);
  // 路径守卫与类型校验抛的是普通 Error：越界 / 非法路径是客户端问题，不该是 500
  if (/越出项目目录|必须是项目内相对路径|路径不能为空|不是文本文件/.test(message)) {
    return json({ error: message }, 400);
  }
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return json({ error: message }, 404);
  return json({ error: message }, 500);
};

/** 端点请求体 → 配置（不含 id 与密钥）。字段不合法一律 400，绝不静默丢字段。 */
const parseEndpointBody = (body: Record<string, unknown>): Omit<LlmEndpointConfig, "id"> => {
  const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
  if (!baseUrl || !modelId) throw new HttpError(400, "接口地址与模型 id 不能为空");
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new HttpError(400, "接口地址不是合法 URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "接口地址只支持 http / https");
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const modelName = typeof body.modelName === "string" ? body.modelName.trim() : "";
  return {
    baseUrl,
    modelId,
    ...(name ? { name } : {}),
    ...(modelName ? { modelName } : {}),
    contextWindow: Number(body.contextWindow) > 0 ? Number(body.contextWindow) : 128_000,
    maxTokens: Number(body.maxTokens) > 0 ? Number(body.maxTokens) : 8192,
    reasoning: body.reasoning === true,
  };
};

/**
 * 把设置里的端点列表同步进 models：新增 / 改动的重新注册，删掉的摘掉。
 *
 * 只动**自己注册过**的 provider（`owned`）：外部注入的 provider（测试的 faux、
 * 启动时的环境变量端点）一律不碰，免得同步设置时把别人的 provider 删掉。
 */
export const createEndpointSync = (models: MutableModels, keepId?: string) => {
  const owned = new Set<string>();
  return (settings: AppSettings): void => {
    const wanted = new Set(settings.endpoints.map((endpoint) => endpoint.id));
    for (const id of [...owned]) {
      if (wanted.has(id) || id === keepId) continue;
      models.deleteProvider(id);
      owned.delete(id);
    }
    for (const endpoint of settings.endpoints) {
      if (endpoint.id === keepId) continue;
      registerEndpointProvider(models, endpoint);
      owned.add(endpoint.id);
    }
  };
};

/** tool_update 合并 + 背压：同 toolCallId 150ms 内的更新只发最后一条；队列积压时丢中间态。 */
class EventPump {
  private readonly pendingToolUpdates = new Map<string, { envelope: SessionEventEnvelope; timer: NodeJS.Timeout }>();
  private queue: SessionEventEnvelope[] = [];
  private flushing = false;
  private closed = false;
  private readonly write: (envelope: SessionEventEnvelope) => Promise<void>;

  constructor(write: (envelope: SessionEventEnvelope) => Promise<void>) {
    this.write = write;
  }

  push(envelope: SessionEventEnvelope): void {
    if (this.closed) return;
    const event = envelope.event;
    if (event.type === "tool_update") {
      const existing = this.pendingToolUpdates.get(event.toolCallId);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        this.pendingToolUpdates.delete(event.toolCallId);
        this.enqueue(envelope);
      }, TOOL_UPDATE_COALESCE_MS);
      this.pendingToolUpdates.set(event.toolCallId, { envelope, timer });
      return;
    }
    this.enqueue(envelope);
  }

  private enqueue(envelope: SessionEventEnvelope): void {
    // 背压：只保留最新的一条 tool_update，其余中间态直接丢
    if (this.queue.length > 500) {
      this.queue = this.queue.filter((queued) => queued.event.type !== "tool_update").slice(-250);
    }
    this.queue.push(envelope);
    void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.queue.length > 0 && !this.closed) {
        const next = this.queue.shift() as SessionEventEnvelope;
        await this.write(next);
      }
    } finally {
      this.flushing = false;
    }
  }

  close(): void {
    this.closed = true;
    for (const { timer } of this.pendingToolUpdates.values()) clearTimeout(timer);
    this.pendingToolUpdates.clear();
    this.queue = [];
  }
}

/** 服务端持有的"当前项目"上下文：会话与项目目录绑定在一起。 */
export const createApp = (options: CreateAppOptions): Hono => {
  const app = new Hono();
  // 必须排在所有路由之前：API 与静态资源都要过守卫
  app.use("*", guardMiddleware(options.security));
  const { registry, models, skills } = options;
  const projectsRoot = options.projectsRoot ?? join(homedir(), ".flying-free", "projects");
  const settingsStore = new SettingsStore(options.settingsFile);
  const appKeysFile = options.appKeysFile ?? defaultAppKeysFile();
  const credentials = options.credentials ?? new FileCredentialStore(options.keysFile ?? join(homedir(), ".flying-free", "keys.json"));
  // 启动时自检一次导出依赖（结果按进程缓存）：缺了就让前端在引导页说清楚，而不是等点「导出成片」才失败
  const renderDeps = preflight();

  /** 正在跑的项目 id（项目列表上的"运行中"标记）。 */
  const runningProjects = (): Set<string> => {
    const ids = new Set<string>();
    for (const id of registry.ids()) {
      const session = registry.get(id);
      if (session?.isRunning) ids.add(session.projectId);
    }
    return ids;
  };

  /** 当前设置里的工作目录；没选过就 400（前端会引导先选）。 */
  const requireWorkCwd = async (): Promise<string> => {
    const settings = await settingsStore.read();
    if (!settings.workCwd) throw new HttpError(400, "还没有选择创作工作目录");
    return settings.workCwd;
  };

  const requireProject = async (projectId: string): Promise<{ workCwd: string; projectDir: string }> => {
    if (!isProjectId(projectId)) throw new HttpError(400, `项目 id 不合法：${projectId}`);
    const workCwd = await requireWorkCwd();
    const projectDir = projectDirOf(workCwd, projectId);
    if (!existsSync(projectDir)) throw new HttpError(404, `项目不存在：${projectId}`);
    return { workCwd, projectDir };
  };

  /** 启动时注入的端点（环境变量 / 测试）；设置里同 id 的端点不覆盖它。 */
  const injectedEndpoint = options.customEndpoint;

  /** 把设置里的端点列表同步进 models（每次读设置后调一次，保证 registry 与设置一致）。 */
  const syncEndpoints = createEndpointSync(models, injectedEndpoint?.id);

  /** 可用模型：用户端点各出一个模型。 */
  const availableModels = async (): Promise<ModelInfo[]> => {
    const available = await models.getAvailable();
    const names = new Map(models.getProviders().map((provider) => [provider.id, provider.name]));
    return available.map((model) => toModelInfo(model, names.get(model.provider) ?? model.provider));
  };

  /** 端点列表 + 每个端点的密钥状态（只回 `set` + 末四位）。 */
  const endpointSummaries = async (
    settings: AppSettings,
  ): Promise<(LlmEndpointConfig & { key: { set: boolean; hint?: string } })[]> =>
    Promise.all(
      settings.endpoints.map(async (endpoint) => {
        const credential = await credentials.read(endpoint.id);
        return { ...endpoint, key: maskSecret(credential?.type === "api_key" ? credential.key : undefined) };
      }),
    );

  app.onError((error) => errorResponse(error));

  app.get("/api/health", (c) => c.json({ ok: true, sessions: registry.ids() }));

  /* ───────── 首屏：一次性给全量 ───────── */

  app.get("/api/bootstrap", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      const running = runningProjects();
      const [projects, snapshot, modelsList, endpoints, appKeys] = await Promise.all([
        settings.workCwd
          ? listProjects(settings.workCwd, { sessionsRoot: projectsRoot, running })
          : Promise.resolve<ProjectSummary[]>([]),
        settings.workCwd && settings.projectId && isProjectId(settings.projectId)
          ? readProjectSnapshot(settings.workCwd, settings.projectId, { sessionsRoot: projectsRoot, running })
          : Promise.resolve<ProjectSnapshot | null>(null),
        availableModels(),
        endpointSummaries(settings),
        readAppKeys(appKeysFile),
      ]);
      const active = snapshot?.project.id ?? settings.projectId ?? null;
      const session = active
        ? [...registry.ids()]
            .map((id) => registry.get(id))
            .find((candidate) => candidate?.projectId === active)
        : undefined;
      return json({
        settings,
        projects,
        project: snapshot,
        models: modelsList,
        endpoints,
        appKeys: maskAppKeys(appKeys),
        tools: builtinToolCatalog(),
        render: { ok: renderDeps.ok, missing: renderDeps.missing },
        sessionId: session?.sessionId ?? null,
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── 设置 ───────── */

  app.get("/api/settings", async (c) => {
    try {
      return json(await settingsStore.read());
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.patch("/api/settings", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const patch: Partial<AppSettings> = {};
      if ("workCwd" in body) {
        const value = typeof body.workCwd === "string" ? body.workCwd.trim() : "";
        if (value) {
          const listing = await listDirectories(value);
          patch.workCwd = listing.path;
        } else {
          patch.workCwd = null;
        }
      }
      if ("projectId" in body) {
        const value = typeof body.projectId === "string" ? body.projectId.trim() : "";
        patch.projectId = value && isProjectId(value) ? value : null;
      }
      if ("defaultModel" in body) {
        const value = body.defaultModel;
        if (value && typeof value === "object" && typeof (value as { provider?: unknown }).provider === "string" && typeof (value as { model?: unknown }).model === "string") {
          patch.defaultModel = { provider: (value as { provider: string }).provider, model: (value as { model: string }).model };
        } else {
          patch.defaultModel = null;
        }
      }
      if ("disabledTools" in body && Array.isArray(body.disabledTools)) {
        patch.disabledTools = body.disabledTools.filter((item): item is string => typeof item === "string");
      }
      const next = await settingsStore.update(patch);
      syncEndpoints(next);
      return json(next);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 目录浏览（工作目录选择器）。 */
  app.get("/api/fs/dirs", async (c) => {
    try {
      return json(await listDirectories(c.req.query("path")));
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/api/fs/dirs", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; name?: unknown };
      const created = await createDirectory(
        typeof body.path === "string" ? body.path : "",
        typeof body.name === "string" ? body.name : "",
      );
      return json({ path: created }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── LLM 端点（设置 › 模型）───────── */

  /** 端点列表 + 密钥状态（只回 `set` + 末四位）。 */
  app.get("/api/endpoints", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      return json({ endpoints: await endpointSummaries(settings) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 新增端点；`id` 省略时由名字生成，冲突自动加后缀。密钥只进 keys.json。 */
  app.post("/api/endpoints", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = parseEndpointBody(body);
      const settings = await settingsStore.read();
      const wanted = typeof body.id === "string" && body.id.trim() ? body.id.trim() : (endpoint.name ?? endpoint.modelId);
      const id = nextEndpointId(wanted, settings.endpoints.map((item) => item.id));
      const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      if (apiKey) await credentials.setApiKey(id, apiKey);
      const next = await settingsStore.update({ endpoints: [...settings.endpoints, { ...endpoint, id }] });
      syncEndpoints(next);
      return json({ endpoint: { ...endpoint, id, key: maskSecret(apiKey || undefined) } }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 改端点。`apiKey` 省略 = 保留原密钥；给空串 = 清除密钥（本地 keyless 端点）。 */
  app.put("/api/endpoints/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const settings = await settingsStore.read();
      if (!settings.endpoints.some((item) => item.id === id)) throw new HttpError(404, `没有这个端点：${id}`);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = parseEndpointBody(body);
      if (typeof body.apiKey === "string") await credentials.setApiKey(id, body.apiKey);
      const credential = await credentials.read(id);
      const next = await settingsStore.update({
        endpoints: settings.endpoints.map((item) => (item.id === id ? { ...endpoint, id } : item)),
      });
      syncEndpoints(next);
      return json({ endpoint: { ...endpoint, id, key: maskSecret(credential?.type === "api_key" ? credential.key : undefined) } });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 删端点：设置里摘掉，keys.json 里的密钥一起清。默认模型指向它就一并清空。 */
  app.delete("/api/endpoints/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const settings = await settingsStore.read();
      if (!settings.endpoints.some((item) => item.id === id)) throw new HttpError(404, `没有这个端点：${id}`);
      await credentials.delete(id);
      const next = await settingsStore.update({
        endpoints: settings.endpoints.filter((item) => item.id !== id),
        ...(settings.defaultModel?.provider === id ? { defaultModel: null } : {}),
      });
      syncEndpoints(next);
      return json(next);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/models", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      return json({ models: await availableModels() });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── TTS / 联网搜索密钥 ───────── */

  app.get("/api/settings/keys", async (c) => {
    try {
      return json(maskAppKeys(await readAppKeys(appKeysFile)));
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.put("/api/settings/keys", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      for (const field of ["ttsKey", "ttsUrl", "webSearchKey", "webSearchUrl"]) {
        if (field in body) patch[field] = body[field];
      }
      const keys = await updateAppKeys(patch, appKeysFile);
      return json(maskAppKeys(keys));
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── 项目 ───────── */

  app.get("/api/projects", async (c) => {
    try {
      const workCwd = await requireWorkCwd();
      return json({
        projects: await listProjects(workCwd, {
          sessionsRoot: projectsRoot,
          running: runningProjects(),
          includeArchived: c.req.query("archived") === "1",
        }),
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 新建项目：只建空目录 + 元信息；会话在第一次发消息时才建。 */
  app.post("/api/projects", async (c) => {
    try {
      const workCwd = await requireWorkCwd();
      const body = (await c.req.json().catch(() => ({}))) as { title?: unknown };
      for (let attempt = 0; attempt < 8; attempt++) {
        const id = newProjectId();
        const dir = projectDirOf(workCwd, id);
        if (existsSync(dir)) continue;
        const meta = await ensureProject(dir, id);
        if (typeof body.title === "string" && body.title.trim()) {
          await writeProjectMeta(dir, { title: body.title.trim() });
        }
        await settingsStore.update({ projectId: id });
        return json({ id, dir, createdAt: meta.createdAt }, 201);
      }
      throw new HttpError(500, "没能创建项目目录，请重试");
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/projects/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const { workCwd } = await requireProject(id);
      const snapshot = await readProjectSnapshot(workCwd, id, {
        sessionsRoot: projectsRoot,
        running: runningProjects(),
      });
      if (!snapshot) throw new HttpError(404, `项目不存在：${id}`);
      return json(snapshot);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.patch("/api/projects/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const body = (await c.req.json().catch(() => ({}))) as { title?: unknown; archived?: unknown };
      const patch: { title?: string; archived?: boolean } = {};
      if (typeof body.title === "string") patch.title = body.title.trim();
      if (typeof body.archived === "boolean") patch.archived = body.archived;
      const meta = await writeProjectMeta(projectDir, patch);
      return json({ id, title: meta.title ?? null, archived: meta.archived === true });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 选稿：把选中的方向写回 drafts.json（agent 下一轮读它）。 */
  app.post("/api/projects/:id/drafts/select", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const body = (await c.req.json().catch(() => ({}))) as { selected?: unknown };
      const selected = typeof body.selected === "string" ? body.selected.trim() : "";
      if (!selected) return json({ error: "selected 不能为空" }, 400);
      const drafts = await selectDraft(projectDir, selected);
      if (!drafts) return json({ error: "这个项目还没有草稿可选" }, 404);
      return json({ drafts });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 项目内文件内容（原始数据抽屉 / 预览）。 */
  app.get("/api/projects/:id/files/content", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const path = c.req.query("path") ?? "";
      if (!path) return json({ error: "缺少 path" }, 400);
      if (!existsSync(await resolveProjectFile(projectDir, path))) {
        return json({ error: `文件不存在：${path}` }, 404);
      }
      return json(await readTextFile(projectDir, path));
    } catch (error) {
      return errorResponse(error);
    }
  });

  /**
   * 项目内的静态资源（画布 iframe 用 index.html，播放器用 index.mp4）。
   * 路径经 resolveInside 守卫；`?download=1` 时带附件头。
   */
  app.get("/api/projects/:id/raw/*", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const relativePath = decodeURIComponent(c.req.path.split(`/api/projects/${id}/raw/`)[1] ?? "");
      if (!relativePath) return json({ error: "缺少文件路径" }, 400);
      const absolute = await resolveProjectFile(projectDir, relativePath);
      const body = await readFile(absolute).catch(() => undefined);
      if (!body) return json({ error: `文件不存在：${relativePath}` }, 404);
      const headers: Record<string, string> = {
        "content-type": contentTypeOf(relativePath),
        "cache-control": "no-store",
      };
      if (c.req.query("download") === "1") {
        const name = relativePath.split("/").pop() ?? "download";
        headers["content-disposition"] = `attachment; filename="${encodeURIComponent(name)}"`;
      }
      return new Response(body, { headers });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── 附件上传（/api/studio/assets）───────── */

  /**
   * 把附件存进当前项目的 `assets/`。multipart/form-data，字段 `files`（可多个），可选 `projectId`
   * （省略用设置里的当前项目）。先整体校验再落盘：中途失败不会留下半截文件。
   *
   * 返回的 `url` 走 `/api/projects/:id/raw/*`，前端可以直接预览 / 下载；agent 也能用
   * `list_dir` / `read_file` 看到它们。
   */
  app.post("/api/studio/assets", async (c) => {
    try {
      if (!(c.req.header("content-type") ?? "").includes("multipart/form-data")) {
        throw new HttpError(400, "请用 multipart/form-data 上传");
      }
      // all: true —— 同名字段重复出现时收成数组（Hono 默认只留最后一个）
      const body = await c.req.parseBody({ all: true });
      const wanted = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : undefined;
      const projectId = wanted ?? (await settingsStore.read()).projectId;
      if (!projectId) throw new HttpError(400, "还没有选择项目");
      const { projectDir } = await requireProject(projectId);

      const raw = body.files ?? body["files[]"] ?? body.file ?? body["file[]"];
      const list: unknown[] = Array.isArray(raw) ? raw : [raw];
      const files = list.filter(isUploadedFile);
      if (files.length === 0) throw new HttpError(400, "没有收到文件（字段名用 files）");
      if (files.length > MAX_UPLOAD_FILES) throw new HttpError(400, `一次最多上传 ${MAX_UPLOAD_FILES} 个文件`);

      const planned = files.map((file) => {
        const name = safeAssetName(file.name || "");
        if (!name) throw new HttpError(400, `文件名不合法：${file.name}`);
        const dot = name.lastIndexOf(".");
        const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
        if (!UPLOAD_EXTENSIONS.has(ext)) throw new HttpError(415, `不支持的文件类型：${file.name}`);
        if (file.size === 0) throw new HttpError(400, `空文件：${file.name}`);
        if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `文件超过 20MB：${file.name}`);
        return { file, name };
      });

      await mkdir(join(projectDir, ASSETS_DIR), { recursive: true });
      const assets: Record<string, unknown>[] = [];
      for (const { file, name } of planned) {
        const target = await uniqueAssetPath(projectDir, name);
        await writeFile(target.absolute, Buffer.from(await file.arrayBuffer()));
        assets.push({
          path: `${ASSETS_DIR}/${target.name}`,
          name: target.name,
          bytes: file.size,
          mime: file.type || contentTypeOf(target.name),
          url: `/api/projects/${projectId}/raw/${ASSETS_DIR}/${encodeURIComponent(target.name)}`,
        });
      }
      return json({ assets }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── 阶段状态机接线（逻辑在 studio/binding.ts） ───────── */

  const bindings = new WeakMap<Session, WorkflowBinding>();
  /** 同一项目目录共用一个 Workflow：状态是项目级的，多个会话各持一份会互相覆盖 */
  const workflows = new Map<string, Workflow>();
  const exports = new ExportManager({ ...(options.exportVideo === undefined ? {} : { run: options.exportVideo }) });

  const attachWorkflow = async (session: Session, projectDir: string): Promise<WorkflowBinding> => {
    let workflow = workflows.get(projectDir);
    if (!workflow) {
      workflow = await Workflow.load(projectDir, {
        transcript: session.messages,
        infer: () => inferReachedStage(projectDir),
      });
      workflows.set(projectDir, workflow);
    }
    const binding = new WorkflowBinding(session, workflow);
    bindings.set(session, binding);
    await binding.start();
    return binding;
  };

  /** 正在挂接状态机的会话：并发请求同一个会话时只挂一次（挂两遍会重复落 note / 阶段 section）。 */
  const attaching = new Map<string, Promise<WorkflowBinding>>();
  const attachOnce = async (session: Session, projectDir: string): Promise<WorkflowBinding> => {
    const bound = bindings.get(session);
    if (bound) return bound;
    const pending = attaching.get(session.sessionId);
    if (pending) return pending;
    const task = attachWorkflow(session, projectDir).finally(() => attaching.delete(session.sessionId));
    attaching.set(session.sessionId, task);
    return task;
  };

  const runWorkflowAction = async (session: Session, action: WorkflowAction): Promise<Response> => {
    const binding = bindings.get(session);
    if (!binding) return json({ error: "会话没有挂接阶段状态机" }, 500);
    try {
      const result = await binding.runAction(action, {
        // 选稿同时写回 drafts.json（agent 下一轮读它）；没有草稿就不迁移
        ...(action.type === "select_draft"
          ? {
              beforeApply: async () => {
                if (!(await selectDraft(session.projectDir, action.draftId))) {
                  throw new HttpError(404, "这个项目还没有草稿可选");
                }
              },
            }
          : {}),
      });
      return json({ ok: true, stage: result.stage, transition: result.transition });
    } catch (error) {
      if (error instanceof WorkflowError) return json({ error: error.message }, error.status as 400);
      return errorResponse(error);
    }
  };

  /* ───────── 会话 ───────── */

  /**
   * 新建会话，或接回这个项目已有的会话（只开，不发消息）。projectId 省略时用设置里的当前项目。
   *
   * - `resume: true`：**接回这个项目的历史**。项目一个会话就够，历史在
   *   `<sessionsRoot>/<projectId>/sessions/*.jsonl`；内存里的会话被回收（空闲 30 分钟）或服务重启之后
   *   靠它找回来。挑的顺序：磁盘上最近一次真正有对话的会话（只有 system / note 的空壳跳过）→
   *   前端给的 `sessionId`（必须属于本项目）→ 内存里还开着的本项目会话 → 新建。
   * - 只给 `sessionId`（不带 `resume`）：必须接回这一个，不存在 / 属于别的项目 → 404。
   * - 都不给：新建（保持旧行为）。
   */
  app.post("/api/sessions", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        projectId?: string;
        projectDir?: string;
        provider?: string;
        model?: string;
        sessionId?: string;
        resume?: boolean;
      };
      const settings = await settingsStore.read();
      let projectId = body.projectId ?? settings.projectId ?? "default";
      let projectDir = body.projectDir;

      if (settings.workCwd && isProjectId(projectId)) {
        projectDir = projectDir ?? projectDirOf(settings.workCwd, projectId);
        await ensureProject(projectDir, projectId);
      } else {
        // 没有工作目录 / id 不合法：退回应用自己的项目根。id 必须是安全的文件夹名（挡住 `../` 之类）
        projectId = isProjectId(projectId) && projectId !== "default" ? projectId : `studio-${Date.now().toString(36)}`;
        projectDir = projectDir ?? join(projectsRoot, projectId);
        await ensureProject(projectDir, projectId);
      }
      const dir = projectDir as string;

      const wanted = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (wanted && !isSessionId(wanted)) throw new HttpError(400, `会话 id 不合法：${wanted}`);
      /** 这个会话属于当前项目吗（内存里开着 / 磁盘上有记录）；别人的会话一律当不存在。 */
      const belongs = (id: string): boolean => {
        const live = registry.get(id);
        if (live) return live.projectId === projectId;
        return existsSync(sessionFileOf(projectsRoot, projectId, id));
      };

      let id: string = randomUUID();
      let resumed = false;
      if (body.resume === true) {
        const latest = await latestConversationSession(projectsRoot, projectId);
        const open = [...registry.ids()].reverse().find((candidate) => registry.get(candidate)?.projectId === projectId);
        const pick = latest ?? (wanted && belongs(wanted) ? wanted : undefined) ?? open;
        if (pick) {
          id = pick;
          resumed = true;
        }
      } else if (wanted) {
        if (!belongs(wanted)) throw new HttpError(404, `会话不存在或已回收：${wanted}`);
        id = wanted;
        resumed = true;
      }

      // 内存里已经开着的会话直接给：不需要模型，状态机也只挂一次（挂两遍会重复落 note / 阶段 section）
      const live = registry.get(id);
      if (live) {
        await attachOnce(live, live.projectDir);
        return json({
          id: live.sessionId,
          projectId: live.projectId,
          projectDir: live.projectDir,
          workCwd: settings.workCwd,
          model: live.model.id,
          provider: live.model.provider,
          revision: live.revision,
          resumed,
        });
      }

      const provider = body.provider ?? settings.defaultModel?.provider;
      const modelId = body.model ?? settings.defaultModel?.model;
      const model = await options.resolveModel(provider, modelId);
      // 阶段硬拦：workflow 在会话打开后才加载（要读 transcript 做兜底），这里先挂一个惰性代理
      const lazy: { workflow?: Workflow } = {};
      const openSession = async (sessionId: string): Promise<Session> => {
        const session = await registry.open(sessionId, {
          projectId,
          projectDir: dir,
          workCwd: settings.workCwd,
          sessionsDir: projectSessionsDir(projectsRoot, projectId),
          model,
          models: models as Models,
          skills,
          disabledTools: settings.disabledTools,
          appKeys: () => readAppKeys(appKeysFile),
          projectState: () => projectStateOf(dir),
          guard: { canCall: (tool) => lazy.workflow?.canCall(tool) },
        });
        lazy.workflow = (await attachOnce(session, dir)).workflow;
        return session;
      };

      let session: Session;
      try {
        session = await openSession(id);
      } catch (error) {
        // 接回历史失败（记录坏了 / 读不了）不该把用户挡在门外：退回一个全新会话
        if (body.resume !== true) throw error;
        console.error("[sessions] 接回历史失败，改开新会话：", error instanceof Error ? error.message : error);
        await registry.close(id).catch(() => undefined);
        id = randomUUID();
        resumed = false;
        session = await openSession(id);
      }

      return json({
        id: session.sessionId,
        projectId,
        projectDir: dir,
        workCwd: settings.workCwd,
        model: session.model.id,
        provider: session.model.provider,
        revision: session.revision,
        resumed,
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/sessions/:id", (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      return json({
        id: session.sessionId,
        projectId: session.projectId,
        projectDir: session.projectDir,
        revision: session.revision,
        running: session.isRunning,
        messages: session.messages,
        pendingChoices: session.choices.pendingIds(),
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 发消息。运行中再发会进 steer / followUp 队列。 */
  app.post("/api/sessions/:id/messages", async (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      const body = (await c.req.json()) as { text?: string; policy?: "steer" | "followUp" };
      if (typeof body.text !== "string" || body.text.length === 0) {
        return json({ error: "text 不能为空" }, 400);
      }
      // 不等 run 结束：事件走 SSE；HTTP 立刻返回
      void session.send(body.text, body.policy ?? "followUp").catch(() => undefined);
      return json({ ok: true, running: true }, 202);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/api/sessions/:id/abort", (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      session.abort();
      return json({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /**
   * 选择卡选项上的阶段动作。和 UI 动作的差别：`silent`——工具结果已经告诉模型用户选了什么，
   * 不再补一条 user 消息；导出直接起 job。校验不过抛错，选择保持挂起，用户可以改选别的。
   */
  const runChoiceAction = async (session: Session, action: WorkflowAction, key: string): Promise<void> => {
    const binding = bindings.get(session);
    if (!binding) throw new HttpError(500, "会话没有挂接阶段状态机");
    if (action.type === "start_export") {
      await exports.start(session, binding);
      return;
    }
    await binding.runAction(action, {
      key,
      silent: true,
      // 选稿同时写回 drafts.json（agent 下一轮读它）；没有草稿 / 没有这个方向就不迁移
      ...(action.type === "select_draft"
        ? {
            beforeApply: async () => {
              const drafts = await readDrafts(session.projectDir);
              if (!drafts) throw new HttpError(404, "这个项目还没有草稿可选");
              if (!drafts.versions.some((version) => version.id === action.draftId)) {
                throw new HttpError(400, `drafts.json 里没有这个方向：${action.draftId}`);
              }
              await selectDraft(session.projectDir, action.draftId);
            },
          }
        : {}),
    });
  };

  app.post("/api/sessions/:id/choices/:toolCallId", async (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      const body = (await c.req.json()) as { selectedIds?: string[]; cancel?: boolean };
      const toolCallId = c.req.param("toolCallId");
      const pending = session.choices.requestOf(toolCallId);
      if (!pending) return json({ error: "这个选择已经结束或不存在" }, 409);

      if (!body.cancel) {
        // 选项上挂了阶段动作的：先执行动作（阶段不对就 409，选择保持挂起，用户可以改选别的）
        const selectedIds = body.selectedIds ?? [];
        const actions = [
          ...new Set(
            pending.options
              .filter((option) => option.action !== undefined && selectedIds.includes(option.id))
              .map((option) => option.action as string),
          ),
        ];
        if (actions.length > 1) return json({ error: "一次只能执行一个阶段动作" }, 400);
        if (actions.length === 1) {
          const action = parseChoiceAction(actions[0]);
          if (!action) return json({ error: `选项动作不可用：${actions[0]}` }, 400);
          try {
            await runChoiceAction(session, action, `choice:${toolCallId}`);
          } catch (error) {
            if (error instanceof WorkflowError) return json({ error: error.message }, error.status as 400);
            return errorResponse(error);
          }
        }
      }

      const ok = body.cancel
        ? session.choices.cancel(toolCallId)
        : session.choices.resolve(toolCallId, { selectedIds: body.selectedIds ?? [] });
      if (!ok) return json({ error: "这个选择已经结束或不存在" }, 409);
      return json({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/api/sessions/:id/actions", async (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      const body = (await c.req.json()) as {
        type?: string;
        stage?: string;
        instruction?: string;
        draftId?: string;
        canvas?: string;
        provider?: string;
        model?: string;
      };
      switch (body.type) {
        case "compact": {
          const summary = await session.compact();
          return json({ ok: true, compacted: summary !== undefined });
        }
        case "set_stage": {
          if (typeof body.instruction !== "string") return json({ error: "instruction 不能为空" }, 400);
          await session.setStageSection(body.instruction, body.stage);
          return json({ ok: true });
        }
        case "set_model": {
          if (!body.provider || !body.model) return json({ error: "provider 与 model 不能为空" }, 400);
          if (session.isRunning) return json({ error: "运行中不能切换模型" }, 409);
          syncEndpoints(await settingsStore.read());
          const model = models.getModel(body.provider, body.model);
          if (!model) return json({ error: `找不到模型 ${body.provider}/${body.model}` }, 404);
          session.setModel(model);
          return json({ ok: true, provider: model.provider, model: model.id });
        }
        case "confirm_brief":
        case "skip_brief":
        case "request_more_directions":
          return runWorkflowAction(session, { type: body.type });
        case "select_draft":
          return runWorkflowAction(session, { type: "select_draft", draftId: String(body.draftId ?? "") });
        case "start_export": {
          const binding = bindings.get(session);
          if (!binding) return json({ error: "会话没有挂接阶段状态机" }, 500);
          try {
            const result = await exports.start(session, binding, {
              ...(typeof body.canvas === "string" ? { canvas: body.canvas } : {}),
            });
            return json({ ok: true, jobId: result.jobId, stage: result.stage });
          } catch (error) {
            if (error instanceof WorkflowError) return json({ error: error.message }, error.status as 400);
            return errorResponse(error);
          }
        }
        case "cancel_export":
          return exports.cancel(session.sessionId) ? json({ ok: true }) : json({ error: "没有正在进行的导出" }, 409);
        case "revert":
          return json({ error: `动作尚未实现：${body.type}` }, 501);
        default:
          return json({ error: `未知动作：${body.type ?? ""}` }, 400);
      }
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.delete("/api/sessions/:id", async (c) => {
    try {
      const id = c.req.param("id");
      registry.require(id);
      await registry.close(id);
      return json({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 事件流：一条 SSE 带会话事件；Last-Event-ID 续传，缺口发 reset。 */
  app.get("/api/sessions/:id/events", (c) => {
    const id = c.req.param("id");
    let session: Session;
    try {
      session = registry.require(id);
    } catch (error) {
      return errorResponse(error);
    }
    const lastEventId = Number(c.req.header("last-event-id") ?? c.req.query("after") ?? 0);
    const resumed = lastEventId > 0;

    return streamSSE(c, async (stream) => {
      registry.attach(id);
      let pump: EventPump | undefined;
      const unsubscribe = session.bus.subscribe((envelope) => pump?.push(envelope));
      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: "ping", data: String(Date.now()) }).catch(() => undefined);
      }, HEARTBEAT_MS);
      try {
        await stream.writeSSE({ event: "open", data: JSON.stringify({ id, revision: session.revision }) });
        if (resumed) {
          const replay = session.bus.replay(lastEventId);
          if (replay.reset) {
            await stream.writeSSE({
              event: "reset",
              data: JSON.stringify({ reason: "buffer_gap", after: lastEventId }),
            });
          } else {
            for (const envelope of replay.events) {
              await stream.writeSSE({ id: String(envelope.id), data: JSON.stringify(envelope) });
            }
          }
        }
        pump = new EventPump(async (envelope) => {
          await stream.writeSSE({ id: String(envelope.id), data: JSON.stringify(envelope) });
        });
        // 保持流打开，直到客户端断开
        await new Promise<void>((resolve) => {
          stream.onAbort(resolve);
        });
      } finally {
        clearInterval(heartbeat);
        unsubscribe();
        pump?.close();
        registry.detach(id);
      }
    });
  });

  /* ───────── 前端静态资源（web/dist）─────────
     放在 API 路由之后：`/api/*` 永不落到静态文件。
     root 用绝对路径——`serveStatic` 在**请求时**才 join(root, path)，相对路径会跟着 cwd 变。 */
  const webDist = options.webDist === undefined ? WEB_DIST : options.webDist;
  if (webDist && existsSync(join(webDist, "index.html"))) {
    app.use("/*", serveStatic({ root: webDist }));
    // SPA 兜底：非 /api 的 GET 一律回 index.html
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/api/")) return c.notFound();
      return serveStatic({ root: webDist, path: "index.html" })(c, async () => {
        c.notFound();
      });
    });
  }

  return app;
};

export interface StartServerOptions extends ServerConfig {
  port?: number;
  hostname?: string;
  /** 前端构建产物目录；默认 `web/dist` */
  webDist?: string | null;
}

export const startServer = async (options: StartServerOptions = {}) => {
  const { serve } = await import("@hono/node-server");
  const keysFile = options.keysFile ?? join(homedir(), ".flying-free", "keys.json");
  const credentials = options.credentials ?? new FileCredentialStore(keysFile);
  const models = options.models ?? createModelRegistry(options.keysFile === undefined ? {} : { keysFile });
  const settingsStore = new SettingsStore(options.settingsFile);

  const skills = await loadSkills(options.skillsDir ?? new URL("../agent/skills/", import.meta.url).pathname);
  const registry = new SessionRegistry(options.registry);

  const resolveModel = async (provider?: string, modelId?: string): Promise<Model<Api>> => {
    if (provider && modelId) {
      const model = models.getModel(provider, modelId);
      if (model) return model;
    }
    const available = await models.getAvailable(provider);
    const model = available[0];
    if (!model) throw new HttpError(400, `没有可用模型${provider ? `（${provider}）` : ""}；先在设置 › 模型 里加一个 LLM 端点`);
    return model;
  };

  const app = createApp({
    ...options,
    registry,
    models,
    skills,
    resolveModel,
    credentials,
    // 没构建过前端（web/dist 不存在）就不注册静态路由，API 照常工作
    webDist: options.webDist ?? WEB_DIST,
  });

  // 启动时把设置里的端点注册进 models（createApp 内部每次读设置也会同步）
  if (options.customEndpoint) registerCustomEndpoint(models, options.customEndpoint);
  createEndpointSync(models, options.customEndpoint?.id)(await settingsStore.read());

  const render = preflight();
  if (!render.ok) {
    console.warn(`[flying-free] 导出成片不可用，缺少：${render.missing.map((item) => item.name).join("、")}`);
    for (const item of render.missing) console.warn(`  - ${item.name}：${item.hint}`);
  }

  const server = serve({ fetch: app.fetch, port: options.port ?? 30140, hostname: options.hostname ?? "127.0.0.1" });
  return { app, server, registry, models, close: () => registry.closeAll() };
};
