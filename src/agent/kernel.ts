/**
 * 内核装配：`new Agent()` + 全部 hook（agent-design-v1 §7、§8）。
 * pi 拿走"循环 + provider"，这里只补 pi 没有的：回合上限、工具输出截断与脱敏、
 * 压缩视图与 `<project_state>` 注入、阶段硬拦与技能兜底。
 *
 * 耦合点（升级 pi 时先看这里）：`finishTurn` / `prepareNextTurn` 的返回值、
 * 工具声明 diff（保持工具集固定使其永不触发）、`identity` 的默认归因行为。
 */
import { Agent } from "@earendil-works/pi-agent-core";
import { buildView } from "./compaction.ts";
import type { SessionBus } from "./events.ts";
import { renderProjectState, type ProjectState } from "./prompt.ts";
import { skillTag, viewHasSkill, type SkillIndex } from "./skills/index.ts";
import type { StudioTool } from "./tools/deps.ts";
import { convertToLlm } from "./types.ts";
import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentMessage,
  AgentTurnContext,
  Api,
  BeforeToolCallContext,
  BeforeToolCallResult,
  ClientIdentity,
  FinishTurn,
  Model,
  PrepareNextTurnContext,
  SimpleStreamOptions,
  StreamFn,
  SummaryMessage,
  ThinkingLevel,
} from "./types.ts";

export const DEFAULT_MAX_TURNS = 60;
export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 30_000;

/** 阶段硬拦（workflow-design-v0 §2）：只拦昂贵或不可逆的工具，不做全量白名单。 */
export interface ToolGuard {
  canCall(toolName: string): { block: boolean; reason?: string } | undefined;
}

/** 压缩的触发与摘要生成由 Session 提供（它知道 seq 与摘要模型）。 */
export interface KernelCompaction {
  shouldCompact(turn: AgentTurnContext): boolean;
  createSummary(messages: readonly AgentMessage[], signal?: AbortSignal): Promise<SummaryMessage | undefined>;
}

export interface KernelDeps {
  sessionId: string;
  model: Model<Api>;
  tools: StudioTool<any>[];
  /** 稳定前缀：整个 session 不变 */
  systemPrompt: string;
  streamFn: StreamFn;
  bus: SessionBus;
  /** 每轮渲染一次；失败时 transformContext 返回原数组。可以是异步的（读项目目录）。 */
  /** 不给就不注入 `<project_state>`（子代理没有项目状态） */
  projectState?: () => ProjectState | Promise<ProjectState>;
  guard?: ToolGuard;
  skills?: SkillIndex;
  compaction?: KernelCompaction;
  maxTurns?: number;
  maxToolOutputChars?: number;
  thinkingLevel?: ThinkingLevel;
  /** 不传就不发任何归因 header（pi 默认会归因于 pi） */
  identity?: ClientIdentity;
  /** 录制 fixture / 排障用：请求体、响应头、厂商原始流事件（agent-design-v1 §16） */
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
}

export interface Kernel {
  readonly agent: Agent;
  /** 每次 run 开始前调用：重置回合计数 */
  beginRun(): void;
  /** 改单次运行的回合上限；消息里的数字总取当前值（设置改完对已开会话立刻生效） */
  setMaxTurns(limit: number): void;
  readonly turnsInRun: number;
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[redacted]"],
  [/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, "$1[redacted]"],
];

const redact = (text: string): string => {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
};

export const truncateText = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  const tail = limit - head;
  return `${text.slice(0, head)}\n…（输出过长，已截断 ${text.length - limit} 字符）…\n${text.slice(text.length - tail)}`;
};

