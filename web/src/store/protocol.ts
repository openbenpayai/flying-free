/**
 * 前端侧的会话协议类型：与 `src/agent/events.ts`、`src/agent/types.ts` 一一对应。
 *
 * 刻意不 import 服务端的类型——前端是独立 bundle，跨 tsconfig 引用会把 Node 类型带进来。
 * 升级协议时两边一起改（服务端是权威）。
 */

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface TextContent {
  type: "text";
  text: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  redacted?: boolean;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type AssistantBlock = TextContent | ThinkingContent | ToolCall;

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantBlock[];
  model: string;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  details?: unknown;
  isError: boolean;
  timestamp: number;
}

export interface SystemMessage {
  role: "system";
  content: string | TextContent[];
  sections?: Record<string, string | null>;
  timestamp: number;
}

/** 只给 UI / 审计，不进模型。 */
export interface NoteMessage {
  role: "note";
  text: string;
  meta?: unknown;
  timestamp: number;
}

/** 压缩摘要，进模型（映射成 user 消息）。 */
export interface SummaryMessage {
  role: "summary";
  text: string;
  covers: { fromSeq: number; toSeq: number };
  keepTail: number;
  timestamp: number;
}

/** 每轮注入的易变状态，不落盘。 */
export interface ProjectStateMessage {
  role: "projectState";
  text: string;
  timestamp: number;
}

export type AgentMessage =
  | SystemMessage
  | UserMessage
  | AssistantMessage
  | ToolResultMessage
  | NoteMessage
  | SummaryMessage
  | ProjectStateMessage;

export interface ChoiceOptionView {
  id: string;
  label: string;
  detail?: string;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

/** 我们的 SSE 协议载荷（`src/agent/events.ts` 的 `SessionEvent`）。 */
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
  | {
      type: "choice_requested";
      toolCallId: string;
      question: string;
      allowMultiple: boolean;
      options: ChoiceOptionView[];
    }
  | { type: "choice_resolved"; toolCallId: string }
  | { type: "skill_loaded"; name: string; hash: string; via: "read_skill" | "gate" }
  | { type: "retry_scheduled"; attempt: number; delayMs: number; errorMessage: string }
  | { type: "retry_started"; attempt: number }
  | { type: "error"; code: string; message: string };

export interface SessionEventEnvelope {
  id: number;
  sessionId: string;
  ts: number;
  event: SessionEvent;
}

export interface SessionSnapshot {
  id: string;
  revision: number;
  running: boolean;
  messages: AgentMessage[];
  pendingChoices: string[];
}

export interface CreatedSession {
  id: string;
  projectId: string;
  projectDir: string;
  model: string;
  revision: number;
}

/* ───────── 五个阶段（workflow-design-v0 §2）───────── */

export const STAGES = [
  { key: "brief", label: "需求", tab: "stage" },
  { key: "research", label: "资料", tab: "research" },
  { key: "directions", label: "选稿", tab: "drafts" },
  { key: "revise", label: "预览", tab: "stage" },
  { key: "deliver", label: "导出", tab: "stage" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];
export type PanelTab = "stage" | "research" | "drafts" | "files";

export const stageIndex = (stage: string | undefined): number => {
  const index = STAGES.findIndex((candidate) => candidate.key === stage);
  return index;
};
