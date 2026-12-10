/**
 * 事件：pi 的 10 种事件 → 我们的 SSE 协议载荷；自定义事件走同一个总线。
 *
 * 耦合点（升级 pi 时先看这里）：`AgentEvent` 的事件种类与字段、`message_update.assistantMessageEvent` 的形状。
 */
import type { AgentEvent, AgentMessage, StopReason } from "./types.ts";
import type { UsageTotals } from "./types.ts";

export interface ChoiceOptionView {
  id: string;
  label: string;
  detail?: string;
  /** 选中后由服务端执行的阶段动作（白名单见 `studio/workflow.ts` 的 `CHOICE_ACTIONS`）；只给前端做提示 */
  action?: string;
}

/** 我们的 SSE 协议载荷（agent-design-v1 §12.1）。 */
export type SessionEvent =
  | { type: "run_start"; sessionId: string; model: string }
  | { type: "turn_start"; turn: number }
  | { type: "message_start"; role: string }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "tool_call_start"; contentIndex: number }
  | { type: "tool_call_delta"; contentIndex: number; delta: string }
  | { type: "message_end"; message: AgentMessage; seq: number }
  | { type: "tool_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_update"; toolCallId: string; partialResult: unknown }
  | {
      type: "tool_end";
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
      durationMs?: number;
    }
  | { type: "turn_end"; turn: number }
  | { type: "run_end"; stopReason: StopReason; usage: UsageTotals }
  | { type: "summary"; covers: { fromSeq: number; toSeq: number }; keepTail: number }
  | { type: "stage_changed"; stage: string }
  /** 会话换了模型（设置 › 模型 / 输入台模型选择）。 */
  | { type: "model_changed"; provider: string; model: string }
  /**
   * 项目目录里的文件变了（write_file / edit_file 之后）。前端据此重拉项目快照，
   * 右侧面板不需要自己轮询磁盘。
   */
  | { type: "project_changed" }
  | {
      type: "choice_requested";
      toolCallId: string;
      question: string;
      allowMultiple: boolean;
      options: ChoiceOptionView[];
    }
  | { type: "choice_resolved"; toolCallId: string }
  /** 子代理（spawn_subagents）：每个子任务一对事件；子 transcript 不进主流，落在 sub/<toolCallId>-<index>.jsonl */
  | { type: "subagent_start"; parentToolCallId: string; index: number; label: string }
  | {
      type: "subagent_end";
      parentToolCallId: string;
      index: number;
      label: string;
      ok: boolean;
      durationMs: number;
      error?: string;
    }
  /** 导出 job（UI 的「导出成片」与模型的 render_video 共用同一条管线） */
  | { type: "export_progress"; phase: string; done: number; total: number; text: string }
  | {
      type: "export_done";
      mp4: string;
      width: number;
      height: number;
      fps: number;
      durationMs: number;
      totalFrames: number;
      bytes: number;
      warnings: string[];
    }
  | { type: "export_error"; message: string }
  | { type: "skill_loaded"; name: string; hash: string; via: "read_skill" | "gate" }
  | { type: "retry_scheduled"; attempt: number; delayMs: number; errorMessage: string }
  | { type: "retry_started"; attempt: number }
  | { type: "error"; code: string; message: string };

export interface SessionEventEnvelope {
  /** 单调递增，做 `Last-Event-ID` 续传 */
  id: number;
  sessionId: string;
  ts: number;
  event: SessionEvent;
}

export type SessionEventListener = (envelope: SessionEventEnvelope) => void;

export interface EventContext {
  sessionId: string;
  model: string;
  /** 当前 turn 序号（session 维护） */
  turn: number;
}

/**
 * pi 事件 → 我们的协议。`message_end` 由 Session 自己发（要先落盘再推，且要带 seq），
 * `agent_end` 由 Session 自己发（要汇总 usage / cost），所以这里返回 undefined。
 */
export const toSessionEvent = (event: AgentEvent, ctx: EventContext): SessionEvent | undefined => {
  switch (event.type) {
    case "agent_start":
      return { type: "run_start", sessionId: ctx.sessionId, model: ctx.model };
    case "turn_start":
      return { type: "turn_start", turn: ctx.turn };
    case "turn_end":
      return { type: "turn_end", turn: ctx.turn };
    case "message_start":
      return { type: "message_start", role: event.message.role };
    case "message_update": {
      const inner = event.assistantMessageEvent;
      switch (inner.type) {
        case "text_delta":
          return { type: "text_delta", contentIndex: inner.contentIndex, delta: inner.delta };
        case "thinking_delta":
          return { type: "thinking_delta", contentIndex: inner.contentIndex, delta: inner.delta };
        case "toolcall_start":
          return { type: "tool_call_start", contentIndex: inner.contentIndex };
        case "toolcall_delta":
          return { type: "tool_call_delta", contentIndex: inner.contentIndex, delta: inner.delta };
        default:
          // start / *_end 的权威内容在 message_end 里；`partial` 是共享的"至今为止"对象，不要缓存
          return undefined;
      }
    }
    case "tool_execution_start":
      return { type: "tool_start", toolCallId: event.toolCallId, toolName: event.toolName, args: event.args };
    case "tool_execution_update":
      return { type: "tool_update", toolCallId: event.toolCallId, partialResult: event.partialResult };
    case "tool_execution_end":
      return {
        type: "tool_end",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        result: event.result,
        isError: event.isError,
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
      };
    case "message_end":
    case "agent_end":
      return undefined;
  }
};

/**
 * 会话事件总线：单调 id + 环形缓冲，重连时按 `Last-Event-ID` 续传；
 * 缓冲不够时告诉调用方要发 `reset`（从 JSONL 重建）。
 */
export class SessionBus {
  private readonly listeners = new Set<SessionEventListener>();
  private readonly buffer: SessionEventEnvelope[] = [];
  private nextId = 1;
  private readonly sessionId: string;
  private readonly capacity: number;

  constructor(sessionId: string, capacity = 2000) {
    this.sessionId = sessionId;
    this.capacity = capacity;
  }

  publish(event: SessionEvent): SessionEventEnvelope {
    const envelope: SessionEventEnvelope = { id: this.nextId++, sessionId: this.sessionId, ts: Date.now(), event };
    this.buffer.push(envelope);
    if (this.buffer.length > this.capacity) this.buffer.splice(0, this.buffer.length - this.capacity);
    for (const listener of this.listeners) {
      try {
        listener(envelope);
      } catch {
        // 订阅者自己的问题不能影响 run
      }
    }
    return envelope;
  }

  subscribe(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `afterId` 之后的缓冲事件；`reset` 为 true 表示有缺口，调用方必须从 JSONL 重建。 */
  replay(afterId: number): { events: SessionEventEnvelope[]; reset: boolean } {
    const oldest = this.buffer[0];
    if (afterId >= this.nextId - 1) return { events: [], reset: false };
    if (!oldest || afterId < oldest.id - 1) return { events: [], reset: true };
    return { events: this.buffer.filter((envelope) => envelope.id > afterId), reset: false };
  }

  get lastId(): number {
    return this.nextId - 1;
  }
}