export const createKernel = (deps: KernelDeps): Kernel => {
  let maxTurns = deps.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxToolOutputChars = deps.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS;
  let turns = 0;

  const safeView = (messages: readonly AgentMessage[]): readonly AgentMessage[] => {
    try {
      return buildView(messages);
    } catch {
      return messages;
    }
  };

  // 契约：不得抛错。压缩视图 + 清掉旧的 projectState + 追加新的。
  const transformContext = async (messages: AgentMessage[]): Promise<AgentMessage[]> => {
    try {
      return buildView(messages, deps.projectState ? renderProjectState(await deps.projectState()) : undefined);
    } catch {
      return messages;
    }
  };

  const beforeToolCall = async (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ): Promise<BeforeToolCallResult | undefined> => {
    if (signal?.aborted) return undefined;
    const name = context.toolCall.name;

    const guard = deps.guard?.canCall(name);
    if (guard?.block) return { block: true, reason: guard.reason ?? `当前阶段不能调用 ${name}` };

    const skillName = deps.tools.find((tool) => tool.name === name)?.skill;
    const skill = skillName ? deps.skills?.get(skillName) : undefined;
    if (!skill) return undefined;
    // "读过"以模型看得到的视图为准：压缩把正文摘掉之后会自动重新注入
    if (viewHasSkill(safeView(context.context.messages), skill.name, skill.hash)) return undefined;
    deps.bus.publish({ type: "skill_loaded", name: skill.name, hash: skill.hash, via: "gate" });
    return {
      block: true,
      reason: `该工具需要先读技能 ${skill.name}，内容如下：\n${skillTag(skill)}\n请按其要求重新调用。`,
    };
  };

  // 工具结果进模型前统一过一遍：截断 + 敏感字段遮蔽。
  const afterToolCall = async (context: AfterToolCallContext): Promise<AfterToolCallResult | undefined> => {
    let changed = false;
    const content = context.result.content.map((block) => {
      if (block.type !== "text") return block;
      const next = truncateText(redact(block.text), maxToolOutputChars);
      if (next === block.text) return block;
      changed = true;
      return { ...block, text: next };
    });
    if (!changed) return undefined;
    // content 被替换时 structuredContent 会被丢弃，除非一起返回
    return {
      content,
      ...(context.result.structuredContent === undefined
        ? {}
        : { structuredContent: context.result.structuredContent }),
    };
  };

  // pi 没有 maxTurns：在这里计数并结束 run（error / aborted 是硬退出，决策被忽略）。
  const finishTurn: FinishTurn = async ({ message }) => {
    if (message.stopReason === "error" || message.stopReason === "aborted") return;
    turns++;
    if (turns >= maxTurns) {
      deps.bus.publish({
        type: "error",
        code: "max_turns",
        message: `超过 ${maxTurns} 轮，本次运行结束（可在 设置 › 常规 › 运行 中调整「单次运行最大回合数」）`,
      });
      return { action: "end" };
    }
  };

  // 压缩需要"下一轮开始前"这个时机，所以放这里而不是 finishTurn。
  const prepareNextTurnWithContext = async (
    turn: PrepareNextTurnContext,
    signal?: AbortSignal,
  ): Promise<{ messages: AgentMessage[] } | undefined> => {
    const compaction = deps.compaction;
    if (!compaction || signal?.aborted) return undefined;
    if (!compaction.shouldCompact(turn)) return undefined;
    try {
      const summary = await compaction.createSummary(turn.context.messages, signal);
      // 追加 → 带正常生命周期事件 → 订阅者自动落盘；下一轮视图自动切换
      return summary ? { messages: [summary] } : undefined;
    } catch (error) {
      deps.bus.publish({
        type: "error",
        code: "compaction_failed",
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  };

  const agent = new Agent({
    initialState: {
      model: deps.model,
      tools: deps.tools,
      systemPrompt: deps.systemPrompt,
      ...(deps.thinkingLevel === undefined ? {} : { thinkingLevel: deps.thinkingLevel }),
    },
    streamFn: deps.streamFn,
    convertToLlm,
    transformContext,
    beforeToolCall,
    afterToolCall,
    finishTurn,
    prepareNextTurnWithContext,
    steeringMode: "one-at-a-time",
    followUpMode: "all",
    sessionId: deps.sessionId,
    identity: deps.identity ?? { attribution: null },
    ...(deps.onPayload === undefined ? {} : { onPayload: deps.onPayload }),
    ...(deps.onResponse === undefined ? {} : { onResponse: deps.onResponse }),
    ...(deps.onProviderStreamEvent === undefined ? {} : { onProviderStreamEvent: deps.onProviderStreamEvent }),
  });

  return {
    agent,
    beginRun: () => {
      turns = 0;
    },
    setMaxTurns: (limit: number) => {
      if (Number.isFinite(limit) && limit >= 1) maxTurns = Math.trunc(limit);
    },
    get turnsInRun() {
      return turns;
    },
  };
};
