/**
 * 工具装配点：路径守卫、并发闸门、事件都只有一个入口（agent-design-v1 §5.3、§7.4）。
 *
 * 本轮（§20 第 3 步）只有 fs 四个 + ask_choice + read_skill；studio / web / 子 agent 工具后续接进来。
 */
import { askChoiceTool } from "./choice.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
import { createSemaphore, type Semaphore } from "./gate.ts";
import { readSkillTool } from "./skill.ts";

export type { SessionView, StudioTool, ToolDeps } from "./deps.ts";
export { ChoiceRegistry, askChoiceTool } from "./choice.ts";
export type { ChoiceAnswer, ChoiceOption, ChoiceRequest } from "./choice.ts";
export { diffSummary, editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
export { createSemaphore } from "./gate.ts";
export type { Semaphore } from "./gate.ts";
export { abortError, isInside, resolveInside } from "./path-guard.ts";
export { readSkillTool } from "./skill.ts";

/** 给工具的 execute 套一层并发闸门：pi 的 parallel 模式本身没有上限。 */
export const withGate = <T extends StudioTool<any>>(tool: T, gate: Semaphore): T => ({
  ...tool,
  execute: async (toolCallId, params, signal, onUpdate) => {
    const release = await gate.acquire(signal);
    try {
      return await tool.execute(toolCallId, params, signal, onUpdate);
    } finally {
      release();
    }
  },
});

export const createTools = (deps: ToolDeps): StudioTool<any>[] => {
  const gate = deps.gate ?? createSemaphore(deps.concurrency ?? 4);
  const tools: StudioTool<any>[] = [
    readFileTool(deps),
    listDirTool(deps),
    writeFileTool(deps),
    editFileTool(deps),
    askChoiceTool(deps),
    readSkillTool(deps),
  ];
  return tools.map((tool) => withGate(tool, gate));
};
