/**
 * 事件 → 视图状态。纯函数，不碰网络、不碰 DOM。
 *
 * 幂等与聚合（front-design-v0 §6）：
 * - 按 `seq`（信封 id）幂等：重复事件直接丢弃；
 * - 工具事件按 `toolCallId` 聚合到一张卡片；
 * - `message_end` 是权威内容，delta 只是流式预览。
 */
import type {
  AgentMessage,
  ChoiceOptionView,
  SessionEvent,
  SessionEventEnvelope,
  ToolResultMessage,
} from "./protocol.ts";

export type ToolState = "queued" | "running" | "done" | "error";

/** spawn_subagents 的一个子任务（子任务条的一行）。 */
export interface Subtask {
  index: number;
  label: string;
  state: "running" | "done" | "error";
  startedAt: number;
  durationMs?: number;
  error?: string;
}

export interface ToolCard {
  toolCallId: string;
  toolName: string;
  args: unknown;
  state: ToolState;
  /** 流式参数文本（未封口前只显示"正在写…"） */
  argsText: string;
  partial?: unknown;
  result?: unknown;
  isError?: boolean;
  durationMs?: number;
  startedAt: number;
  endedAt?: number;
  /** 仅 spawn_subagents：按 index 排好的子任务 */
  subtasks?: Subtask[];
}

export interface ChoiceCard {
  toolCallId: string;
  question: string;
  allowMultiple: boolean;
  options: ChoiceOptionView[];
  /** 已提交，等待服务端确认 */
  submitting?: boolean;
  resolved: boolean;
  /** 用户提交的选择（用于回显） */
  selectedIds?: string[];
  cancelled?: boolean;
}

export interface AssistantBlockView {
  kind: "text" | "thinking";
  text: string;
}

export interface ChatItem {
  key: string;
  kind: "user" | "assistant" | "tool" | "choice" | "note" | "summary" | "system";
  /** assistant：正文与思考块 */
  blocks?: AssistantBlockView[];
  /** user / note / summary / system 的纯文本 */
  text?: string;
  /** 关联的工具卡片 / 选择卡 */
  toolCallId?: string;
  /** message_end 封口后的权威消息 */
  message?: AgentMessage;
  seq?: number;
  /** 乐观发送：还没拿到服务端确认 */
  pending?: boolean;
  failed?: boolean;
  timestamp?: number;
}

export interface SessionViewState {
  items: ChatItem[];
  tools: Record<string, ToolCard>;
  choices: Record<string, ChoiceCard>;
  /** 当前正在流式的那条 assistant item（没有则为 null） */
  streamingKey: string | null;
  /** 流式块：contentIndex → 块 */
  streamingBlocks: Record<number, AssistantBlockView>;
  /** 流式工具参数文本（未封口前不显示半截 JSON，只用长度判断"正在写…"） */
  streamingArgsText: string;
  running: boolean;
  /** run 开始时间（用于"正在生成 · 12s"） */
  runStartedAt: number | null;
  model: string | null;
  stopReason: string | null;
  stage: string | undefined;
  lastError: { code: string; message: string } | null;
  retry: { attempt: number; delayMs: number; message: string } | null;
  skills: { name: string; hash: string; via: string }[];
  usage: { totalTokens: number; costUsd: number } | null;
  /** 已处理的最大信封 id */
  lastSeq: number;
  /** 压缩提示：最早一条 */
  summary: { fromSeq: number; toSeq: number; keepTail: number } | null;
  /** 项目目录变了（`project_changed` / run 结束 / 阶段变了）：外层据此重拉项目快照 */
  projectVersion: number;
  /** 导出 job 进行中的进度（没有在导出则为 null） */
  exportJob: { phase: string; done: number; total: number; text: string } | null;
  /** 最近一次导出成功的实测规格 */
  exportResult: {
    mp4: string;
    width: number;
    height: number;
    fps: number;
    durationMs: number;
    totalFrames: number;
    bytes: number;
    warnings: string[];
  } | null;
  exportError: string | null;
}

