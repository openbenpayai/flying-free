/**
 * REST + SSE 壳的组合根（agent-design-v1 §12、front-design-v0 §1.1"一条 SSE"）。
 *
 * 这里只做三件事：装守卫、装错误映射、按顺序注册各领域的路由。路由本身在 `routes/*.ts`，
 * 共享依赖在 `context.ts`，阶段状态机与导出 job 的接线在 `workflow-hub.ts`。
 *
 * 约定：
 * - 只监听 127.0.0.1，并且所有请求过 `guard.ts` 的 Host 白名单 + 非 GET 的 Origin 校验
 *   （只绑 loopback 挡不住浏览器里的任意网页：盲 CSRF 与 DNS rebinding，见 guard.ts 的注释）。
 *   要绑非 loopback，必须同时给 `security.allowedHosts`，否则请求会被全部拒绝。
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
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModelRegistry, FileCredentialStore, registerCustomEndpoint } from "../agent/models.ts";
import { loadSkills } from "../agent/skills/index.ts";
import type { Api, Model } from "../agent/types.ts";
import { preflight } from "../render/deps.ts";
import { createEndpointSync, createRouteContext, type CreateAppOptions, type ServerConfig } from "./context.ts";
import { guardMiddleware, type GuardOptions } from "./guard.ts";
import { errorResponse } from "./http.ts";
import { HttpError, SessionRegistry } from "./registry.ts";
import { registerAssets } from "./routes/assets.ts";
import { registerBootstrap } from "./routes/bootstrap.ts";
import { registerEndpoints } from "./routes/endpoints.ts";
import { registerPreview } from "./preview.ts";
import { registerProjects } from "./routes/projects.ts";
import { registerSessions } from "./routes/sessions.ts";
import { registerSettings } from "./routes/settings.ts";
import { registerStatic } from "./routes/static.ts";
import { SettingsStore } from "./settings.ts";
import { createWorkflowHub } from "./workflow-hub.ts";

export type { CreateAppOptions, ServerConfig } from "./context.ts";

/** 前端构建产物目录（相对本文件定位，不依赖 cwd）。 */
const WEB_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

export const createApp = (options: CreateAppOptions): Hono => {
  const app = new Hono();
  // 必须排在所有路由之前：API 与静态资源都要过守卫
  app.use("*", guardMiddleware(options.security));
  app.onError((error) => errorResponse(error));

  const ctx = createRouteContext(options);
  // 状态机与导出 job 的接线要先建：项目快照要用它把"导出中断"的项目捞回来
  const hub = createWorkflowHub(ctx);
  registerBootstrap(app, ctx, hub);
  registerSettings(app, ctx);
  registerEndpoints(app, ctx);
  registerProjects(app, ctx, hub);
  registerAssets(app, ctx);
  registerSessions(app, ctx, hub);
  // 预览通道（只读、凭据在路径里）：必须在静态资源之前，否则会被 SPA 兜底吃掉
  registerPreview(app, ctx);
  // 静态资源排在 API 之后
  registerStatic(app, options.webDist === undefined ? WEB_DIST : options.webDist);
  return app;
};

export interface StartServerOptions extends ServerConfig {
  port?: number;
  hostname?: string;
  /** 前端构建产物目录；默认 `web/dist` */
  webDist?: string | null;
}

/**
 * 访问令牌：显式给 > 环境变量 `FLYING_FREE_TOKEN` > 启动时随机生成。
 * 环境变量给空串 = 明确关掉（只该在完全信任本机其他进程时用）。
 */
const resolveToken = (explicit: string | undefined): string => {
  if (explicit !== undefined) return explicit;
  const fromEnv = process.env.FLYING_FREE_TOKEN;
  return fromEnv === undefined ? randomBytes(24).toString("base64url") : fromEnv;
};

export const startServer = async (options: StartServerOptions = {}) => {
  const { serve } = await import("@hono/node-server");
  const keysFile = options.keysFile ?? join(homedir(), ".flying-free", "keys.json");
  const credentials = options.credentials ?? new FileCredentialStore(keysFile);
  const models = options.models ?? createModelRegistry(options.keysFile === undefined ? {} : { keysFile });
  const settingsStore = new SettingsStore(options.settingsFile);
  const security: GuardOptions = { ...options.security, token: resolveToken(options.security?.token) };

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
    security,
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
  return { app, server, registry, models, token: security.token, close: () => registry.closeAll() };
};
