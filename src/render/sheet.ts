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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInside } from "../agent/tools/path-guard.ts";
import { PAGE_FILE } from "../artifacts.ts";
import { ChromePage, type PageInfo } from "./chrome.ts";
import { findChrome } from "./deps.ts";
import { planDuration, resolveCanvas, type Canvas, type DurationSource } from "./export.ts";

export const SHEET_DEFAULT_FRAMES = 6;
export const SHEET_MAX_FRAMES = 12;
/** 拼图宽度（像素）。再大对模型只是多花 token，看不出更多版式问题。 */
export const SHEET_WIDTH = 1600;
const PADDING = 12;
const GAP = 8;
const LABEL_HEIGHT = 22;
const FRAME_QUALITY = 80;
const SHEET_QUALITY = 72;

/** 自检只需要 `ChromePage` 的这几样；测试里换成假的。 */
export interface SheetPage {
  readonly blockedRequests: readonly string[];
  readonly pageErrors: readonly string[];
  info(): Promise<PageInfo>;
  /** 把动画时间轴定位到 ms：自检的画面必须和导出逐帧一致 */
  seek(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
  screenshot(options?: { quality?: number }): Promise<Buffer>;
  close(): Promise<void>;
}

export type SheetOpen = (url: string, viewport: { width: number; height: number }, signal?: AbortSignal) => Promise<SheetPage>;

export interface SheetOptions {
  projectDir: string;
  /** 入口页面，默认 `page.html` */
  entry?: string;
  /** 截几帧（1–12，默认 6），含首帧与末帧 */
  frames?: number;
  /** 不给就按页面声明的 `window.__ff.meta` 画幅，再没有就 16:9 */
  canvas?: Canvas | { width: number; height: number };
  signal?: AbortSignal;
  /** 测试用：换掉打开页面的实现（默认真起 headless Chrome） */
  open?: SheetOpen;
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
  /** 拼图（JPEG） */
  image: Buffer;
}

/** 取样时刻：含 t=0 与成片末尾（末帧 = 动画跑完的最终画面）。 */
export const frameTimes = (count: number, durationMs: number): number[] => {
  if (count <= 1) return [0];
  return Array.from({ length: count }, (_, index) => Math.round((index * durationMs) / (count - 1)));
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

export const previewSheet = async (options: SheetOptions): Promise<SheetResult> => {
  const count = options.frames ?? SHEET_DEFAULT_FRAMES;
  if (!Number.isInteger(count) || count < 1 || count > SHEET_MAX_FRAMES) {
    throw new Error(`帧数要在 1–${SHEET_MAX_FRAMES} 之间（收到 ${count}）`);
  }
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
    let plan: ReturnType<typeof planDuration>;
    let times: number[];
    let blockedRequests: string[];
    let pageErrors: string[];
    try {
      let info = await page.info();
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
      times = frameTimes(count, plan.durationMs);
      for (let index = 0; index < times.length; index += 1) {
        if (options.signal?.aborted) throw new Error("已取消");
        const delta = (times[index] ?? 0) - (times[index - 1] ?? 0);
        if (delta > 0) await page.advance(delta);
        // 和导出一致：先定位到这一帧的时间点，再截图
        await page.seek(times[index] ?? 0);
        await writeFile(join(dir, `shot-${index}.jpg`), await page.screenshot({ quality: FRAME_QUALITY }));
      }
      blockedRequests = [...page.blockedRequests];
      pageErrors = [...page.pageErrors];
    } finally {
      await page.close();
    }

    const layout = sheetLayout(count, viewport);
    const shots = times.map((time, index) => ({ file: `shot-${index}.jpg`, label: `t=${(time / 1000).toFixed(1)}s` }));
    await writeFile(join(dir, "sheet.html"), sheetHtml(shots, layout, entry), "utf8");

    const sheet = await open(pathToFileURL(join(dir, "sheet.html")).href, { width: layout.width, height: layout.height }, options.signal);
    let image: Buffer;
    try {
      image = await sheet.screenshot({ quality: SHEET_QUALITY });
    } finally {
      await sheet.close();
    }

    return {
      entry,
      width: viewport.width,
      height: viewport.height,
      frames: count,
      timesMs: times,
      durationMs: plan.durationMs,
      durationSource: plan.source,
      blockedRequests,
      pageErrors,
      image,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
