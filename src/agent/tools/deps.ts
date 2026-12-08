/** 工具的装配期依赖（agent-design-v1 §5.3）：工具本身无状态，测试时直接换 deps。 */
import type { SessionBus } from "../events.ts";
import type { SkillIndex } from "../skills/index.ts";
import type { AgentTool } from "../types.ts";
import type { ChoiceRegistry } from "./choice.ts";
import type { Semaphore } from "./gate.ts";

/** 只读会话视图：工具能看到的会话状态。 */
export interface SessionView {
  readonly projectDir: string;
  /** 先读后写的依据 */
  markRead(absolutePath: string): void;
  hasRead(absolutePath: string): boolean;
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
}

/** 我们的工具 = pi 的 AgentTool + 使用前必须读的技能名（beforeToolCall 兜底用）。 */
export interface StudioTool<TParameters extends object = object, TDetails = any>
  extends AgentTool<TParameters, TDetails> {
  skill?: string;
}