export const initialViewState = (): SessionViewState => ({
  items: [],
  tools: {},
  choices: {},
  streamingKey: null,
  streamingBlocks: {},
  streamingArgsText: "",
  running: false,
  runStartedAt: null,
  model: null,
  stopReason: null,
  stage: undefined,
  lastError: null,
  retry: null,
  skills: [],
  usage: null,
  lastSeq: 0,
  summary: null,
  projectVersion: 0,
  exportJob: null,
  exportResult: null,
  exportError: null,
});

const textOf = (message: AgentMessage): string => {
  if (message.role === "note" || message.role === "summary" || message.role === "projectState") {
    return message.text;
  }
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content
      : message.content.map((block) => (block.type === "text" ? block.text : "[图片]")).join("\n");
  }
  if (message.role === "assistant") {
    return message.content
      .filter((block) => block.type === "text")
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");
  }
  if (message.role === "toolResult") {
    return message.content.map((block) => (block.type === "text" ? block.text : "[图片]")).join("\n");
  }
  return typeof message.content === "string" ? message.content : "";
};

/** 把权威的 assistant 消息拆成正文 / 思考块（保持 contentIndex 顺序）。 */
const blocksOf = (message: AgentMessage): AssistantBlockView[] => {
  if (message.role !== "assistant") return [];
  const blocks: AssistantBlockView[] = [];
  for (const block of message.content) {
    if (block.type === "text" && block.text) blocks.push({ kind: "text", text: block.text });
    else if (block.type === "thinking" && block.thinking) blocks.push({ kind: "thinking", text: block.thinking });
  }
  return blocks;
};

const toolResultText = (result: unknown): string => {
  const message = result as ToolResultMessage | undefined;
  if (!message || !Array.isArray(message.content)) return "";
  return message.content.map((block) => (block.type === "text" ? block.text : "[图片]")).join("\n");
};

/** 工具结果里的 `details`（fs 工具的 diff / 行数等）。 */
export const toolDetails = (result: unknown): Record<string, unknown> | undefined => {
  const message = result as ToolResultMessage | undefined;
  const details = message?.details;
  return details && typeof details === "object" ? (details as Record<string, unknown>) : undefined;
};

export const toolResultSummary = toolResultText;

/** 生成一个稳定的 item key。 */
let localCounter = 0;
const nextKey = (prefix: string): string => `${prefix}-${++localCounter}`;

/** 按 index 幂等地写入一个子任务（重放 / 乱序到达都不会重复）。 */
const setSubtask = (list: Subtask[] | undefined, task: Subtask): Subtask[] =>
  [...(list ?? []).filter((item) => item.index !== task.index), task].sort((a, b) => a.index - b.index);

const upsertTool = (
  state: SessionViewState,
  toolCallId: string,
  patch: (card: ToolCard) => ToolCard,
): SessionViewState => {
  const existing = state.tools[toolCallId];
  const card: ToolCard = existing ?? {
    toolCallId,
    toolName: "",
    args: undefined,
    state: "queued",
    argsText: "",
    startedAt: Date.now(),
  };
  const next = patch(card);
  const tools = { ...state.tools, [toolCallId]: next };
  const hasItem = state.items.some((item) => item.kind === "tool" && item.toolCallId === toolCallId);
  const items = hasItem
    ? state.items
    : [...state.items, { key: `tool-${toolCallId}`, kind: "tool" as const, toolCallId }];
  return { ...state, tools, items };
};

const upsertChoice = (
  state: SessionViewState,
  toolCallId: string,
  patch: (card: ChoiceCard) => ChoiceCard,
): SessionViewState => {
  const existing = state.choices[toolCallId];
  if (!existing) return state;
  return { ...state, choices: { ...state.choices, [toolCallId]: patch(existing) } };
};

/** 封口当前流式 assistant item（run 结束 / 出错时用）。 */
const sealStreaming = (state: SessionViewState): SessionViewState => {
  if (!state.streamingKey) return state;
  return { ...state, streamingKey: null, streamingBlocks: {}, streamingArgsText: "" };
};

