/**
 * 交付规格：比例（画幅）× 清晰度（分辨率）。
 *
 * 一次创作，多种规格交付：
 * - 比例：16:9 横屏 / 9:16 竖屏 / 1:1 方形 / 4:5 竖版
 * - 分辨率：720P / 1080P（默认）/ 2K / 4K
 *
 * 每种组合都有固定的像素尺寸与规格 key（如 `16x9-1080p`），成片按 key 独立保存，互不覆盖。
 * 这份表是权威定义；前端 `web/src/viewer/specs.ts` 是镜像（前端不 import 服务端代码）。
 */
import type { Canvas } from "./export.ts";

export type Resolution = "720p" | "1080p" | "2k" | "4k";

export const RATIOS: readonly Canvas[] = ["16:9", "9:16", "1:1", "4:5"];
export const RESOLUTIONS: readonly Resolution[] = ["720p", "1080p", "2k", "4k"];
export const DEFAULT_RATIO: Canvas = "16:9";
export const DEFAULT_RESOLUTION: Resolution = "1080p";

export const RATIO_LABELS: Record<Canvas, string> = {
  "16:9": "16:9 横屏",
  "9:16": "9:16 竖屏",
  "1:1": "1:1 方形",
  "4:5": "4:5 竖版",
};

export const RESOLUTION_LABELS: Record<Resolution, string> = {
  "720p": "720P",
  "1080p": "1080P",
  "2k": "2K",
  "4k": "4K",
};

/** 各清晰度的基准边长（短边；4:5 用宽边）。 */
const BASE_SIDE: Record<Resolution, number> = {
  "720p": 720,
  "1080p": 1080,
  "2k": 1440,
  "4k": 2160,
};

export const isResolution = (value: unknown): value is Resolution =>
  typeof value === "string" && (RESOLUTIONS as readonly string[]).includes(value);

export const isRatio = (value: unknown): value is Canvas =>
  typeof value === "string" && (RATIOS as readonly string[]).includes(value);

export const specSizeOf = (ratio: Canvas, resolution: Resolution): { width: number; height: number } => {
  const base = BASE_SIDE[resolution];
  switch (ratio) {
    case "16:9":
      return { width: Math.round((base * 16) / 9), height: base };
    case "9:16":
      return { width: base, height: Math.round((base * 16) / 9) };
    case "1:1":
      return { width: base, height: base };
    case "4:5":
      return { width: base, height: Math.round((base * 5) / 4) };
  }
};

export interface ExportSpec {
  ratio: Canvas;
  resolution: Resolution;
  /** 规格唯一 key，也用作成片文件名后缀，如 `16x9-1080p` */
  key: string;
  width: number;
  height: number;
  /** 展示标签，如 `16:9 横屏 · 1080P` */
  label: string;
}

export const specKeyOf = (ratio: Canvas, resolution: Resolution): string =>
  `${ratio.replace(":", "x")}-${resolution}`;

export const specOf = (ratio: Canvas, resolution: Resolution): ExportSpec => {
  const size = specSizeOf(ratio, resolution);
  return {
    ratio,
    resolution,
    key: specKeyOf(ratio, resolution),
    width: size.width,
    height: size.height,
    label: `${RATIO_LABELS[ratio]} · ${RESOLUTION_LABELS[resolution]}`,
  };
};

/** 解析规格 key（如 `16x9-1080p`）；不合法返回 null。 */
export const parseSpecKey = (key: string): ExportSpec | null => {
  const match = /^(\d+x\d+)-(720p|1080p|2k|4k)$/.exec(key);
  if (!match) return null;
  const ratio = (match[1] ?? "").replace("x", ":");
  const resolution = match[2];
  if (!isRatio(ratio) || !isResolution(resolution)) return null;
  return specOf(ratio, resolution);
};

/** 由实际宽高反查规格（只认表里的精确尺寸）；匹配不上返回 null。 */
export const specOfSize = (width: number | undefined, height: number | undefined): ExportSpec | null => {
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return null;
  for (const ratio of RATIOS) {
    for (const resolution of RESOLUTIONS) {
      const size = specSizeOf(ratio, resolution);
      if (size.width === width && size.height === height) return specOf(ratio, resolution);
    }
  }
  return null;
};
