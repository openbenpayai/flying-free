/**
 * 作品播放协议（前端侧）：与注入到作品 HTML 的播放运行时（src/viewer/player-runtime.ts）对齐。
 *
 * 协议声明在作品页面的 `window.__ff` 上：
 * - `mode`: `timeline`（时间线动画，默认）| `pages`（分页演示）| `interactive`（自由交互）
 * - `meta.durationMs` / `durationMs`：总时长
 * - `scenes`: 分镜 / 分页列表（`name`、`startMs`、`endMs`、`previewAtMs`）
 * - `seek(t)` / `goToScene(id, index)` / `reset()`：播放定位、跳幕、重置
 * - `capabilities`: 声明支持的能力（autoplay / interactive / reset 等）
 *
 * Viewer 通过 sandbox iframe 的 postMessage 与运行时通信，不直接访问页面内部状态。
 */

export type PlayerMode = "timeline" | "pages" | "interactive";

export interface PlayerScene {
  id: string;
  name: string;
  startMs: number;
  endMs: number;
  previewAtMs: number;
}

export interface PlayerCapabilities {
  timeline: boolean;
  pages: boolean;
  interactive: boolean;
  reset: boolean;
}

export interface PlayerProtocol {
  version: number;
  mode: PlayerMode;
  durationMs: number;
  scenes: PlayerScene[];
  capabilities: PlayerCapabilities;
  hasAudio: boolean;
}

export const EMPTY_PROTOCOL: PlayerProtocol = {
  version: 2,
  mode: "interactive",
  durationMs: 0,
  scenes: [],
  capabilities: { timeline: false, pages: false, interactive: true, reset: false },
  hasAudio: false,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteNumber = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const parseScenes = (raw: unknown): PlayerScene[] => {
  if (!Array.isArray(raw)) return [];
  const scenes: PlayerScene[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) return;
    // 缺时间的场景（常见于分页演示）按序号占位，与运行时一致
    const startMs = Math.max(0, finiteNumber(item.startMs, finiteNumber(item.start, finiteNumber(item.from, index))));
    const endMs = Math.max(startMs, finiteNumber(item.endMs, finiteNumber(item.end, finiteNumber(item.to, startMs))));
    const previewAtMs = Math.min(endMs, Math.max(startMs, finiteNumber(item.previewAtMs, startMs)));
    const name =
      typeof item.name === "string" && item.name.trim() !== ""
        ? item.name
        : typeof item.title === "string" && item.title.trim() !== ""
          ? item.title
          : `第 ${index + 1} 幕`;
    const id = item.id !== undefined && item.id !== null ? String(item.id) : `scene-${index + 1}`;
    scenes.push({ id, name, startMs, endMs, previewAtMs });
  });
  scenes.sort((a, b) => a.startMs - b.startMs);
  return scenes;
};

/** 校验并规整页面运行时上报的协议；不合法返回 null。 */
export const parsePlayerProtocol = (raw: unknown): PlayerProtocol | null => {
  if (!isRecord(raw)) return null;
  const mode: PlayerMode =
    raw.mode === "timeline" || raw.mode === "pages" || raw.mode === "interactive"
      ? raw.mode
      : "interactive";
  const capsRaw = isRecord(raw.capabilities) ? raw.capabilities : {};
  const scenes = parseScenes(raw.scenes);
  const durationMs = Math.max(0, finiteNumber(raw.durationMs, 0));
  const capabilities: PlayerCapabilities = {
    timeline: capsRaw.timeline === true,
    pages: capsRaw.pages === true || mode === "pages",
    interactive: capsRaw.interactive === true || mode === "interactive",
    reset: capsRaw.reset === true,
  };
  return {
    version: finiteNumber(raw.version, 2),
    mode,
    durationMs: mode === "pages" ? 0 : durationMs,
    scenes: mode === "pages" ? scenes.map((scene, index) => ({ ...scene, startMs: index, endMs: index, previewAtMs: index })) : scenes,
    capabilities,
    hasAudio: raw.hasAudio === true,
  };
};

export const sameProtocol = (a: PlayerProtocol, b: PlayerProtocol): boolean =>
  a.mode === b.mode &&
  a.durationMs === b.durationMs &&
  a.hasAudio === b.hasAudio &&
  a.capabilities.timeline === b.capabilities.timeline &&
  a.capabilities.pages === b.capabilities.pages &&
  a.capabilities.interactive === b.capabilities.interactive &&
  a.capabilities.reset === b.capabilities.reset &&
  a.scenes.length === b.scenes.length &&
  a.scenes.every(
    (scene, index) =>
      scene.id === b.scenes[index]?.id &&
      scene.name === b.scenes[index]?.name &&
      scene.startMs === b.scenes[index]?.startMs &&
      scene.endMs === b.scenes[index]?.endMs &&
      scene.previewAtMs === b.scenes[index]?.previewAtMs,
  );

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** 毫秒 → `mm:ss`。 */
export const formatTime = (ms: number): string => {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
};

/** 当前时刻落在哪一幕；不在任何一幕内返回 -1。 */
export const sceneIndexAt = (scenes: readonly PlayerScene[], timeMs: number): number => {
  if (scenes.length === 0) return -1;
  const hit = scenes.findIndex((scene) => timeMs >= scene.startMs && timeMs < scene.endMs);
  if (hit >= 0) return hit;
  const last = scenes[scenes.length - 1];
  return last !== undefined && timeMs >= last.startMs ? scenes.length - 1 : -1;
};

export const clampMs = (ms: number, durationMs: number): number => {
  const value = Number.isFinite(ms) ? ms : 0;
  if (value < 0) return 0;
  if (durationMs > 0 && value > durationMs) return durationMs;
  return value;
};

/**
 * 成片（MP4）里的章节：沿用页面的 scenes；分页演示（pages）没有时间信息时按总时长等分，
 * 这样导出的成片也能上一幕 / 下一幕跳转。
 */
export const videoScenesOf = (protocol: PlayerProtocol | null, durationMs: number): PlayerScene[] => {
  if (!protocol || protocol.scenes.length === 0) return [];
  if (protocol.mode !== "pages") return protocol.scenes;
  if (durationMs <= 0) return [];
  const count = protocol.scenes.length;
  return protocol.scenes.map((scene, index) => {
    const startMs = (durationMs * index) / count;
    const endMs = (durationMs * (index + 1)) / count;
    return { ...scene, startMs, endMs, previewAtMs: startMs };
  });
};
