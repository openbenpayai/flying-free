/**
 * spawn_subagents（tool-design-v0 §3.5）：并行起几个子代理，只把每个的结论摘要带回来。
 * 子代理只有只读 fs + web（出帧任务可加 `canWrite`），不能再起子代理；并发默认 3。
 */
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { runSubagent, type SubagentResult } from "../subagent.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";
import { createSemaphore } from "./gate.ts";
import { abortError } from "./path-guard.ts";

export const MAX_TASKS = 8;
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 5;

const params = obj({
  tasks: arr(
    obj({
      label: str({ description: "子任务的短名字（界面上显示），如「竞品调研」" }),
      prompt: str({ description: "完整、自包含的任务说明：子代理看不到本对话，要写清目标、范围、产出格式" }),
      canWrite: opt(bool({ description: "是否允许写项目文件（仅并行出帧等需要各写各的文件时用，默认只读）" })),
    }),
    { description: `子任务列表，最多 ${MAX_TASKS} 个`, minItems: 1, maxItems: MAX_TASKS },
  ),
  maxConcurrency: opt(int({ description: `同时跑几个，默认 ${DEFAULT_CONCURRENCY}，最多 ${MAX_CONCURRENCY}`, minimum: 1, maximum: MAX_CONCURRENCY })),
});

const render = (results: SubagentResult[]): string =>
  results
    .map((result, index) =>
      [
        `## ${index + 1}. ${result.label}（${result.ok ? "完成" : "失败"}，${Math.round(result.durationMs / 1000)}s）`,
        result.ok ? result.summary : `失败：${result.error ?? "未知错误"}${result.summary ? `\n已有的部分结果：\n${result.summary}` : ""}`,
      ].join("\n"),
    )
    .join("\n\n");

export const spawnSubagentsTool = (deps: ToolDeps): StudioTool<typeof params> => ({
  name: "spawn_subagents",
  label: "并行子任务",
  description:
    "把互相独立的子任务（并行调研、并行出帧）交给子代理同时做，只带回每个的结论摘要。子代理看不到本对话，prompt 必须自包含；它们只有读文件 / 联网工具，不能提问。有先后依赖的事不要用它。",
  parameters: params,
  async execute(toolCallId, input, signal, onUpdate) {
    const runtime = deps.subagents;
    if (!runtime) throw new Error("当前会话没有启用子代理");
    if (signal?.aborted) throw abortError();
    const labels = input.tasks.map((task) => task.label.trim());
    if (labels.some((label) => label === "")) throw new Error("每个子任务都要有 label");
    if (input.tasks.some((task) => task.prompt.trim() === "")) throw new Error("每个子任务都要有 prompt");

    const gate = createSemaphore(Math.min(input.maxConcurrency ?? DEFAULT_CONCURRENCY, MAX_CONCURRENCY));
    const status = labels.map((label) => ({ label, state: "排队中" }));
    const progress = (): void =>
      onUpdate?.({ content: [{ type: "text", text: status.map((item) => `${item.label}：${item.state}`).join("\n") }], details: { tasks: status } });

    const results = await Promise.all(
      input.tasks.map(async (task, index): Promise<SubagentResult> => {
        let release: (() => void) | undefined;
        try {
          release = await gate.acquire(signal);
        } catch {
          return { label: labels[index] as string, ok: false, summary: "", error: "已取消", durationMs: 0 };
        }
        (status[index] as { state: string }).state = "进行中";
        progress();
        try {
          const result = await runSubagent({
            parentDeps: deps,
            runtime,
            toolCallId,
            index,
            task: { label: labels[index] as string, prompt: task.prompt, ...(task.canWrite ? { canWrite: true } : {}) },
            ...(signal === undefined ? {} : { signal }),
          });
          (status[index] as { state: string }).state = result.ok ? "完成" : "失败";
          return result;
        } finally {
          release();
          progress();
        }
      }),
    );
    if (signal?.aborted) throw abortError();

    const failed = results.filter((result) => !result.ok).length;
    return {
      content: [{ type: "text", text: render(results) }],
      details: {
        tasks: results.map(({ label, ok, durationMs, error }) => ({ label, ok, durationMs, ...(error === undefined ? {} : { error }) })),
        failed,
      },
    };
  },
});