export const applyEvent = (state: SessionViewState, envelope: SessionEventEnvelope): SessionViewState => {
  // seq 幂等：重复 / 乱序的旧事件直接丢
  if (envelope.id <= state.lastSeq) return state;
  const event: SessionEvent = envelope.event;
  let next: SessionViewState = { ...state, lastSeq: envelope.id };

  switch (event.type) {
    case "run_start":
      next.running = true;
      next.runStartedAt = envelope.ts;
      next.model = event.model;
      next.stopReason = null;
      next.lastError = null;
      next.retry = null;
      return next;

    case "run_end":
      next.running = false;
      next.runStartedAt = null;
      next.stopReason = event.stopReason;
      next.usage = { totalTokens: event.usage.totalTokens, costUsd: event.usage.costUsd };
      next.streamingKey = null;
      next.streamingBlocks = {};
      next.streamingArgsText = "";
      // run 收尾时 agent 可能刚写完最后一个文件：再要一次项目快照（service 侧合并成一次拉取）
      next.projectVersion += 1;
      // 收尾时把还在排队的工具标成结束（abort 会留下没有 tool_end 的卡片）
      for (const [id, card] of Object.entries(next.tools)) {
        if (card.state === "queued" || card.state === "running") {
          next.tools = { ...next.tools, [id]: { ...card, state: "error", isError: true, endedAt: envelope.ts } };
        }
      }
      // 挂起的选择也一并收掉：abort 时服务端只把 pending 删掉，不发 choice_resolved
      for (const [id, card] of Object.entries(next.choices)) {
        if (!card.resolved) {
          next.choices = { ...next.choices, [id]: { ...card, resolved: true, submitting: false, cancelled: true } };
        }
      }
      return next;

    case "turn_start":
    case "turn_end":
      return next;

    case "message_start":
      if (event.role !== "assistant") return next;
      next.streamingKey = nextKey("assistant");
      next.streamingBlocks = {};
      next.items = [...next.items, { key: next.streamingKey, kind: "assistant", blocks: [], timestamp: envelope.ts }];
      return next;

    case "text_delta": {
      if (!next.streamingKey) return next;
      const block = next.streamingBlocks[event.contentIndex] ?? { kind: "text" as const, text: "" };
      const updated = { ...block, text: block.text + event.delta };
      next.streamingBlocks = { ...next.streamingBlocks, [event.contentIndex]: updated };
      next.items = next.items.map((item) =>
        item.key === next.streamingKey
          ? { ...item, blocks: orderedBlocks(next.streamingBlocks) }
          : item,
      );
      return next;
    }

    case "thinking_delta": {
      if (!next.streamingKey) return next;
      const block = next.streamingBlocks[event.contentIndex] ?? { kind: "thinking" as const, text: "" };
      const updated = { ...block, text: block.text + event.delta };
      next.streamingBlocks = { ...next.streamingBlocks, [event.contentIndex]: updated };
      next.items = next.items.map((item) =>
        item.key === next.streamingKey
          ? { ...item, blocks: orderedBlocks(next.streamingBlocks) }
          : item,
      );
      return next;
    }

    case "tool_call_start":
      return next;

    case "tool_call_delta": {
      // 流式参数只累加长度，不显示半截 JSON（front-design-v0 §8）
      next.streamingArgsText += event.delta;
      return next;
    }

    case "message_end": {
      const message = event.message;
      // 乐观发送的用户消息：服务端确认后替换（不重复上屏）
      if (message.role === "user") {
        const text = textOf(message);
        const pendingIndex = next.items.findIndex((item) => item.kind === "user" && item.pending && item.text === text);
        const item: ChatItem = {
          key: pendingIndex >= 0 ? (next.items[pendingIndex]?.key ?? nextKey("user")) : nextKey("user"),
          kind: "user",
          text,
          message,
          seq: event.seq,
          timestamp: message.timestamp,
        };
        next.items =
          pendingIndex >= 0
            ? next.items.map((candidate, index) => (index === pendingIndex ? item : candidate))
            : [...next.items, item];
        return next;
      }

      if (message.role === "assistant") {
        // 就地封口当前流式 item；没有流式 item（重连补发）就新建一条
        const streamKey = next.streamingKey;
        const streamIndex = streamKey ? next.items.findIndex((candidate) => candidate.key === streamKey) : -1;
        const item: ChatItem = {
          key: streamKey ?? nextKey("assistant"),
          kind: "assistant",
          blocks: blocksOf(message),
          message,
          seq: event.seq,
          timestamp: message.timestamp,
        };
        next.items =
          streamIndex >= 0
            ? next.items.map((candidate, index) => (index === streamIndex ? item : candidate))
            : [...next.items, item];
        next.streamingKey = null;
        next.streamingBlocks = {};
        next.streamingArgsText = "";

        // assistant 消息里的 toolCall：先登记成 queued 卡片，tool_start 再转 running
        for (const block of message.content) {
          if (block.type !== "toolCall") continue;
          const existing = next.tools[block.id];
          if (existing) {
            next.tools = { ...next.tools, [block.id]: { ...existing, toolName: block.name, args: block.arguments } };
          } else {
            next.tools = {
              ...next.tools,
              [block.id]: {
                toolCallId: block.id,
                toolName: block.name,
                args: block.arguments,
                state: "queued",
                argsText: "",
                startedAt: envelope.ts,
              },
            };
            next.items = [...next.items, { key: `tool-${block.id}`, kind: "tool", toolCallId: block.id }];
          }
        }
        return next;
      }

      if (message.role === "toolResult") {
        // 权威的 toolResult：覆盖 tool_end 的结果（tool_end 可能已被合并丢弃）
        return upsertTool(next, message.toolCallId, (card) => ({
          ...card,
          toolName: message.toolName || card.toolName,
          state: message.isError ? "error" : "done",
          result: message,
          isError: message.isError,
          endedAt: card.endedAt ?? envelope.ts,
        }));
      }

      if (message.role === "summary") {
        next.summary = { fromSeq: message.covers.fromSeq, toSeq: message.covers.toSeq, keepTail: message.keepTail };
        next.items = [
          ...next.items,
          { key: nextKey("summary"), kind: "summary", text: message.text, message, seq: event.seq, timestamp: message.timestamp },
        ];
        return next;
      }

      if (message.role === "note") {
        next.items = [
          ...next.items,
          { key: nextKey("note"), kind: "note", text: message.text, message, seq: event.seq, timestamp: message.timestamp },
        ];
        return next;
      }

      if (message.role === "system") {
        // 阶段指令这类 system 消息不单独渲染（稳定前缀 / 阶段 section 都不是对话内容）
        return next;
      }

      return next;
    }

    case "tool_start":
      next.streamingArgsText = "";
      return upsertTool(next, event.toolCallId, (card) => ({
        ...card,
        toolName: event.toolName || card.toolName,
        args: event.args ?? card.args,
        state: "running",
        startedAt: envelope.ts,
      }));

    case "subagent_start":
      return upsertTool(next, event.parentToolCallId, (card) => ({
        ...card,
        subtasks: setSubtask(card.subtasks, {
          index: event.index,
          label: event.label,
          state: "running",
          startedAt: envelope.ts,
        }),
      }));

    case "subagent_end":
      return upsertTool(next, event.parentToolCallId, (card) => {
        const previous = card.subtasks?.find((task) => task.index === event.index);
        return {
          ...card,
          subtasks: setSubtask(card.subtasks, {
            index: event.index,
            label: event.label,
            state: event.ok ? "done" : "error",
            startedAt: previous?.startedAt ?? envelope.ts,
            durationMs: event.durationMs,
            ...(event.error === undefined ? {} : { error: event.error }),
          }),
        };
      });

    case "tool_update":
      return upsertTool(next, event.toolCallId, (card) => ({ ...card, partial: event.partialResult }));

    case "tool_end":
      return upsertTool(next, event.toolCallId, (card) => ({
        ...card,
        toolName: event.toolName || card.toolName,
        state: event.isError ? "error" : "done",
        result: event.result,
        isError: event.isError,
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
        endedAt: envelope.ts,
      }));

    case "summary":
      next.summary = { fromSeq: event.covers.fromSeq, toSeq: event.covers.toSeq, keepTail: event.keepTail };
      return next;

    case "export_progress":
      next.exportJob = { phase: event.phase, done: event.done, total: event.total, text: event.text };
      next.exportError = null;
      return next;

    case "export_done":
      next.exportJob = null;
      next.exportError = null;
      next.exportResult = {
        mp4: event.mp4,
        width: event.width,
        height: event.height,
        fps: event.fps,
        durationMs: event.durationMs,
        totalFrames: event.totalFrames,
        bytes: event.bytes,
        warnings: event.warnings,
      };
      next.projectVersion += 1;
      return next;

    case "export_error":
      next.exportJob = null;
      next.exportError = event.message;
      return next;

    case "stage_changed":
      next.stage = event.stage;
      next.projectVersion += 1;
      return next;

    case "model_changed":
      next.model = event.model;
      return next;

    case "project_changed":
      next.projectVersion += 1;
      return next;

    case "choice_requested": {
      const card: ChoiceCard = {
        toolCallId: event.toolCallId,
        question: event.question,
        allowMultiple: event.allowMultiple,
        options: event.options,
        resolved: false,
      };
      const hasItem = next.items.some((item) => item.kind === "choice" && item.toolCallId === event.toolCallId);
      next.choices = { ...next.choices, [event.toolCallId]: card };
      next.items = hasItem
        ? next.items
        : [...next.items, { key: `choice-${event.toolCallId}`, kind: "choice", toolCallId: event.toolCallId }];
      return next;
    }

    case "choice_resolved":
      return upsertChoice(next, event.toolCallId, (card) => ({ ...card, resolved: true, submitting: false }));

    case "skill_loaded": {
      const exists = next.skills.some((skill) => skill.name === event.name);
      next.skills = exists ? next.skills : [...next.skills, { name: event.name, hash: event.hash, via: event.via }];
      return next;
    }

    case "retry_scheduled":
      next.retry = { attempt: event.attempt, delayMs: event.delayMs, message: event.errorMessage };
      return next;

    case "retry_started":
      next.retry = null;
      return next;

    case "error":
      next.lastError = { code: event.code, message: event.message };
      return next;

    default:
      return next;
  }
};

