/**
 * REST + SSE 壳（agent-design-v1 §12、front-design-v0 §1.1"一条 SSE"）。
 *
 * 约定：
 * - 只监听 127.0.0.1；局域网访问要另加密码（§15），这里不做。
 * - 事件流 `GET /api/sessions/:id/events`：`data: {id, sessionId, ts, event}`，
 *   `id:` 行给 Last-Event-ID；断线重连从缓冲续传，缓冲有缺口就发 `reset`（前端从 JSONL 重建）。
 * - `tool_update` 服务端合并 150ms、背压丢中间态；heartbeat 30s。
 * - 构建过的前端（`web/dist`）由这里托管，单端口即可访问；开发时走 Vite dev + 代理。
 */
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEventEnvelope } from "../agent/events.ts";
import { createModelRegistry, registerCustomEndpoint, type CustomEndpointConfig } from "../agent/models.ts";
import { loadSkills, type SkillIndex } from "../agent/skills/index.ts";
import { HttpError, SessionRegistry, type SessionRegistryOptions } from "./registry.ts";
import type { Session } from "../agent/session.ts";
import type { Model, Models, MutableModels } from "../agent/types.ts";

const HEARTBEAT_MS = 30_000;
const TOOL_UPDATE_COALESCE_MS = 150;

/** 前端构建产物目录（相对本文件定位，不依赖 cwd）。 */
const WEB_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

export interface ServerConfig {
  /** 会话文件的根目录，默认 `~/.flying-free/projects` */
  projectsRoot?: string;
  /** 新会话默认工作目录（项目目录）；不给就在 projectsRoot 下建一个 */
  defaultProjectDir?: string;
  registry?: SessionRegistryOptions;
  keysFile?: string;
  skillsDir?: string;
  /** 自定义 OpenAI 兼容端点（设置页填的那一套） */
  customEndpoint?: CustomEndpointConfig;
  /** 测试用：注入现成的 Models */
  models?: MutableModels;
}

export interface CreateAppOptions extends Omit<ServerConfig, "registry"> {
  registry: SessionRegistry;
  models: MutableModels;
  skills: SkillIndex;
  resolveModel: (provider?: string, modelId?: string) => Promise<Model<any>>;
  /** 前端构建产物目录；默认 `web/dist`；`null` 表示不托管静态资源（测试用） */
  webDist?: string | null;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const errorResponse = (error: unknown): Response => {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  const message = error instanceof Error ? error.message : String(error);
  return json({ error: message }, 500);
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

export const createApp = (options: CreateAppOptions): Hono => {
  const app = new Hono();
  const { registry, models, skills } = options;

  app.onError((error) => errorResponse(error));

  app.get("/api/health", (c) => c.json({ ok: true, sessions: registry.ids() }));

  /** 新建会话（只建，不发消息）。 */
  app.post("/api/sessions", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        projectId?: string;
        projectDir?: string;
        provider?: string;
        model?: string;
      };
      const id = randomUUID();
      const projectId = body.projectId ?? "default";
      const projectsRoot = options.projectsRoot ?? join(homedir(), ".flying-free", "projects");
      const projectDir = body.projectDir ?? options.defaultProjectDir ?? join(projectsRoot, projectId);
      await mkdir(projectDir, { recursive: true });
      const model = await options.resolveModel(body.provider, body.model);
      const session = await registry.open(id, {
        projectId,
        projectDir,
        sessionsDir: join(projectsRoot, projectId, "sessions"),
        model,
        models: models as Models,
        skills,
      });
      return json({ id: session.sessionId, projectId, projectDir, model: model.id, revision: session.revision });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/sessions/:id", (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      return json({
        id: session.sessionId,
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

  app.post("/api/sessions/:id/choices/:toolCallId", async (c) => {
    try {
      const session = registry.require(c.req.param("id"));
      const body = (await c.req.json()) as { selectedIds?: string[]; cancel?: boolean };
      const toolCallId = c.req.param("toolCallId");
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
      const body = (await c.req.json()) as { type?: string; stage?: string; instruction?: string };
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
  const models = options.models ?? createModelRegistry(options.keysFile === undefined ? {} : { keysFile: options.keysFile });
  if (options.customEndpoint) registerCustomEndpoint(models, options.customEndpoint);
  const skills = await loadSkills(options.skillsDir ?? new URL("../agent/skills/", import.meta.url).pathname);
  const registry = new SessionRegistry(options.registry);

  const resolveModel = async (provider?: string, modelId?: string): Promise<Model<any>> => {
    if (provider && modelId) {
      const model = models.getModel(provider, modelId);
      if (model) return model;
    }
    const available = await models.getAvailable(provider);
    const model = available[0];
    if (!model) throw new HttpError(400, `没有可用模型${provider ? `（${provider}）` : ""}；先在 keys.json 里配好 key`);
    return model;
  };

  const app = createApp({
    ...options,
    registry,
    models,
    skills,
    resolveModel,
    // 没构建过前端（web/dist 不存在）就不注册静态路由，API 照常工作
    webDist: options.webDist ?? WEB_DIST,
  });
  const server = serve({ fetch: app.fetch, port: options.port ?? 30140, hostname: options.hostname ?? "127.0.0.1" });
  return { app, server, registry, models, close: () => registry.closeAll() };
};
