/**
 * 压缩：只改"发给模型的视图"，不改 transcript（agent-design-v1 §11）。
 * 摘要是**一条消息**（自定义角色），视图是纯函数；磁盘仍然只追加。
 */
import { retryAssistantCall } from "@earendil-works/pi-ai";
import { projectStateMessage } from "./types.ts";
import type {
  AgentMessage,
  Api,
  AssistantMessage,
  Model,
  Models,
  RetryPolicy,
  SummaryMessage,
} from "./types.ts";

/** 上一轮用量超过窗口的这个比例就在下一轮开始前压缩。 */
export const COMPACT_THRESHOLD = 0.8;
/** 压缩后保留的最近消息约占窗口的这个比例。 */
export const KEEP_RATIO = 0.5;

const isConversation = (message: AgentMessage): boolean =>
  message.role !== "system" && message.role !== "projectState";

const conversationOf = (messages: readonly AgentMessage[]): AgentMessage[] => messages.filter(isConversation);

const lastSummaryIndex = (messages: readonly AgentMessage[]): number => {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "summary") return index;
  }
  return -1;
};

export const estimateTokens = (messages: readonly AgentMessage[]): number => {
  let chars = 0;
  for (const message of messages) chars += JSON.stringify(message)?.length ?? 0;
  return Math.ceil(chars / 4);
};

/** 上一轮实际占用窗口的 token：输入 + 缓存读。 */
export const contextUsed = (message: AssistantMessage): number => message.usage.input + message.usage.cacheRead;

export const shouldCompact = (options: {
  messages: readonly AgentMessage[];
  contextWindow: number;
  lastAssistant?: AssistantMessage;
}): boolean => {
  if (options.contextWindow <= 0) return false;
  const used = options.lastAssistant ? contextUsed(options.lastAssistant) : 0;
  const tokens = used > 0 ? used : estimateTokens(options.messages);
  return tokens > COMPACT_THRESHOLD * options.contextWindow;
};

/**
 * 保留区：切点必须落在一条 `user` 消息上，这样 toolCall 与它的 toolResult 永远在切点同一侧。
 * 返回"摘要之前要保留的最近消息条数"。
 *
 * 规则：候选切点是摘要位置之前、索引 ≥ 1 的 user 消息（索引 0 之后必须留点东西给摘要，
 * 否则压缩没有产出）。取"保留区不超预算"里最早的那个；全都超预算就只保留最后一个 user 回合。
 * 没有候选切点（对话里只有一条 user 消息）时返回 0：全部进摘要。
 */
export const chooseKeepTail = (
  conversation: readonly AgentMessage[],
  summaryIndex: number,
  contextWindow: number,
): number => {
  const budget = KEEP_RATIO * contextWindow;
  const boundaries: number[] = [];
  for (let index = 1; index < summaryIndex; index++) {
    if (conversation[index]?.role === "user") boundaries.push(index);
  }
  if (boundaries.length === 0) return 0;
  for (let cursor = boundaries.length - 1; cursor >= 0; cursor--) {
    const index = boundaries[cursor] as number;
    if (estimateTokens(conversation.slice(index, summaryIndex)) <= budget) return summaryIndex - index;
  }
  return summaryIndex - (boundaries[boundaries.length - 1] as number);
};

export interface SummaryPlan {
  /** 要写进摘要的消息（不含保留区） */
  toSummarize: AgentMessage[];
  /** 视图里保留在摘要之前的最近消息条数 */
  keepTail: number;
}

/** 决定"摘要什么、保留什么"。没有可摘要的内容时返回 undefined。 */
export const planSummary = (messages: readonly AgentMessage[], contextWindow: number): SummaryPlan | undefined => {
  const conversation = conversationOf(messages);
  const keepTail = chooseKeepTail(conversation, conversation.length, contextWindow);
  const toSummarize = conversation.slice(0, conversation.length - keepTail);
  if (toSummarize.length === 0) return undefined;
  return { toSummarize, keepTail };
};

