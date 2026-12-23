/**
 * 无浏览器静态读取单页 `page.html` 的声明信息。
 *
 * 只解析 `window.__ff.meta` 里的数字时长与音频路径（`path: "assets/..."`），
 * 不执行页面脚本、不启动 Chrome。解析失败一律返回空结果，交给调用方降级。
 */

export interface StaticPageInfo {
  /** 显式声明的作品时长（毫秒）：`window.__ff.meta.durationMs` > `data-duration-ms` */
  durationMs?: number;
  /** 页面 `meta.audio` 中声明的全部音频路径（保留重复与顺序） */
  audioPaths: string[];
}

let urlAttrRe: RegExp | undefined;
const audioAttrRe = (): RegExp => {
  urlAttrRe ??= /\b(?:src|data-src|poster|href)\s*=\s*["']([^"']+\.(?:mp3|wav|m4a|aac|ogg|flac)(?:[?#][^"']*)?)["']/gi;
  return urlAttrRe;
};

/** 从 start 处的 `{` 找到匹配的 `}`；忽略字符串内的括号。 */
const matchingBrace = (source: string, start: number, limit = 200_000): number => {
  if (source[start] !== "{") return -1;
  let depth = 0;
  let quote: string | null = null;
  const end = Math.min(source.length, start + limit);
  for (let index = start; index < end; index += 1) {
    const char = source[index];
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
      if (depth === 0) return index;
    }
  }
  return -1;
};

/** 提取 `window.__ff = { meta: { ... } }` 里的 meta 对象源码。 */
const extractMetaSource = (html: string): string | undefined => {
  let cursor = 0;
  while (cursor < html.length) {
    const ffAt = html.indexOf("__ff", cursor);
    if (ffAt < 0) return undefined;
    cursor = ffAt + 4;
    const tail = html.slice(ffAt, Math.min(html.length, ffAt + 800));
    const metaMatch = /\b["']?meta["']?\s*[:=]/.exec(tail);
    if (!metaMatch) continue;
    const afterMeta = ffAt + metaMatch.index + metaMatch[0].length;
    const braceStart = html.indexOf("{", afterMeta);
    if (braceStart < 0 || braceStart > afterMeta + 600) continue;
    const braceEnd = matchingBrace(html, braceStart);
    if (braceEnd < 0) continue;
    return html.slice(braceStart, braceEnd + 1);
  }
  return undefined;
};

const extractAudioSection = (metaSource: string): string => {
  const match = /\b["']?audio["']?\s*:\s*\{/.exec(metaSource);
  if (!match) return "";
  const braceStart = metaSource.indexOf("{", match.index);
  if (braceStart < 0) return "";
  const braceEnd = matchingBrace(metaSource, braceStart);
  return braceEnd < 0 ? metaSource.slice(braceStart) : metaSource.slice(braceStart, braceEnd + 1);
};

export const readStaticPageInfo = (html: string): StaticPageInfo => {
  const metaSource = extractMetaSource(html);
  let durationMs: number | undefined;
  if (metaSource !== undefined) {
    const explicit = /\b["']?durationMs["']?\s*:\s*(\d+)\b/.exec(metaSource);
    if (explicit) {
      const value = Number(explicit[1]);
      if (Number.isSafeInteger(value) && value > 0) durationMs = value;
    }
  }
  if (durationMs === undefined) {
    const attr = /<(?:html|body)\b[^>]*\bdata-duration-ms\s*=\s*["']?(\d+)/i.exec(html);
    if (attr) {
      const value = Number(attr[1]);
      if (Number.isSafeInteger(value) && value > 0) durationMs = value;
    }
  }
  const audioPaths: string[] = [];
  if (metaSource !== undefined) {
    const audioSource = extractAudioSection(metaSource);
    if (audioSource) {
      const pathRe = /\b["']?path["']?\s*:\s*(["'`])([^"'`]+)\1/g;
      for (const match of audioSource.matchAll(pathRe)) {
        const path = match[2]?.trim();
        if (path) audioPaths.push(path);
      }
    }
  }
  // 补查 HTML 属性里直接引用的本地音频文件（排除 http/data）
  for (const match of html.matchAll(audioAttrRe())) {
    const raw = (match[1] ?? "").trim();
    if (!raw || /^(?:data:|https?:|\/\/)/i.test(raw)) continue;
    if (!audioPaths.includes(raw)) audioPaths.push(raw);
  }
  return {
    ...(durationMs === undefined ? {} : { durationMs }),
    audioPaths,
  };
};
