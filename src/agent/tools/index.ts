/**
 * 工具装配点：路径守卫、并发闸门、事件都只有一个入口（agent-design-v1 §5.3、§7.4）。
 *
 * 现有 12 个：fs 四个 + ask_choice + read_skill + web_search / web_fetch + synth_voice
 * + spawn_subagents + preview_sheet + render_video。studio 侧的 build_page / save_drafts
 * 还没有实现（阶段指令里也不要再提，见 `studio/workflow.ts` 的 STAGE_SPECS）。
 */
import { askChoiceTool, ChoiceRegistry } from "./choice.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
import { createSemaphore, type Semaphore } from "./gate.ts";
import { readSkillTool } from "./skill.ts";
import { renderVideoTool } from "./render.ts";
import { previewSheetTool } from "./sheet.ts";
import { spawnSubagentsTool } from "./subagent.ts";
import { synthVoiceTool } from "./voice.ts";
import { webFetchTool, webSearchTool } from "./web.ts";
import { SessionBus } from "../events.ts";

export type { NetDeps, ServiceKeys, SubagentRuntime, SessionView, StudioTool, ToolDeps } from "./deps.ts";
export { ChoiceRegistry, askChoiceTool } from "./choice.ts";
export type { ChoiceAnswer, ChoiceOption, ChoiceRequest } from "./choice.ts";
export { diffSummary, editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
export { createSemaphore } from "./gate.ts";
export type { Semaphore } from "./gate.ts";
export { abortError, isInside, resolveInside } from "./path-guard.ts";
export { readSkillTool } from "./skill.ts";
export { renderVideoTool } from "./render.ts";
export { previewSheetTool } from "./sheet.ts";
export { spawnSubagentsTool } from "./subagent.ts";
export { synthVoiceTool } from "./voice.ts";
export { webFetchTool, webSearchTool } from "./web.ts";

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
    webSearchTool(deps),
    webFetchTool(deps),
    synthVoiceTool(deps),
    spawnSubagentsTool(deps),
    previewSheetTool(deps),
    renderVideoTool(deps),
  ];
  return tools.map((tool) => withGate(tool, gate));
};

export interface ToolInfo {
  name: string;
  label: string;
  description: string;
}

/** 默认工具集的目录（设置 › 常规 › 内置工具）。只读名字与说明，不执行任何工具。 */
export const builtinToolCatalog = (): ToolInfo[] => {
  const bus = new SessionBus("catalog");
  const tools = createTools({
    projectDir: "",
    session: { projectDir: "", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
  });
  return tools.map((tool) => ({
    name: tool.name,
    label: tool.label ?? tool.name,
    description: tool.description,
  }));
};