/**
 * 视图：system 消息全留（prompt / 工具声明 / 阶段 section 都在里面），
 * 最新摘要 + 它之前的保留区 + 它之后的消息留下，旧的 `projectState` 清掉、新的追加在最后。
 * 旧摘要自动失效（只认最新一条）。
 */
export const buildView = (messages: readonly AgentMessage[], projectState?: string): AgentMessage[] => {
  const systems = messages.filter((message) => message.role === "system");
  const conversation = conversationOf(messages);
  const summaryIndex = lastSummaryIndex(conversation);
  const summary = summaryIndex >= 0 ? [conversation[summaryIndex] as SummaryMessage] : [];
  const keepTail = summaryIndex >= 0 ? (conversation[summaryIndex] as SummaryMessage).keepTail : 0;
  const tail =
    summaryIndex >= 0
      ? conversation.slice(Math.max(0, summaryIndex - keepTail), summaryIndex).filter((m) => m.role !== "summary")
      : [];
  const after = (summaryIndex >= 0 ? conversation.slice(summaryIndex + 1) : conversation).filter(
    (m) => m.role !== "summary",
  );
  const view: AgentMessage[] = [...systems, ...summary, ...tail, ...after];
  if (projectState !== undefined) view.push(projectStateMessage(projectState));
  return view;
};

export const SUMMARY_PROMPT = [
  "你在给一次长对话写交接摘要，读者是接手继续干活的同一个 agent。",
  "只写下面五段，不写别的：",
  "1. 任务目标：用户要做什么。",
  "2. 已完成：已经做掉的事。",
  "3. 关键决策与约束：定下来的做法、用户的偏好、不能违反的限制。",
  "4. 产出物：已经生成的文件路径与标识符。",
  "5. 当前状态与待办：停在哪里、下一步是什么。",
  "规则：不编造；路径、文件名、标识符原样保留；不超过 1500 字。",
].join("\n");

export const renderForSummary = (messages: readonly AgentMessage[]): string => {
  const lines: string[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "user":
        lines.push(`[user] ${textOf(message.content)}`);
        break;
      case "assistant":
        lines.push(
          `[assistant] ${message.content
            .map((block) =>
              block.type === "text"
                ? block.text
                : block.type === "thinking"
                  ? ""
                  : `${block.name}(${JSON.stringify(block.arguments)})`,
            )
            .filter(Boolean)
            .join(" ")}`,
        );
        break;
      case "toolResult":
        lines.push(`[toolResult ${message.toolName}${message.isError ? " error" : ""}] ${textOf(message.content)}`);
        break;
      case "summary":
        lines.push(`[earlier summary] ${message.text}`);
        break;
      case "note":
        lines.push(`[note] ${message.text}`);
        break;
      default:
        break;
    }
  }
  return lines.join("\n\n");
};

const textOf = (content: string | { type: string; text?: string }[]): string => {
  if (typeof content === "string") return content;
  return content
    .map((block) => (block.type === "text" ? (block.text ?? "") : `[${block.type}]`))
    .join(" ");
};

export interface SummarizeDeps {
  models: Models;
  /** 摘要模型：取便宜的那个 */
  model: Model<Api>;
  policy?: RetryPolicy;
}

/** 非流式摘要调用 + pi-ai 的重试。失败抛错，由调用方决定要不要发 error 事件。 */
export const summarize = async (
  deps: SummarizeDeps,
  messages: readonly AgentMessage[],
  signal?: AbortSignal,
): Promise<string> => {
  const response = await retryAssistantCall(
    async () =>
      deps.models.completeSimple(deps.model, {
        systemPrompt: SUMMARY_PROMPT,
        messages: [{ role: "user", content: renderForSummary(messages), timestamp: Date.now() }],
      }),
    deps.policy ?? { enabled: true, maxRetries: 2, baseDelayMs: 1000 },
    signal,
  );
  if (response.stopReason === "error" || response.stopReason === "aborted") {
    throw new Error(response.errorMessage ?? "摘要调用失败");
  }
  const text = response.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
  if (!text) throw new Error("摘要为空");
  return text;
};
