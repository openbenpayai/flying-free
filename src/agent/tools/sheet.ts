/**
 * preview_sheet：模型侧的页面自检（写完 / 改完看一眼实际画面）。
 *
 * 与 `render_video` 共用同一条渲染路径（`render/sheet.ts` → `ChromePage`），区别只有两点：
 * 不编码、不写项目文件；结果里带一张拼图，模型能直接看到画幅、溢出、首屏和时长是否如预期。
 * 阶段硬拦：只在简报阶段不可用（`studio/workflow.ts` 的 EXPENSIVE）；方向阶段起放行——草稿页也要自检。
 */
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { isCanvas } from "../../render/export.ts";
import { previewSheet, SHEET_DEFAULT_FRAMES, SHEET_MAX_FRAMES, type SheetResult } from "../../render/sheet.ts";
import { abortError } from "./path-guard.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

const params = obj({
  path: opt(str({ description: "要看的页面，项目内相对路径，默认 index.html" })),
  frames: opt(int({ description: `截几帧（1–${SHEET_MAX_FRAMES}，默认 ${SHEET_DEFAULT_FRAMES}），按成片时长等间隔取样，含首帧与末帧` })),
  canvas: opt(str({ description: "画幅：16:9（默认）/ 9:16 / 1:1 / 4:5；不填就按页面声明的来" })),
});

const DURATION_SOURCE: Record<SheetResult["durationSource"], string> = {
  ff: "页面 window.__ff.meta",
  "data-duration": "<html data-duration-ms>",
  animations: "页面动画的最晚结束时间",
  default: "默认 5 秒（页面既没声明时长也没有有限时长的动画）",
};

export const previewSheetTool = (deps: ToolDeps): StudioTool<typeof params> => ({
  name: "preview_sheet",
  label: "看画面",
  description:
    "把页面按成片时长等间隔截几帧并拼成一张图给你看（headless Chrome，与导出同一条渲染路径；只读，不改项目文件）。写完或改完页面用它自检：画幅、溢出、首屏、时长是否如预期，页面有没有报错、有没有引外网资源。",
  parameters: params,
  async execute(_toolCallId, input, signal, onUpdate) {
    if (signal?.aborted) throw abortError();
    if (input.canvas !== undefined && !isCanvas(input.canvas)) {
      throw new Error(`不支持的画幅：${input.canvas}（可选 16:9 / 9:16 / 1:1 / 4:5）`);
    }
    const run = deps.previewSheet ?? previewSheet;
    onUpdate?.({ content: [{ type: "text", text: "正在截帧…" }], details: { phase: "open" } });
    const result: SheetResult = await run({
      projectDir: deps.projectDir,
      ...(input.path === undefined ? {} : { entry: input.path }),
      ...(input.frames === undefined ? {} : { frames: input.frames }),
      ...(input.canvas === undefined ? {} : { canvas: input.canvas }),
      ...(signal === undefined ? {} : { signal }),
    });

    const seconds = (result.durationMs / 1000).toFixed(1);
    const lines = [
      `${result.entry}：${result.width}×${result.height}，按成片时长 ${seconds} 秒截了 ${result.frames} 帧（时刻 ${result.timesMs.map((time) => (time / 1000).toFixed(1)).join(" / ")} 秒）。`,
      `时长来源：${DURATION_SOURCE[result.durationSource]}。`,
    ];
    if (result.durationSource === "default") {
      lines.push("页面没有声明时长：导出也会按 5 秒出。要可控就在 <html> 上写 data-duration-ms。");
    }
    if (result.blockedRequests.length > 0) {
      lines.push(
        `页面引用了 ${result.blockedRequests.length} 个外网地址，导出时会被拦截（画面会掉样式 / 缺图）：${result.blockedRequests.slice(0, 3).join("、")}`,
      );
    }
    if (result.pageErrors.length > 0) {
      lines.push(`页面有 ${result.pageErrors.length} 条报错：${result.pageErrors.slice(0, 3).join("；")}`);
    }

    return {
      content: [
        { type: "text", text: lines.join("\n") },
        { type: "image", data: result.image.toString("base64"), mimeType: "image/jpeg" },
      ],
      details: {
        path: result.entry,
        frames: result.frames,
        width: result.width,
        height: result.height,
        durationMs: result.durationMs,
        durationSource: result.durationSource,
        blockedRequests: result.blockedRequests,
        pageErrors: result.pageErrors,
        bytes: result.image.length,
      },
    };
  },
});
