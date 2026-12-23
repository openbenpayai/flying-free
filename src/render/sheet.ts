/**
 * 页面自检拼图（`preview_sheet` 工具的实现）。
 *
 * 按**导出同一条路径**看页面：同一个 `ChromePage`（虚拟时间 + 拦截外网 + 画幅预设），
 * 按 `planDuration` 算出的成片时长等间隔截 N 帧，再用第二个页面把 N 帧拼成一张图。
 * 所以拼图里看到的就是导出时会看到的画面——画幅、溢出、首屏、时长对不对，一眼能看出来。
 *
 * **只读**：不往项目里写任何东西，截图与拼图都放在系统临时目录，用完删掉。
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInside } from "../shared/path-guard.ts";
import { PAGE_FILE } from "../artifacts.ts";
import { ChromePage, type PageInfo } from "./chrome.ts";
import { findChrome } from "./deps.ts";
import { planDuration, resolveCanvas, type Canvas, type DurationSource } from "./export.ts";

export const SHEET_DEFAULT_FRAMES = 6;
export const SHEET_MAX_FRAMES = 24;
export const SHEET_MAX_GROUPS = 8;
export const SHEET_SAMPLINGS = ["uniform", "scenes", "transitions"] as const;
export type SheetSampling = (typeof SHEET_SAMPLINGS)[number];
/** 拼图宽度（像素）。再大对模型只是多花 token，看不出更多版式问题。 */
export const SHEET_WIDTH = 1600;
const PADDING = 12;
const GAP = 8;
const LABEL_HEIGHT = 22;
const FRAME_QUALITY = 80;
const SHEET_QUALITY = 72;
/** 作品封面取约 40% 时长的一帧：标题与主体通常都已出现，又不是最终定格。 */
const COVER_QUALITY = 82;
const COVER_AT_RATIO = 0.4;