const orderedBlocks = (blocks: Record<number, AssistantBlockView>): AssistantBlockView[] =>
  Object.keys(blocks)
    .map(Number)
    .sort((a, b) => a - b)
    .map((index) => blocks[index])
    .filter((block): block is AssistantBlockView => block !== undefined && block.text.length > 0);

/** 从 transcript 快照重建视图（首屏加载 / `reset` 对账 / visibilitychange 对账）。 */
export const fromTranscript = (
  messages: readonly AgentMessage[],
  options: { pendingChoices?: string[]; running?: boolean; stage?: string } = {},
): SessionViewState => {
  const state = initialViewState();
  state.running = options.running ?? false;
  state.runStartedAt = options.running ? Date.now() : null;
  if (options.stage !== undefined) state.stage = options.stage;
  for (const message of messages) {
    if (message.role === "user") {
      state.items.push({ key: nextKey("user"), kind: "user", text: textOf(message), message, timestamp: message.timestamp });
      continue;
    }
    if (message.role === "assistant") {
      state.items.push({
        key: nextKey("assistant"),
        kind: "assistant",
        blocks: blocksOf(message),
        message,
        timestamp: message.timestamp,
      });
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        state.tools[block.id] = {
          toolCallId: block.id,
          toolName: block.name,
          args: block.arguments,
          state: "queued",
          argsText: "",
          startedAt: message.timestamp,
        };
        state.items.push({ key: `tool-${block.id}`, kind: "tool", toolCallId: block.id });
      }
      continue;
    }
    if (message.role === "toolResult") {
      const card = state.tools[message.toolCallId];
      state.tools[message.toolCallId] = {
        ...(card ?? {
          toolCallId: message.toolCallId,
          toolName: message.toolName,
          args: undefined,
          state: "queued",
          argsText: "",
          startedAt: message.timestamp,
        }),
        toolName: message.toolName,
        state: message.isError ? "error" : "done",
        result: message,
        isError: message.isError,
        endedAt: message.timestamp,
      };
      if (!state.items.some((item) => item.kind === "tool" && item.toolCallId === message.toolCallId)) {
        state.items.push({ key: `tool-${message.toolCallId}`, kind: "tool", toolCallId: message.toolCallId });
      }
      continue;
    }
    if (message.role === "summary") {
      state.summary = { fromSeq: message.covers.fromSeq, toSeq: message.covers.toSeq, keepTail: message.keepTail };
      state.items.push({ key: nextKey("summary"), kind: "summary", text: message.text, message, timestamp: message.timestamp });
      continue;
    }
    if (message.role === "note") {
      state.items.push({ key: nextKey("note"), kind: "note", text: message.text, message, timestamp: message.timestamp });
      continue;
    }
    // system / projectState 不渲染
  }
  // 挂起的选择：题干与选项就在 `ask_choice` 的 toolCall 参数里（transcript 里有，上面已经存进
  // `state.tools`），用它复原；实在拿不到才退化成"等待回答"占位。
  for (const toolCallId of options.pendingChoices ?? []) {
    state.choices[toolCallId] = choiceCardFromToolCall(toolCallId, state.tools[toolCallId]);
    if (!state.items.some((item) => item.kind === "choice" && item.toolCallId === toolCallId)) {
      state.items.push({ key: `choice-${toolCallId}`, kind: "choice", toolCallId });
    }
  }
  return state;
};

