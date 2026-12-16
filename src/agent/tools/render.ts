/**
 * render_video：模型侧的导出入口（tool-design-v0 §3.6）。和 UI 的「导出成片」走同一个 `exportVideo`。
 * 进度走 `onUpdate`（工具卡片），取消走 `signal`（agent abort）。阶段硬拦：导出统一由
 * `start_export` / UI 导出条启动，`deliver` 阶段不再让模型调它（否则会并行导出第二份）。
 */
import { str, obj, opt } from "@earendil-works/pi-schema";
import { exportVideo, isCanvas, type ExportResult } from "../../render/export.ts";
import { abortError } from "./path-guard.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

const params = obj({
  canvas: opt(str({ description: "画幅：16:9（默认）/ 9:16 / 1:1 / 4:5" })),
  output: opt(str({ description: "输出文件，项目内相对路径，默认按 brief.json 里的成片名命名（如 年度报告.mp4）" })),
});

export const renderVideoTool = (deps: ToolDeps): StudioTool<typeof params> => ({
  name: "render_video",
  label: "导出成片",
  description:
    "把项目里的 page.html 逐帧渲染并编码成 mp4（headless Chrome + ffmpeg）。耗时较长、消耗机器资源；一般由用户在界面上点「导出成片」，只有用户明确要求时才调它。",
  parameters: params,
  async execute(_toolCallId, input, signal, onUpdate) {
    if (signal?.aborted) throw abortError();
    if (input.canvas !== undefined && !isCanvas(input.canvas)) {
      throw new Error(`不支持的画幅：${input.canvas}（可选 16:9 / 9:16 / 1:1 / 4:5）`);
    }
    const run = deps.exportVideo ?? exportVideo;
    const result: ExportResult = await run({
      projectDir: deps.projectDir,
      ...(input.canvas === undefined ? {} : { canvas: input.canvas }),
      ...(input.output === undefined ? {} : { output: input.output }),
      ...(signal === undefined ? {} : { signal }),
      onProgress: (progress) =>
        onUpdate?.({
          content: [{ type: "text", text: progress.text }],
          details: { phase: progress.phase, done: progress.done, total: progress.total },
        }),
    });
    deps.bus.publish({ type: "project_changed" });
    const seconds = (result.durationMs / 1000).toFixed(1);
    const warnings = result.warnings.length > 0 ? `\n注意：${result.warnings.join("；")}` : "";
    return {
      content: [
        {
          type: "text",
          text: `已导出 ${result.mp4}：${result.width}×${result.height}，${result.fps}fps，${seconds} 秒，${result.totalFrames} 帧，${result.bytes} 字节。${warnings}`,
        },
      ],
      // `mp4` / `durationMs` 是状态机 `observe` 读的两个字段
      details: {
        mp4: result.mp4,
        width: result.width,
        height: result.height,
        fps: result.fps,
        durationMs: result.durationMs,
        totalFrames: result.totalFrames,
        bytes: result.bytes,
      },
    };
  },
});