/** 自检只需要 `ChromePage` 的这几样；测试里换成假的。 */
export interface SheetPage {
  readonly blockedRequests: readonly string[];
  readonly pageErrors: readonly string[];
  info(): Promise<PageInfo>;
  /** 在真实 Chrome 中运行布局审计；测试替身省略时只跳过布局审计。 */
  evaluate?<T>(expression: string): Promise<T>;
  /** 把动画时间轴定位到 ms：自检的画面必须和导出逐帧一致 */
  seek(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
  screenshot(options?: { quality?: number }): Promise<Buffer>;
  close(): Promise<void>;
}

export type SheetOpen = (url: string, viewport: { width: number; height: number }, signal?: AbortSignal) => Promise<SheetPage>;

export interface SheetGroupOptions {
  /** 拼图分组名；只用于标识，不影响采样。 */
  name?: string;
  /** 整体采样策略：等间隔、每幕 previewAt 或每个转场边界前后；默认 uniform。 */
  sampling?: SheetSampling;
  /** 等间隔截几帧（1–24，默认 6）；只用于 uniform。 */
  frames?: number;
  /** 指定截图时刻（毫秒，1–24 个，自动排序去重）；与 sampling 的 scenes / transitions 互斥。 */
  timesMs?: number[];
}

export interface SheetOptions {
  projectDir: string;
  /** 入口页面，默认 `page.html` */
  entry?: string;
  /** 截几帧（1–24，默认 6），含首帧与末帧；只用于 uniform 采样 */
  frames?: number;
  /** 指定截图时刻（毫秒，1–24 个，自动排序去重）；与 frames 互斥 */
  timesMs?: number[];
  /** 一次预览多个整体 / 局部组；与顶层 sampling / frames / timesMs 互斥，最多 8 组。 */
  groups?: readonly SheetGroupOptions[];
  /** 整体采样策略：等间隔、每幕 previewAt 或每个转场边界前后；默认 uniform */
  sampling?: SheetSampling;
  /** 不给就按页面声明的 `window.__ff.meta` 画幅，再没有就 16:9 */
  canvas?: Canvas | { width: number; height: number };
  /** 是否额外截取作品封面（默认 true）；定点检查可关闭 */
  includeCover?: boolean;
  signal?: AbortSignal;
  /** 测试用：换掉打开页面的实现（默认真起 headless Chrome） */
  open?: SheetOpen;
}

export interface SheetScene {
  id: string;
  name: string;
  startMs: number;
  endMs: number;
  previewAtMs?: number;
}

export interface SheetCaption {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  sceneId?: string;
}

export interface SheetAudioTrack {
  kind: "voice" | "music" | "sound";
  path: string;
  exists: boolean;
  id?: string;
  sceneId?: string;
  startMs?: number;
  durationMs?: number;
}

export interface SheetCoverage {
  sampling: SheetSampling;
  totalScenes: number;
  coveredScenes: string[];
  omittedScenes: string[];
  transitionBoundariesMs: number[];
  coveredTransitionBoundariesMs: number[];
  omittedTransitionBoundariesMs: number[];
}

export interface SheetRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export const SHEET_LAYOUT_ISSUE_CODES = [
  "root_overflow",
  "content_outside_viewport",
  "clipped_text",
  "caption_orphan",
  "possible_blank_frame",
] as const;
export type SheetLayoutIssueCode = (typeof SHEET_LAYOUT_ISSUE_CODES)[number];

export interface SheetLayoutIssue {
  code: SheetLayoutIssueCode;
  timeMs: number;
  selector: string;
  text?: string;
  sceneId?: string;
  rect?: SheetRect;
}

export interface SheetGroupResult {
  name: string;
  /** true 表示按 timesMs 定点抽查，不刷新整体质量状态。 */
  targeted: boolean;
  sampling: SheetSampling;
  frames: number;
  timesMs: number[];
  coverage: SheetCoverage;
  layoutIssues: SheetLayoutIssue[];
  layoutAuditError?: string;
  image: Buffer;
}

export interface SheetResult {
  entry: string;
  /** 页面视口（导出画幅） */
  width: number;
  height: number;
  frames: number;
  /** 每帧对应的时刻（毫秒） */
  timesMs: number[];
  durationMs: number;
  durationSource: DurationSource;
  /** 导出时会被拦截的外网请求（页面不自包含的信号） */
  blockedRequests: string[];
  /** 页面脚本异常 / console.error */
  pageErrors: string[];
  /** 页面协议声明的场景（无效声明已被忽略） */
  scenes: SheetScene[];
  /** 页面协议声明的字幕 */
  captions: SheetCaption[];
  /** 页面实际声明的全部音频 */
  audioTracks: SheetAudioTrack[];
  /** 页面声明但项目里不存在的音频路径 */
  missingAudio: string[];
  /** 每一帧的可视布局审计结果（同帧重复项已去除） */
  layoutIssues: SheetLayoutIssue[];
  /** 布局审计脚本本身失败时的原因 */
  layoutAuditError?: string;
  /** 本次采样对场景与转场边界的覆盖情况 */
  coverage: SheetCoverage;
  /** 拼图（JPEG） */
  image: Buffer;
  /** 作品封面（代表性一帧，JPEG）；给用户看，和自检拼图 image 分开 */
  cover?: Buffer;
  /** 多组预览时按请求顺序返回各组的独立拼图；顶层字段等于第一组。 */
  groups?: SheetGroupResult[];
}

/** 取样时刻：含 t=0 与成片末尾（末帧 = 动画跑完的最终画面）。 */
export const frameTimes = (count: number, durationMs: number): number[] => {
  if (count <= 1) return [0];
  return Array.from({ length: count }, (_, index) => Math.round((index * durationMs) / (count - 1)));
};

export const isSheetSampling = (value: unknown): value is SheetSampling =>
  typeof value === "string" && (SHEET_SAMPLINGS as readonly string[]).includes(value);

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const declaredScenes = (info: PageInfo): SheetScene[] => {
  if (!Array.isArray(info.scenes)) return [];
  const scenes: SheetScene[] = [];
  for (const raw of info.scenes) {
    if (
      typeof raw.id !== "string" ||
      raw.id.trim() === "" ||
      !finite(raw.startMs) ||
      !finite(raw.endMs) ||
      raw.startMs < 0 ||
      raw.endMs <= raw.startMs
    ) {
      continue;
    }
    const startMs = Math.round(raw.startMs);
    const endMs = Math.round(raw.endMs);
    const previewAtMs =
      finite(raw.previewAtMs) && raw.previewAtMs >= startMs && raw.previewAtMs <= endMs
        ? Math.round(raw.previewAtMs)
        : undefined;
    scenes.push({
      id: raw.id.trim(),
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : raw.id.trim(),
      startMs,
      endMs,
      ...(previewAtMs === undefined ? {} : { previewAtMs }),
    });
  }
  return scenes.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
};

const declaredCaptions = (info: PageInfo): SheetCaption[] => {
  if (!Array.isArray(info.captions)) return [];
  const captions: SheetCaption[] = [];
  for (const raw of info.captions) {
    if (
      typeof raw.id !== "string" ||
      typeof raw.text !== "string" ||
      !finite(raw.startMs) ||
      !finite(raw.endMs) ||
      raw.startMs < 0 ||
      raw.endMs <= raw.startMs
    ) {
      continue;
    }
    captions.push({
      id: raw.id,
      text: raw.text,
      startMs: Math.round(raw.startMs),
      endMs: Math.round(raw.endMs),
      ...(typeof raw.sceneId === "string" && raw.sceneId ? { sceneId: raw.sceneId } : {}),
    });
  }
  return captions.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
};

const samplingTimes = (
  sampling: SheetSampling,
  info: PageInfo,
  durationMs: number,
  count: number,
): number[] => {
  if (sampling === "uniform") return frameTimes(count, durationMs);
  const scenes = declaredScenes(info);
  if (scenes.length === 0) {
    throw new Error(`页面没有声明可用的 window.__ff.scenes，不能使用 ${sampling} 采样；请改用 uniform`);
  }
  let times: number[];
  if (sampling === "scenes") {
    times = scenes.map((scene) => {
      const preview = scene.previewAtMs ?? Math.round(scene.startMs + (scene.endMs - scene.startMs) * 0.3);
      return Math.max(0, Math.min(durationMs, preview));
    });
  } else {
    const boundaries = [
      ...new Set(
        scenes
          .slice(1)
          .map((scene) => scene.startMs)
          .filter((boundary) => boundary > 0 && boundary <= durationMs),
      ),
    ].sort((a, b) => a - b);
    if (boundaries.length === 0) {
      throw new Error("页面声明的场景没有可用转场边界，不能使用 transitions 采样");
    }
    times = boundaries.flatMap((boundary) => [Math.max(0, boundary - 1), Math.min(durationMs, boundary)]);
  }
  const unique = [...new Set(times.map((time) => Math.round(time)))].sort((a, b) => a - b);
  if (unique.length > SHEET_MAX_FRAMES) {
    throw new Error(
      `${sampling} 采样需要 ${unique.length} 帧，超过单次 ${SHEET_MAX_FRAMES} 帧上限；请改用 uniform 或分批用 timesMs 检查`,
    );
  }
  return unique;
};

const samplingCoverage = (
  times: readonly number[],
  durationMs: number,
  scenes: readonly SheetScene[],
  sampling: SheetSampling,
): SheetCoverage => {
  const coveredScenes = scenes
    .filter((scene, index) =>
      times.some(
        (time) =>
          time >= scene.startMs &&
          (time < scene.endMs || (index === scenes.length - 1 && time <= scene.endMs && scene.endMs >= durationMs)),
      ),
    )
    .map((scene) => scene.id);
  const covered = new Set(coveredScenes);
  const boundaries = [
    ...new Set(
      scenes
        .slice(1)
        .map((scene) => scene.startMs)
        .filter((boundary) => boundary > 0 && boundary < durationMs),
    ),
  ].sort((a, b) => a - b);
  const coveredBoundaries = boundaries.filter((boundary) => times.some((time) => Math.abs(time - boundary) <= 1));
  const coveredBoundarySet = new Set(coveredBoundaries);
  return {
    sampling,
    totalScenes: scenes.length,
    coveredScenes,
    omittedScenes: scenes.filter((scene) => !covered.has(scene.id)).map((scene) => scene.id),
    transitionBoundariesMs: boundaries,
    coveredTransitionBoundariesMs: coveredBoundaries,
    omittedTransitionBoundariesMs: boundaries.filter((boundary) => !coveredBoundarySet.has(boundary)),
  };
};

const audioPathExists = async (projectDir: string, path: string): Promise<boolean> => {
  if (path.startsWith("data:")) return true;
  if (/^(?:https?:|\/\/)/i.test(path)) return false;
  try {
    const target = await resolveInside(projectDir, path);
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
};

const audioTracksOf = async (
  projectDir: string,
  info: PageInfo,
): Promise<{ tracks: SheetAudioTrack[]; missing: string[] }> => {
  const audio = info.ffMeta?.audio;
  if (!audio) return { tracks: [], missing: [] };
  const tracks: SheetAudioTrack[] = [];
  const missing = new Set<string>();
  const push = async (
    kind: SheetAudioTrack["kind"],
    raw: {
      id?: string;
      sceneId?: string;
      path: string;
      startMs?: number;
      durationMs?: number;
    },
  ): Promise<void> => {
    const path = raw.path.trim();
    if (!path) return;
    const exists = await audioPathExists(projectDir, path);
    if (!exists) missing.add(path);
    tracks.push({
      kind,
      path,
      exists,
      ...(raw.id ? { id: raw.id } : {}),
      ...(raw.sceneId ? { sceneId: raw.sceneId } : {}),
      ...(finite(raw.startMs) ? { startMs: Math.round(raw.startMs) } : {}),
      ...(finite(raw.durationMs) && raw.durationMs > 0 ? { durationMs: Math.round(raw.durationMs) } : {}),
    });
  };
  for (const voice of Array.isArray(audio.voice) ? audio.voice : []) {
    if (typeof voice.path !== "string") continue;
    await push("voice", {
      path: voice.path,
      ...(typeof voice.id === "string" ? { id: voice.id } : {}),
      ...(typeof voice.sceneId === "string" ? { sceneId: voice.sceneId } : {}),
      ...(finite(voice.startMs) ? { startMs: voice.startMs } : {}),
      ...(finite(voice.durationMs) ? { durationMs: voice.durationMs } : {}),
    });
  }
  if (audio.music && typeof audio.music.path === "string") {
    await push("music", { path: audio.music.path });
  }
  for (const sound of Array.isArray(audio.sounds) ? audio.sounds : []) {
    if (typeof sound.path !== "string") continue;
    await push("sound", {
      path: sound.path,
      ...(typeof sound.id === "string" ? { id: sound.id } : {}),
      ...(typeof sound.sceneId === "string" ? { sceneId: sound.sceneId } : {}),
      ...(finite(sound.startMs) ? { startMs: sound.startMs } : {}),
      ...(finite(sound.durationMs) ? { durationMs: sound.durationMs } : {}),
    });
  }
  return { tracks, missing: [...missing] };
};

const LAYOUT_AUDIT_SCRIPT = `(() => {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const issues = [];
  const seen = new Set();
  const maxIssues = 40;
  const roundRect = (rect) => ({
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
    width: Math.round(rect.width),
    height: Math.round(rect.height)
  });
  const selectorOf = (element) => {
    const tag = element.tagName ? element.tagName.toLowerCase() : "element";
    const id = element.id ? "#" + element.id : "";
    const className = typeof element.className === "string" && element.className.trim()
      ? "." + element.className.trim().split(/\\s+/)[0]
      : "";
    const scene = element.closest && element.closest("[data-scene-id]");
    const scenePrefix = scene && scene !== element
      ? "[data-scene-id=\\"" + scene.getAttribute("data-scene-id") + "\\"] "
      : "";
    return scenePrefix + tag + id + className;
  };
  const isVisible = (element) => {
    if (!element || element.closest("[data-ff-keepalive]")) return false;
    const tag = element.tagName ? element.tagName.toLowerCase() : "";
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template" || tag === "option") return false;
    let current = element;
    while (current && current.nodeType === 1) {
      const style = getComputedStyle(current);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        Number(style.opacity) < 0.05
      ) return false;
      current = current.parentElement;
    }
    const rect = element.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  };
  const add = (code, element, rect, text) => {
    if (issues.length >= maxIssues) return;
    const selector = selectorOf(element);
    const normalizedText = text ? text.slice(0, 120) : undefined;
    const key = code + "\\u0000" + selector + "\\u0000" + (normalizedText || "");
    if (seen.has(key)) return;
    seen.add(key);
    const scene = element.closest && element.closest("[data-scene-id]");
    issues.push({
      code,
      selector,
      ...(normalizedText ? { text: normalizedText } : {}),
      ...(scene ? { sceneId: scene.getAttribute("data-scene-id") } : {}),
      ...(rect ? { rect: roundRect(rect) } : {})
    });
  };
  if (!document.body) return issues;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = String(node.nodeValue || "").replace(/\\s+/g, " ").trim();
    const element = node.parentElement;
    if (text && element && isVisible(element)) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width >= 1 && rect.height >= 1);
      for (const rect of rects) {
        const intersects =
          rect.right > 0 && rect.bottom > 0 && rect.left < viewportWidth && rect.top < viewportHeight;
        if (!intersects) continue;
        if (
          rect.left < -2 ||
          rect.top < -2 ||
          rect.right > viewportWidth + 2 ||
          rect.bottom > viewportHeight + 2
        ) {
          add("content_outside_viewport", element, rect, text);
        }
      }
      let ancestor = element;
      while (ancestor && ancestor !== document.documentElement) {
        const style = getComputedStyle(ancestor);
        const clipsX = style.overflowX === "hidden" || style.overflowX === "clip";
        const clipsY = style.overflowY === "hidden" || style.overflowY === "clip";
        if (clipsX || clipsY) {
          const box = ancestor.getBoundingClientRect();
          const clipped = rects.some((rect) => {
            const intersects =
              rect.right > 0 && rect.bottom > 0 && rect.left < viewportWidth && rect.top < viewportHeight;
            if (!intersects) return false;
            return (
              (clipsX && (rect.left < box.left - 2 || rect.right > box.right + 2)) ||
              (clipsY && (rect.top < box.top - 2 || rect.bottom > box.bottom + 2))
            );
          });
          if (clipped) {
            add("clipped_text", element, rects[0], text);
            break;
          }
        }
        ancestor = ancestor.parentElement;
      }
    }
    node = walker.nextNode();
  }
  /* 字幕孤字：框架的字幕层已经默认正确排版，自定义样式仍可能把末行挤成一两个字。 */
  const captionBox = document.getElementById("ff-captions");
  const captionText = document.getElementById("ff-captions-text");
  if (captionBox && captionText && !captionBox.hasAttribute("hidden") && isVisible(captionBox)) {
    const raw = String(captionText.textContent || "").trim();
    const chars = Array.from(raw);
    const textNode = captionText.firstChild;
    if (chars.length >= 6 && textNode && textNode.nodeType === 3) {
      const range = document.createRange();
      let lineTop = null;
      let lines = 0;
      let lastLineChars = 0;
      for (let index = 0; index < chars.length; index += 1) {
        range.setStart(textNode, index);
        range.setEnd(textNode, index + 1);
        const rect = range.getClientRects()[0];
        if (!rect || rect.width < 1) continue;
        const top = Math.round(rect.top);
        if (lineTop === null || Math.abs(top - lineTop) > 2) {
          lineTop = top;
          lines += 1;
          lastLineChars = 0;
        }
        if (chars[index].trim()) lastLineChars += 1;
      }
      if (lines >= 2 && lastLineChars <= 2) {
        add("caption_orphan", captionBox, captionBox.getBoundingClientRect(), raw);
      }
    }
  }
  /* 疑似空白帧：只报"这一帧几乎没有任何可见内容"，黑场是否刻意由 Agent 判断。 */
  {
    const active = Array.from(document.querySelectorAll(".ff-scene")).filter((node) => !node.hasAttribute("hidden"));
    const scope = active[0] || document.body;
    let visibleChars = 0;
    if (scope) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      while (textNode && visibleChars < 2) {
        const value = String(textNode.nodeValue || "").trim();
        if (value && textNode.parentElement && isVisible(textNode.parentElement)) visibleChars += Array.from(value).length;
        textNode = walker.nextNode();
      }
    }
    let media = 0;
    if (scope && visibleChars < 2) {
      for (const node of scope.querySelectorAll("img, svg, canvas, video, picture")) {
        if (!isVisible(node)) continue;
        const box = node.getBoundingClientRect();
        if (box.width >= 8 && box.height >= 8) {
          media += 1;
          break;
        }
      }
    }
    if (scope && visibleChars < 2 && media === 0) {
      add("possible_blank_frame", scope, scope.getBoundingClientRect(), "");
    }
  }
  const controls = document.querySelectorAll("button, input, select, textarea, a[href], [role='button']");
  for (const control of controls) {
    if (!isVisible(control)) continue;
    const rect = control.getBoundingClientRect();
    const intersects =
      rect.right > 0 && rect.bottom > 0 && rect.left < viewportWidth && rect.top < viewportHeight;
    if (
      intersects &&
      (rect.left < -2 || rect.top < -2 || rect.right > viewportWidth + 2 || rect.bottom > viewportHeight + 2)
    ) {
      add("content_outside_viewport", control, rect, control.getAttribute("aria-label") || control.textContent || "");
    }
  }
  const root = document.documentElement;
  const body = document.body;
  const scrollWidth = Math.max(root.scrollWidth, body ? body.scrollWidth : 0);
  const scrollHeight = Math.max(root.scrollHeight, body ? body.scrollHeight : 0);
  const rootOverflow = scrollWidth > root.clientWidth + 2 || scrollHeight > root.clientHeight + 2;
  if (rootOverflow && issues.length > 0) {
    add("root_overflow", root, { left: 0, top: 0, right: scrollWidth, bottom: scrollHeight, width: scrollWidth, height: scrollHeight }, "");
  }
  return issues;
})()`;

const layoutIssuesOf = (value: unknown, timeMs: number): SheetLayoutIssue[] => {
  if (!Array.isArray(value)) return [];
  const output: SheetLayoutIssue[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const code = item.code;
    if (typeof code !== "string" || !(SHEET_LAYOUT_ISSUE_CODES as readonly string[]).includes(code)) {
      continue;
    }
    if (typeof item.selector !== "string" || item.selector.trim() === "") continue;
    const rawRect =
      typeof item.rect === "object" && item.rect !== null && !Array.isArray(item.rect)
        ? (item.rect as Record<string, unknown>)
        : undefined;
    const rect =
      rawRect &&
      finite(rawRect.left) &&
      finite(rawRect.top) &&
      finite(rawRect.right) &&
      finite(rawRect.bottom) &&
      finite(rawRect.width) &&
      finite(rawRect.height)
        ? {
            left: Math.round(rawRect.left),
            top: Math.round(rawRect.top),
            right: Math.round(rawRect.right),
            bottom: Math.round(rawRect.bottom),
            width: Math.round(rawRect.width),
            height: Math.round(rawRect.height),
          }
        : undefined;
    output.push({
      code: code as SheetLayoutIssueCode,
      timeMs,
      selector: item.selector.slice(0, 180),
      ...(typeof item.text === "string" && item.text.trim() ? { text: item.text.trim().slice(0, 160) } : {}),
      ...(typeof item.sceneId === "string" && item.sceneId ? { sceneId: item.sceneId } : {}),
      ...(rect === undefined ? {} : { rect }),
    });
  }
  return output.slice(0, 40);
};

export interface SheetLayout {
  cols: number;
  rows: number;
  cellWidth: number;
  imageHeight: number;
  cellHeight: number;
  width: number;
  height: number;
}

/** 拼图网格：列数取 √N 向上取整，每格保持页面画幅的比例。 */
export const sheetLayout = (count: number, viewport: { width: number; height: number }): SheetLayout => {
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / cols);
  const cellWidth = Math.floor((SHEET_WIDTH - PADDING * 2 - GAP * (cols - 1)) / cols);
  const imageHeight = Math.max(1, Math.round((cellWidth * viewport.height) / viewport.width));
  const cellHeight = imageHeight + LABEL_HEIGHT;
  return {
    cols,
    rows,
    cellWidth,
    imageHeight,
    cellHeight,
    width: SHEET_WIDTH,
    height: PADDING * 2 + rows * cellHeight + GAP * (rows - 1),
  };
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

/** 拼图页面：每格一张截图 + 时刻标签。文件名与标签都由本模块生成，仍然转义一遍。 */
export const sheetHtml = (shots: { file: string; label: string }[], layout: SheetLayout, title: string): string => {
  const cells = shots
    .map(
      (shot) =>
        `<figure><img src="${escapeHtml(shot.file)}" alt="${escapeHtml(shot.label)}"><figcaption>${escapeHtml(shot.label)}</figcaption></figure>`,
    )
    .join("");
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
html,body{margin:0;background:#16161a;color:#e5e5ea;font:13px/1.4 -apple-system,"PingFang SC","Helvetica Neue",sans-serif}
.grid{display:grid;grid-template-columns:repeat(${layout.cols},${layout.cellWidth}px);gap:${GAP}px;padding:${PADDING}px}
figure{margin:0;width:${layout.cellWidth}px}
img{display:block;width:${layout.cellWidth}px;height:${layout.imageHeight}px;background:#000;outline:1px solid #3a3a44}
figcaption{height:${LABEL_HEIGHT}px;line-height:${LABEL_HEIGHT}px;color:#a1a1aa;white-space:nowrap;overflow:hidden}
</style><div class="grid">${cells}</div>`;
};

const systemOpen = (): SheetOpen => {
  const chromePath = findChrome();
  if (!chromePath) {
    throw new Error("自检需要 headless Chrome，没找到：安装 Google Chrome / Chromium / Edge，或用 FF_CHROME_PATH 指定可执行文件路径。");
  }
  const noSandbox = process.env.FF_CHROME_NO_SANDBOX === "1";
  return (url, viewport, signal) =>
    ChromePage.open(url, {
      chromePath,
      width: viewport.width,
      height: viewport.height,
      ...(signal === undefined ? {} : { signal }),
      ...(noSandbox ? { noSandbox: true } : {}),
    });
};

interface NormalizedGroup {
  name: string;
  targeted: boolean;
  sampling: SheetSampling;
  frames: number;
  timesMs?: number[];
}

const normalizeGroup = (
  input: SheetGroupOptions,
  index: number,
  count: number,
): NormalizedGroup => {
  if (input.frames !== undefined && input.timesMs !== undefined) {
    throw new Error(`第 ${index + 1} 组：frames 与 timesMs 不能同时传入`);
  }
  const sampling = input.sampling ?? "uniform";
  if (!isSheetSampling(sampling)) {
    throw new Error(`第 ${index + 1} 组 sampling 只能是 ${SHEET_SAMPLINGS.join(" / ")}（收到 ${String(sampling)}）`);
  }
  if (input.timesMs !== undefined && sampling !== "uniform") {
    throw new Error(`第 ${index + 1} 组：timesMs 与 sampling 的 scenes / transitions 模式不能同时使用`);
  }
  if (input.timesMs === undefined && sampling !== "uniform" && input.frames !== undefined) {
    throw new Error(`第 ${index + 1} 组：sampling=${sampling} 由场景时间轴决定帧数与时刻，不能同时传 frames`);
  }
  const frames = input.frames ?? SHEET_DEFAULT_FRAMES;
  if (
    input.timesMs === undefined &&
    sampling === "uniform" &&
    (!Number.isInteger(frames) || frames < 1 || frames > SHEET_MAX_FRAMES)
  ) {
    throw new Error(`第 ${index + 1} 组：帧数要在 1–${SHEET_MAX_FRAMES} 之间（收到 ${frames}）`);
  }
  if (input.timesMs !== undefined) {
    if (input.timesMs.length < 1 || input.timesMs.length > SHEET_MAX_FRAMES) {
      throw new Error(
        `第 ${index + 1} 组：timesMs 要包含 1–${SHEET_MAX_FRAMES} 个时间点（收到 ${input.timesMs.length} 个）`,
      );
    }
    if (input.timesMs.some((time) => !Number.isInteger(time) || time < 0)) {
      throw new Error(`第 ${index + 1} 组：timesMs 的每个时间点都必须是非负整数毫秒`);
    }
  }
  return {
    name: input.name?.trim() || (count > 1 ? `第 ${index + 1} 组` : "整体"),
    targeted: input.timesMs !== undefined,
    sampling,
    frames,
    ...(input.timesMs === undefined
      ? {}
      : { timesMs: [...new Set(input.timesMs)].sort((a, b) => a - b) }),
  };
};

const normalizeGroups = (options: SheetOptions): NormalizedGroup[] => {
  if (options.groups !== undefined) {
    if (options.sampling !== undefined || options.frames !== undefined || options.timesMs !== undefined) {
      throw new Error("groups 与顶层 sampling / frames / timesMs 不能同时传入");
    }
    if (options.groups.length < 1 || options.groups.length > SHEET_MAX_GROUPS) {
      throw new Error(`groups 要包含 1–${SHEET_MAX_GROUPS} 组（收到 ${options.groups.length} 组）`);
    }
    return options.groups.map((group, index) => normalizeGroup(group, index, options.groups?.length ?? 0));
  }
  return [
    normalizeGroup(
      {
        name: "整体",
        ...(options.sampling === undefined ? {} : { sampling: options.sampling }),
        ...(options.frames === undefined ? {} : { frames: options.frames }),
        ...(options.timesMs === undefined ? {} : { timesMs: options.timesMs }),
      },
      0,
      1,
    ),
  ];
};

export const previewSheet = async (options: SheetOptions): Promise<SheetResult> => {
  const requestedGroups = normalizeGroups(options);
  const entry = options.entry ?? PAGE_FILE;
  const entryPath = await resolveInside(options.projectDir, entry);
  if (!existsSync(entryPath)) throw new Error(`项目里还没有 ${entry}，先写出页面再自检。`);
  if (options.signal?.aborted) throw new Error("已取消");

  const open = options.open ?? systemOpen();
  const url = pathToFileURL(entryPath).href;
  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-"));

  try {
    let viewport = resolveCanvas(options.canvas);
    let page = await open(url, viewport, options.signal);
    let info!: PageInfo;
    let plan: ReturnType<typeof planDuration>;
    let resolvedGroups: Array<NormalizedGroup & { times: number[] }>;
    let times: number[];
    let blockedRequests: string[];
    let pageErrors: string[];
    let cover: Buffer | undefined;
    const allLayoutIssues: SheetLayoutIssue[] = [];
    let layoutAuditError: string | undefined;
    try {
      info = await page.info();
      // 页面自己声明了画布（window.__ff.meta）且调用方没指定画幅：按页面的来（与导出一致）
      const declared = { width: info.ffMeta?.width, height: info.ffMeta?.height };
      if (options.canvas === undefined && declared.width && declared.height) {
        const next = resolveCanvas({ width: declared.width, height: declared.height });
        if (next.width !== viewport.width || next.height !== viewport.height) {
          await page.close();
          viewport = next;
          page = await open(url, viewport, options.signal);
          info = await page.info();
        }
      }
      plan = planDuration(info);
      resolvedGroups = requestedGroups.map((group) => {
        const groupTimes =
          group.timesMs === undefined
            ? samplingTimes(group.sampling, info, plan.durationMs, group.frames)
            : group.timesMs;
        if (group.timesMs !== undefined) {
          const outOfRange = groupTimes.find((time) => time > plan.durationMs);
          if (outOfRange !== undefined) {
            throw new Error(`${group.name}：timesMs 中的 ${outOfRange}ms 超出成片时长 ${plan.durationMs}ms`);
          }
        }
        return { ...group, times: groupTimes };
      });
      times = [...new Set(resolvedGroups.flatMap((group) => group.times))].sort((a, b) => a - b);
      let canAuditLayout = typeof page.evaluate === "function";
      for (let index = 0; index < times.length; index += 1) {
        if (options.signal?.aborted) throw new Error("已取消");
        const delta = (times[index] ?? 0) - (times[index - 1] ?? 0);
        if (delta > 0) await page.advance(delta);
        // 和导出一致：先定位到这一帧的时间点，再截图
        await page.seek(times[index] ?? 0);
        if (canAuditLayout) {
          try {
            const raw = await page.evaluate?.(LAYOUT_AUDIT_SCRIPT);
            const found = layoutIssuesOf(raw, times[index] ?? 0);
            for (const issue of found) {
              if (allLayoutIssues.length >= 120) break;
              allLayoutIssues.push(issue);
            }
          } catch (error) {
            layoutAuditError = error instanceof Error ? error.message : String(error);
            canAuditLayout = false;
          }
        }
        await writeFile(join(dir, `shot-${index}.jpg`), await page.screenshot({ quality: FRAME_QUALITY }));
      }
      if (options.includeCover !== false && resolvedGroups.some((group) => group.timesMs === undefined)) {
        // 作品封面：另截一帧代表性画面（确定性 seek，不放拼图里）
        await page.seek(Math.round(plan.durationMs * COVER_AT_RATIO));
        cover = await page.screenshot({ quality: COVER_QUALITY });
      }
      blockedRequests = [...page.blockedRequests];
      pageErrors = [...page.pageErrors];
    } finally {
      await page.close();
    }

    const scenes = declaredScenes(info);
    const captions = declaredCaptions(info);
    const audio = await audioTracksOf(options.projectDir, info);
    const timeIndexes = new Map(times.map((time, index) => [time, index]));
    const groups: SheetGroupResult[] = [];
    for (let groupIndex = 0; groupIndex < resolvedGroups.length; groupIndex += 1) {
      const group = resolvedGroups[groupIndex] as NormalizedGroup & { times: number[] };
      const layout = sheetLayout(group.times.length, viewport);
      const shots = group.times.map((time) => ({
        file: `shot-${timeIndexes.get(time)}.jpg`,
        label: group.timesMs === undefined ? `t=${(time / 1000).toFixed(1)}s` : `t=${time}ms`,
      }));
      const sheetFile = resolvedGroups.length === 1 ? "sheet.html" : `sheet-${groupIndex}.html`;
      await writeFile(join(dir, sheetFile), sheetHtml(shots, layout, entry), "utf8");
      const sheet = await open(
        pathToFileURL(join(dir, sheetFile)).href,
        { width: layout.width, height: layout.height },
        options.signal,
      );
      let image: Buffer;
      try {
        image = await sheet.screenshot({ quality: SHEET_QUALITY });
      } finally {
        await sheet.close();
      }
      const groupTimes = new Set(group.times);
      const layoutIssues = allLayoutIssues.filter((issue) => groupTimes.has(issue.timeMs));
      groups.push({
        name: group.name,
        targeted: group.targeted,
        sampling: group.sampling,
        frames: group.times.length,
        timesMs: group.times,
        coverage: samplingCoverage(group.times, plan.durationMs, scenes, group.sampling),
        layoutIssues,
        ...(layoutAuditError === undefined ? {} : { layoutAuditError }),
        image,
      });
    }

    const first = groups[0] as SheetGroupResult;
    return {
      entry,
      width: viewport.width,
      height: viewport.height,
      frames: first.frames,
      timesMs: first.timesMs,
      durationMs: plan.durationMs,
      durationSource: plan.source,
      blockedRequests,
      pageErrors,
      scenes,
      captions,
      audioTracks: audio.tracks,
      missingAudio: audio.missing,
      layoutIssues: first.layoutIssues,
      ...(first.layoutAuditError === undefined ? {} : { layoutAuditError: first.layoutAuditError }),
      coverage: first.coverage,
      image: first.image,
      ...(cover === undefined ? {} : { cover }),
      ...(options.groups === undefined ? {} : { groups }),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
