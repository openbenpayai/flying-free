/**
 * 画幅相关的界面小工具（预览 / 放大 / 草稿缩略图 / 模板卡共用）。
 * 尺寸表在 `store/protocol.ts`（服务端 `render/export.ts` 的镜像），这里只管"怎么用"。
 */
import type { CSSProperties } from "react";
import { CANVAS_SIZES, isCanvasRatio } from "../store/protocol.ts";

/** 项目画幅 → 设计稿尺寸；没定 / 不认识就按 16:9（与导出默认一致）。 */
export const canvasSizeOf = (canvas: string | null | undefined): { width: number; height: number } =>
  isCanvasRatio(canvas) ? CANVAS_SIZES[canvas] : CANVAS_SIZES["16:9"];

/** 比例小方框（长边 14px）：模板卡与模板条上示意画幅。 */
export const ratioBoxOf = (canvas: string): { width: number; height: number } => {
  const { width, height } = canvasSizeOf(canvas);
  const scale = 14 / Math.max(width, height);
  return { width: Math.round(width * scale * 10) / 10, height: Math.round(height * scale * 10) / 10 };
};

/**
 * 预览外框的 CSS 变量：外框按画幅留比例，里面的页面按设计稿尺寸渲染后整体缩放。
 * - `--frame-ratio` / `--frame-ratio-n`：外框宽高比（`aspect-ratio` 与限高时的宽度换算都要用）
 * - `--frame-w` / `--frame-h`：页面设计稿尺寸（iframe 按它渲染，再缩放）
 */
export const frameVars = (size: { width: number; height: number }): CSSProperties =>
  ({
    "--frame-w": `${size.width}px`,
    "--frame-h": `${size.height}px`,
    "--frame-ratio": `${size.width} / ${size.height}`,
    "--frame-ratio-n": String(size.width / size.height),
  }) as CSSProperties;