/** `ask_choice` 的 toolCall 参数（只读；形状以服务端 `askChoiceParams` 为准）。 */
interface AskChoiceArgs {
  question?: unknown;
  allowMultiple?: unknown;
  options?: unknown;
}

const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * 从 `ask_choice` 的 toolCall 参数复原一张挂起的选择卡。
 *
 * `choice_requested` 是内存里的一次性增量事件：刷新 / `reset` / visibilitychange 对账之后不会再来，
 * 只靠它的话重建出来的卡没有题干也没有选项（只能显示"（正在等待你的选择…）"）。
 * transcript 是唯一真相，所以这里回读 toolCall 参数。
 */
const choiceCardFromToolCall = (toolCallId: string, tool: ToolCard | undefined): ChoiceCard => {
  const placeholder: ChoiceCard = {
    toolCallId,
    question: "（正在等待你的选择…）",
    allowMultiple: false,
    options: [],
    resolved: false,
  };
  if (tool?.toolName !== "ask_choice") return placeholder;
  const args = (tool.args ?? {}) as AskChoiceArgs;
  const question = asString(args.question);
  if (question === undefined || !Array.isArray(args.options)) return placeholder;

  const options: ChoiceOptionView[] = [];
  for (const option of args.options) {
    if (!option || typeof option !== "object") continue;
    const { id, label, detail, action } = option as Record<string, unknown>;
    const optionId = asString(id);
    const optionLabel = asString(label);
    if (optionId === undefined || optionLabel === undefined) continue;
    const detailText = asString(detail);
    const actionText = asString(action);
    options.push({
      id: optionId,
      label: optionLabel,
      ...(detailText === undefined ? {} : { detail: detailText }),
      ...(actionText === undefined ? {} : { action: actionText }),
    });
  }
  if (options.length === 0) return placeholder;
  return { toolCallId, question, allowMultiple: args.allowMultiple === true, options, resolved: false };
};

