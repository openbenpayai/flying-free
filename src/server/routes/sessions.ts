/**
 * 会话：新建 / 接回、transcript 快照、发消息、中止、选择卡、阶段动作、事件流（SSE）。
 *
 * 事件流 `GET /api/sessions/:id/events`：`data: {id, sessionId, ts, event}`，`id:` 行给 Last-Event-ID；
 * 断线重连从缓冲续传，缓冲有缺口就发 `reset`（前端从 JSONL 重建）。
 * `tool_update` 服务端合并 150ms、背压丢中间态；heartbeat 30s。
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { streamSSE } from "hono/streaming";
import type { Hono } from "hono";
import type { SessionEventEnvelope } from "../../agent/events.ts";
import type { Session } from "../../agent/session.ts";
import type { Models } from "../../agent/types.ts";
import { WorkflowError, parseChoiceAction, type Workflow, type WorkflowAction } from "../../studio/workflow.ts";
import type { CreatedSession, SessionSnapshot } from "../api-types.ts";
import type { RouteContext } from "../context.ts";
import { errorResponse, json } from "../http.ts";
import {
  ensureProject,
  isProjectId,
  isSessionId,
  latestConversationSession,
  projectDirOf,
  projectSessionsDir,
  projectStateOf,
  selectDraft,
  sessionFileOf,
} from "../project.ts";
import { HttpError } from "../registry.ts";
import { readAppKeys } from "../settings.ts";
import type { WorkflowHub } from "../workflow-hub.ts";

const HEARTBEAT_MS = 30_000;
const TOOL_UPDATE_COALESCE_MS = 150;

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

/** 两个动作是不是"同一个决定"（选稿要比草稿 id）。 */
const sameChoiceAction = (left: WorkflowAction, right: WorkflowAction): boolean => {
  if (left.type !== right.type) return false;
  if (left.type === "select_draft" && right.type === "select_draft") return left.draftId === right.draftId;
  return true;
};

/**
 * 挂起的选择卡里，哪些选项和这个动作是"同一个决定"。
 *
 * 选稿有两个入口：对话里的 `ask_choice` 卡、右侧选稿面板。面板把动作做完之后，
 * 模型仍然在等那张卡——用户再点就是 409，而 agent 一直卡在等待里。
 * 所以面板动作要先看有没有等价的卡：有就把它当成"用户选了那个选项"解掉。
 */
const matchingChoices = (session: Session, action: WorkflowAction): Array<{ toolCallId: string; optionId: string }> => {
  const hits: Array<{ toolCallId: string; optionId: string }> = [];
  for (const toolCallId of session.choices.pendingIds()) {
    const pending = session.choices.requestOf(toolCallId);
    if (!pending) continue;
    const option = pending.options.find((candidate) => {
      const parsed = parseChoiceAction(candidate.action);
      return parsed !== undefined && sameChoiceAction(parsed, action);
    });
    if (option) hits.push({ toolCallId, optionId: option.id });
  }
  return hits;
};

export const registerSessions = (app: Hono, ctx: RouteContext, hub: WorkflowHub): void => {
  const { registry, models, skills, projectsRoot, settingsStore, syncEndpoints, resolveModel, appKeysFile } = ctx;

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
        await hub.attachOnce(live, live.projectDir);
        return json({
          id: live.sessionId,
          projectId: live.projectId,
          projectDir: live.projectDir,
          workCwd: settings.workCwd,
          model: live.model.id,
          provider: live.model.provider,
          revision: live.revision,
          resumed,
        } satisfies CreatedSession);
      }

      const provider = body.provider ?? settings.defaultModel?.provider;
      const modelId = body.model ?? settings.defaultModel?.model;
      const model = await resolveModel(provider, modelId);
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
          maxTurns: settings.maxTurns,
          appKeys: () => readAppKeys(appKeysFile),
          projectState: () => projectStateOf(dir),
          guard: { canCall: (tool) => lazy.workflow?.canCall(tool) },
        });
        lazy.workflow = (await hub.attachOnce(session, dir)).workflow;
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
      } satisfies CreatedSession);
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
        messages: [...session.messages],
        pendingChoices: session.choices.pendingIds(),
      } satisfies SessionSnapshot);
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
      const pending = session.choices.requestOf(toolCallId);
      // 已经结束的选择按幂等处理：另一个入口（选稿面板）可能刚把这个决定做掉并解掉了这张卡
      if (!pending) return json({ ok: true, alreadyResolved: true });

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
            await hub.runChoiceAction(session, action, `choice:${toolCallId}`);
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

  /** UI 触发的阶段动作：校验 → 迁移 → 落 note → 把"用户做了什么"交给模型。 */
  const runWorkflowAction = async (session: Session, action: WorkflowAction): Promise<Response> => {
    const binding = hub.bindingOf(session);
    if (!binding) return json({ error: "会话没有挂接阶段状态机" }, 500);
    // 同一张卡也在等这个决定：由卡来告诉模型（工具结果里就有），不再补一条 user 消息
    const waiting = matchingChoices(session, action);
    try {
      const result = await binding.runAction(action, {
        ...(waiting.length > 0 ? { silent: true } : {}),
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
      for (const { toolCallId, optionId } of waiting) session.choices.resolve(toolCallId, { selectedIds: [optionId] });
      return json({ ok: true, stage: result.stage, transition: result.transition });
    } catch (error) {
      if (error instanceof WorkflowError) return json({ error: error.message }, error.status as 400);
      return errorResponse(error);
    }
  };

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
          try {
            const result = await hub.startExport(session, {
              ...(typeof body.canvas === "string" ? { canvas: body.canvas } : {}),
            });
            return json({ ok: true, jobId: result.jobId, stage: result.stage });
          } catch (error) {
            if (error instanceof WorkflowError) return json({ error: error.message }, error.status as 400);
            return errorResponse(error);
          }
        }
        case "cancel_export":
          return hub.cancelExport(session.sessionId) ? json({ ok: true }) : json({ error: "没有正在进行的导出" }, 409);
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
};
