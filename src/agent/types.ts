/**
 * L0 类型：整个系统的契约就是 pi 的类型，这里只做三件事——
 * 声明合并加三种自定义消息、给 convertToLlm 一个实现、把 pi 的类型再导出给 src/agent/ 内部用。
 *
 * 耦合点（升级 pi 时先看这里）：`CustomAgentMessages` 的接口名与合并方式。
 */
import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
  AgentToolResult,
} from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  StopReason,
  TextContent,
  ToolResultMessage,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";

export type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentContext,
  AgentEvent,
  AgentMessage,
  AgentState,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  AgentTurnContext,
  BeforeToolCallContext,
  BeforeToolCallResult,
  FinishTurn,
  PrepareNextTurnContext,
  StreamFn,
  ThinkingLevel,
} from "@earendil-works/pi-agent-core";
export type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  CacheRetention,
  ClientIdentity,
  Credential,
  CredentialStore,
  FetchFunction,
  ImageContent,
  Message,
  Model,
  Models,
  MutableModels,
  Provider,
  ProviderHeaders,
  RetryPolicy,
  SimpleStreamOptions,
  StopReason,
  SystemMessage,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  TranscriptContext,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";

/** 只给 UI / 审计，不进模型。 */
export interface NoteMessage {
  role: "note";
  text: string;
  /** workflow-design §9：UI 动作与阶段迁移审计 */
  meta?: unknown;
  timestamp: number;
}

/**
 * 压缩摘要，进模型（映射成 user 消息）。
 *
 * `keepTail` 是对 agent-design-v1 §11.1 的一处补全：摘要永远追加在 transcript 尾部，
 * 视图要保留"切点之后的最近消息"就必须知道保留几条；只靠 `covers` 的 seq 视图拿不到位置。
 * 0 表示只保留 system + 摘要本身。
 */
export interface SummaryMessage {
  role: "summary";
  text: string;
  covers: { fromSeq: number; toSeq: number };
  /** 视图里保留在摘要之前的最近消息条数（切点落在一条 user 消息上） */
  keepTail: number;
  timestamp: number;
}

/** 每轮注入的易变状态，**不落盘**。 */
export interface ProjectStateMessage {
  role: "projectState";
  text: string;
  timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages {
    note: NoteMessage;
    summary: SummaryMessage;
    projectState: ProjectStateMessage;
  }
}

export type CustomMessage = NoteMessage | SummaryMessage | ProjectStateMessage;

export const noteMessage = (text: string, meta?: unknown, timestamp = Date.now()): NoteMessage => ({
  role: "note",
  text,
  ...(meta === undefined ? {} : { meta }),
  timestamp,
});

export const summaryMessage = (
  text: string,
  covers: { fromSeq: number; toSeq: number },
  keepTail: number,
  timestamp = Date.now(),
): SummaryMessage => ({ role: "summary", text, covers, keepTail, timestamp });

export const projectStateMessage = (text: string, timestamp = Date.now()): ProjectStateMessage => ({
  role: "projectState",
  text,
  timestamp,
});

export const isCustomMessage = (message: AgentMessage): message is CustomMessage =>
  message.role === "note" || message.role === "summary" || message.role === "projectState";

export const isLlmMessage = (message: AgentMessage): message is Message =>
  message.role === "system" ||
  message.role === "user" ||
  message.role === "assistant" ||
  message.role === "toolResult";

/**
 * AgentMessage[] → Message[]。
 *
 * 契约：**不得抛错**，失败返回安全兜底（原数组里的 LLM 消息）。
 * 抛错会中断低层循环、事件序列不完整。
 */
export const convertToLlm = (messages: AgentMessage[]): Message[] => {
  try {
    const out: Message[] = [];
    for (const message of messages) {
      switch (message.role) {
        case "note":
          break;
        case "summary":
          out.push({
            role: "user",
            content: `<conversation_summary>\n${message.text}\n</conversation_summary>`,
            timestamp: message.timestamp,
          } satisfies UserMessage);
          break;
        case "projectState":
          out.push({ role: "user", content: message.text, timestamp: message.timestamp } satisfies UserMessage);
          break;
        default:
          out.push(message);
      }
    }
    return out;
  } catch {
    return messages.filter(isLlmMessage);
  }
};

/** 一条消息的文本内容（给摘要、给 UI、给测试用）。 */
export const messageText = (message: AgentMessage | Message): string => {
  if (message.role === "note" || message.role === "summary" || message.role === "projectState") {
    return message.text;
  }
  if (message.role === "system") {
    return typeof message.content === "string" ? message.content : message.content.map((c) => c.text).join("");
  }
  if (message.role === "user") {
    return typeof message.content === "string" ? message.content : contentText(message.content);
  }
  if (message.role === "assistant") {
    return message.content
      .map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "thinking") return block.thinking;
        return `${block.name}(${JSON.stringify(block.arguments)})`;
      })
      .join("\n");
  }
  return contentText(message.content);
};

const contentText = (content: (TextContent | ImageContent)[]): string =>
  content
    .map((block) => (block.type === "text" ? block.text : `[image:${block.mimeType}:${block.data.length}]`))
    .join("\n");

/** run 级汇总：一次 run 里所有 assistant 消息的 usage / cost。 */
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

export const emptyUsageTotals = (): UsageTotals => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  costUsd: 0,
});

export const addUsage = (totals: UsageTotals, usage: Usage): UsageTotals => ({
  input: totals.input + usage.input,
  output: totals.output + usage.output,
  cacheRead: totals.cacheRead + usage.cacheRead,
  cacheWrite: totals.cacheWrite + usage.cacheWrite,
  totalTokens: totals.totalTokens + usage.totalTokens,
  costUsd: totals.costUsd + usage.cost.total,
});

export type { AgentEvent as PiAgentEvent };
export type ToolContent = TextContent | ImageContent;
export type { AssistantMessage as PiAssistantMessage, StopReason as PiStopReason, ToolResultMessage as PiToolResultMessage };
export type AgentToolList = AgentTool<any>[];
export type { AgentToolResult as PiAgentToolResult };