/**
 * 对账重建时用：重建结果里的选择卡如果退化成了占位卡（没题干 / 没选项），保留原来那张。
 * 否则一次 revision 变化就会把一张能点的卡顶成"（正在等待你的选择…）"。
 */
export const mergeChoiceCards = (
  previous: Record<string, ChoiceCard>,
  rebuilt: Record<string, ChoiceCard>,
): Record<string, ChoiceCard> => {
  const merged: Record<string, ChoiceCard> = { ...rebuilt };
  for (const [toolCallId, card] of Object.entries(rebuilt)) {
    const before = previous[toolCallId];
    if (before && card.options.length === 0 && before.options.length > 0) merged[toolCallId] = before;
  }
  return merged;
};

/** 乐观发送：先上屏，标 pending。 */
export const appendOptimisticUser = (state: SessionViewState, text: string): SessionViewState => ({
  ...state,
  items: [...state.items, { key: nextKey("user"), kind: "user", text, pending: true, timestamp: Date.now() }],
});

/** POST 明确失败：把 pending 标成失败（不自动重发，front-design-v0 §9）。 */
export const markOptimisticFailed = (state: SessionViewState, text: string): SessionViewState => ({
  ...state,
  items: state.items.map((item) =>
    item.kind === "user" && item.pending && item.text === text ? { ...item, pending: false, failed: true } : item,
  ),
});

export const markChoiceSubmitting = (
  state: SessionViewState,
  toolCallId: string,
  selectedIds: string[],
  cancelled = false,
): SessionViewState =>
  upsertChoice(state, toolCallId, (card) => ({ ...card, submitting: true, selectedIds, cancelled }));
