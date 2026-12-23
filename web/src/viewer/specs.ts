/**
 * 交付规格（前端镜像）：与 `src/render/specs.ts` 的比例 × 分辨率表保持一致。
 * 前端不 import 服务端代码（避免把 Node 模块带进浏览器包），所以这里保留一份纯数据镜像。
 */

export type Ratio = "16:9" | "9:16" | "1:1" | "4:5";
export type Resolution = "720p" | "1080p" | "2k" | "4k";

export const RATIOS: readonly Ratio[] = ["16:9", "9:16", "1:1", "4:5"];
export const RESOLUTIONS: readonly Resolution[] = ["720p", "1080p", "2k", "4k"];
export const DEFAULT_RATIO: Ratio = "16:9";
export const DEFAULT_RESOLUTION: Resolution = "1080p";

export const RATIO_LABELS: Record<Ratio, string> = {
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

const BASE_SIDE: Record<Resolution, number> = {
  "720p": 720,
  "1080p": 1080,
  "2k": 1440,
  "4k": 2160,
};

export interface ViewerSpec {
  ratio: Ratio;
  resolution: Resolution;
  key: string;
  width: number;
  height: number;
  label: string;
}

export const isRatio = (value: unknown): value is Ratio =>
  typeof value === "string" && (RATIOS as readonly string[]).includes(value);

export const isResolution = (value: unknown): value is Resolution =>
  typeof value === "string" && (RESOLUTIONS as readonly string[]).includes(value);

export const specSizeOf = (ratio: Ratio, resolution: Resolution): { width: number; height: number } => {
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

export const specKeyOf = (ratio: Ratio, resolution: Resolution): string =>
  `${ratio.replace(":", "x")}-${resolution}`;

export const specOf = (ratio: Ratio, resolution: Resolution): ViewerSpec => {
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

export const specOfSize = (width: number | undefined, height: number | undefined): ViewerSpec | null => {
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return null;
  for (const ratio of RATIOS) {
    for (const resolution of RESOLUTIONS) {
      const size = specSizeOf(ratio, resolution);
      if (size.width === width && size.height === height) return specOf(ratio, resolution);
    }
  }
  return null;
};

export const parseSpecKey = (key: string): ViewerSpec | null => {
  const match = /^(\d+x\d+)-(720p|1080p|2k|4k)$/.exec(key);
  if (!match) return null;
  const ratio = (match[1] ?? "").replace("x", ":");
  const resolution = match[2];
  if (!isRatio(ratio) || !isResolution(resolution)) return null;
  return specOf(ratio, resolution);
};
