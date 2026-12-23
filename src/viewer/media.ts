/**
 * 作品实际尺寸探测（Viewer 画布用）：
 * - MP4 成片：直接读文件里的 `moov → trak → tkhd`，拿到真实宽高（不需要 ffprobe）；
 * - 页面：从 `page.html` 里静态读取 `window.__ff.meta` 声明的宽高，读不到再靠自检记录补。
 *
 * 只读、不写项目文件；解析失败一律返回 null，由调用方按优先级回退。
 */
import { open } from "node:fs/promises";
import { CANVAS_PRESETS, type Canvas } from "../render/export.ts";

export interface MediaSize {
  width: number;
  height: number;
}

interface Mp4Box {
  type: string;
  start: number;
  size: number;
  headerSize: number;
}

const readBoxAt = async (
  handle: Awaited<ReturnType<typeof open>>,
  start: number,
  end: number,
): Promise<Mp4Box | null> => {
  if (start + 8 > end) return null;
  const header = Buffer.alloc(16);
  const { bytesRead } = await handle.read(header, 0, 16, start);
  if (bytesRead < 8) return null;
  let size = header.readUInt32BE(0);
  const type = header.toString("latin1", 4, 8);
  let headerSize = 8;
  if (size === 1) {
    if (bytesRead < 16) return null;
    const large = header.readBigUInt64BE(8);
    if (large > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(large);
    headerSize = 16;
  } else if (size === 0) {
    size = end - start;
  }
  if (size < headerSize || start + size > end) return null;
  return { type, start, size, headerSize };
};

const findBox = async (
  handle: Awaited<ReturnType<typeof open>>,
  from: number,
  to: number,
  type: string,
): Promise<Mp4Box | undefined> => {
  let position = from;
  while (position < to) {
    const box = await readBoxAt(handle, position, to);
    if (!box) return undefined;
    if (box.type === type) return box;
    position += box.size;
  }
  return undefined;
};

/** `tkhd` 里的显示宽高（16.16 定点数）：version 0 在偏移 76，version 1 在偏移 88。 */
const readTkhdSize = async (
  handle: Awaited<ReturnType<typeof open>>,
  box: Mp4Box,
): Promise<MediaSize | null> => {
  const payloadStart = box.start + box.headerSize;
  const payloadLength = box.size - box.headerSize;
  if (payloadLength < 84) return null;
  const payload = Buffer.alloc(Math.min(96, payloadLength));
  const { bytesRead } = await handle.read(payload, 0, payload.length, payloadStart);
  if (bytesRead < 84) return null;
  const offset = payload[0] === 1 ? 88 : 76;
  if (bytesRead < offset + 8) return null;
  const codedWidth = Math.round(payload.readUInt32BE(offset) / 65536);
  const codedHeight = Math.round(payload.readUInt32BE(offset + 4) / 65536);
  if (!Number.isFinite(codedWidth) || !Number.isFinite(codedHeight) || codedWidth <= 0 || codedHeight <= 0) return null;
  // 手机拍摄的竖屏视频常是「横向编码 + matrix 旋转」：显示宽高要按旋转矩阵交换（a≈0、d≈0、b≠0）
  const matrixStart = offset - 36;
  const a = payload.readInt32BE(matrixStart);
  const b = payload.readInt32BE(matrixStart + 4);
  const d = payload.readInt32BE(matrixStart + 12);
  const rotated = Math.abs(a) < 655 && Math.abs(d) < 655 && b !== 0;
  return rotated ? { width: codedHeight, height: codedWidth } : { width: codedWidth, height: codedHeight };
};

/** 读 MP4 真实宽高；不是合法 MP4 / 读不到 moov 时返回 null。 */
export const readMp4Size = async (file: string): Promise<MediaSize | null> => {
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    const end = info.size;
    let position = 0;
    while (position + 8 <= end) {
      const box = await readBoxAt(handle, position, end);
      if (!box) return null;
      if (box.type === "moov") {
        const stop = box.start + box.size;
        let child = box.start + box.headerSize;
        while (child < stop) {
          const trak = await readBoxAt(handle, child, stop);
          if (!trak) break;
          if (trak.type === "trak") {
            const tkhd = await findBox(handle, trak.start + trak.headerSize, trak.start + trak.size, "tkhd");
            if (tkhd) {
              const size = await readTkhdSize(handle, tkhd);
              if (size) return size;
            }
          }
          child += trak.size;
        }
        return null;
      }
      position += box.size;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
};

const SIZE_LIMIT = 10000;

const validSize = (width: number, height: number): MediaSize | null =>
  Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width <= SIZE_LIMIT && height <= SIZE_LIMIT
    ? { width, height }
    : null;

/** 从 `page.html` 里静态读 `window.__ff.meta` 的宽高（典型写法：`window.__ff = { meta: { width: 1920, height: 1080, ... } }`）。 */
export const readDeclaredHtmlSize = (html: string): MediaSize | null => {
  let cursor = 0;
  while (cursor < html.length) {
    const ffAt = html.indexOf("__ff", cursor);
    if (ffAt < 0) return null;
    cursor = ffAt + 4;
    const metaMatch = /\bmeta\s*[:=]/.exec(html.slice(ffAt, Math.min(html.length, ffAt + 400)));
    if (!metaMatch) continue;
    const braceStart = html.indexOf("{", ffAt + metaMatch.index + metaMatch[0].length);
    if (braceStart < 0 || braceStart > ffAt + 800) continue;
    // 简单括号配对：meta 对象里最多只有一层嵌套（audio / voice），字符串里的括号忽略掉
    let depth = 0;
    let quote: string | null = null;
    let braceEnd = -1;
    for (let index = braceStart; index < html.length && index < braceStart + 4000; index += 1) {
      const char = html[index];
      if (quote !== null) {
        if (char === "\\") index += 1;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'" || char === "`") {
        quote = char;
        continue;
      }
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          braceEnd = index;
          break;
        }
      }
    }
    if (braceEnd < 0) continue;
    const body = html.slice(braceStart, braceEnd + 1);
    // 顶层属性：width / height（只认数字字面量）
    const widthMatch = /\bwidth\s*:\s*(\d+)\b/.exec(body);
    const heightMatch = /\bheight\s*:\s*(\d+)\b/.exec(body);
    if (!widthMatch || !heightMatch) continue;
    const size = validSize(Number(widthMatch[1]), Number(heightMatch[1]));
    if (size) return size;
  }
  return null;
};

const CANVAS_KEYS: Canvas[] = ["16:9", "9:16", "1:1", "4:5"];

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** 按实际宽高给画幅标签：精确/近似匹配预设就返回 `16:9` / `9:16` 等，否则约分成分数（如 `21:9`）。 */
export const canvasLabelOf = (width: number, height: number, fallback: Canvas): string => {
  if (!(width > 0) || !(height > 0)) return fallback;
  for (const key of CANVAS_KEYS) {
    const preset = CANVAS_PRESETS[key];
    if (preset.width === width && preset.height === height) return key;
  }
  const ratio = width / height;
  for (const key of CANVAS_KEYS) {
    const preset = CANVAS_PRESETS[key];
    if (Math.abs(preset.width / preset.height - ratio) <= 0.01) return key;
  }
  const divisor = gcd(width, height);
  const w = Math.round(width / divisor);
  const h = Math.round(height / divisor);
  if (w <= 64 && h <= 64) return `${w}:${h}`;
  return `${(Math.round(ratio * 100) / 100).toString()}:1`;
};
