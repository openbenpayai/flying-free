/** 工具的装配期依赖（agent-design-v1 §5.3）：工具本身无状态，测试时直接换 deps。 */
import type { SessionBus } from "../events.ts";
import type { SkillIndex } from "../skills/index.ts";
import type { AgentTool, Api, ClientIdentity, Model, StreamFn } from "../types.ts";
import type { ChoiceRegistry } from "./choice.ts";
import type { Semaphore } from "./gate.ts";

/** 只读会话视图：工具能看到的会话状态。 */
export interface SessionView {
  readonly projectDir: string;
  /** 先读后写的依据 */
  markRead(absolutePath: string): void;
  hasRead(absolutePath: string): boolean;
}

/** TTS / 联网搜索的密钥与地址（`app-keys.json`）。每次调用时读，设置里改了立刻生效。 */
export interface ServiceKeys {
  ttsKey?: string;
  ttsUrl?: string;
  webSearchKey?: string;
  webSearchUrl?: string;
}

/** 网络依赖，测试时替换。 */
export interface NetDeps {
  fetch?: typeof fetch;
  /** 解析主机名的全部 IP（用来拦内网地址） */
  lookup?: (hostname: string) => Promise<string[]>;
}

/** `spawn_subagents` 要的运行时（模型 / streamFn 属于 Session，所以由 Session 注入）。 */
export interface SubagentRuntime {
  /** 取父会话当前模型（会话中途换模型也跟着变） */
  model: () => Model<Api>;
  streamFn: StreamFn;
  identity?: ClientIdentity;
  /** 子 transcript 目录；不给就不落盘 */
  dir?: string;
  /** 父会话停用的工具名，子代理同样不可用 */
  disabledTools?: readonly string[];
  /** 联网搜索是否已配置（没配就别把 web_search 交给子代理） */
  webSearchAvailable?: () => boolean;
  maxTurns?: number;
}

export interface ToolDeps {
  projectDir: string;
  session: SessionView;
  bus: SessionBus;
  choices: ChoiceRegistry;
  skills: SkillIndex;
  /** 工具并发闸门；不给就按 `concurrency`（默认 4）建一个 */
  gate?: Semaphore;
  concurrency?: number;
  /** 不给就读不到密钥：web_search / synth_voice 会报"未配置" */
  appKeys?: () => Promise<ServiceKeys>;
  net?: NetDeps;
  subagents?: SubagentRuntime;
  /** 测试用：换掉导出实现（默认是 `render/export.ts` 的 `exportVideo`） */
  exportVideo?: (options: any) => Promise<any>;
  /** 测试用：换掉自检拼图实现（默认是 `render/sheet.ts` 的 `previewSheet`） */
  previewSheet?: (options: any) => Promise<any>;
}

/** 我们的工具 = pi 的 AgentTool + 使用前必须读的技能名（beforeToolCall 兜底用）。 */
export interface StudioTool<TParameters extends object = object, TDetails = any>
  extends AgentTool<TParameters, TDetails> {
  skill?: string;
}
