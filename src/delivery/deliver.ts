/**
 * 自助交付物（只读生成，不修改项目）：
 * - 离线 HTML：把 page.html 引用的本地 CSS / 图片 / 字体 / 音视频尽量内嵌为 data URI；
 * - 项目 ZIP：page.html + assets/（可直接打开的完整作品）；
 * - 源码 ZIP：composition / scenes / 方案 / 素材 / 字幕等可继续编辑的工程源码，不含 .ff 与成片。
 */
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { PAGE_FILE } from "../artifacts.ts";
import { resolveInside } from "../shared/path-guard.ts";
import { injectPlayerRuntime } from "../viewer/player-runtime.ts";
import { createZip, type ZipEntry } from "./zip.ts";

export interface StandaloneHtmlResult {
  html: string;
  inlined: string[];
  skipped: string[];
}

const MIME: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const MAX_INLINE_BYTES = 30 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);

const dataUriOf = (path: string, content: Buffer): string =>
  `data:${MIME[extname(path).toLowerCase()] ?? "application/octet-stream"};base64,${content.toString("base64")}`;

const inlineCssUrls = async (
  projectDir: string,
  css: string,
  inlined: Set<string>,
  skipped: Set<string>,
): Promise<string> => {
  const matches = [...css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)];
  let output = css;
  for (const match of matches) {
    const raw = (match[2] ?? "").trim();
    if (!raw || raw.startsWith("data:") || raw.startsWith("http:") || raw.startsWith("https:") || raw.startsWith("#")) continue;
    const relative = raw.replace(/^\.\//, "");
    try {
      const target = await resolveInside(projectDir, relative);
      const info = await stat(target);
      if (!info.isFile() || info.size > MAX_INLINE_BYTES) {
        skipped.add(relative);
        continue;
      }
      const content = await readFile(target);
      output = output.split(match[0]).join(`url("${dataUriOf(relative, content)}")`);
      inlined.add(relative);
    } catch {
      skipped.add(relative);
    }
  }
  return output;
};

/** 生成可离线打开的单 HTML（无法内嵌的超大 / 外部引用保留原样并列出）。 */
export const buildStandaloneHtml = async (projectDir: string): Promise<StandaloneHtmlResult> => {
  const pagePath = join(projectDir, PAGE_FILE);
  if (!existsSync(pagePath)) throw new Error("项目里还没有 page.html");
  let html = await readFile(pagePath, "utf8");
  const inlined = new Set<string>();
  const skipped = new Set<string>();

  // 内联本地样式表：先替换 link，再处理样式里的 url()
  const linkRe = /<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
  for (const match of [...html.matchAll(linkRe)]) {
    const href = match[1] ?? "";
    if (/^(?:https?:)?\/\//i.test(href) || href.startsWith("data:")) continue;
    try {
      const target = await resolveInside(projectDir, href);
      const content = await readFile(target, "utf8");
      const css = await inlineCssUrls(projectDir, content, inlined, skipped);
      html = html.split(match[0]).join(`<style data-inlined-from="${href}">\n${css}\n</style>`);
      inlined.add(href);
    } catch {
      skipped.add(href);
    }
  }

  // <style> 内的 url()
  for (const match of [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]) {
    const css = match[1] ?? "";
    const next = await inlineCssUrls(projectDir, css, inlined, skipped);
    if (next !== css) html = html.replace(match[0], match[0].replace(css, () => next));
  }

  // 属性引用：src / href / poster
  const attrRe = /\b(src|href|poster)=(["'])([^"']+)\2/gi;
  for (const match of [...html.matchAll(attrRe)]) {
    const attr = match[1] as string;
    const quote = match[2] as string;
    const raw = match[3] as string;
    if (
      attr === "href" ||
      /^(?:data:|https?:|mailto:|#|\/\/)/i.test(raw) ||
      raw.endsWith(".html")
    ) {
      continue;
    }
    try {
      const target = await resolveInside(projectDir, raw);
      const info = await stat(target);
      if (!info.isFile() || info.size > MAX_INLINE_BYTES) {
        skipped.add(raw);
        continue;
      }
      const content = await readFile(target);
      const replacement = `${attr}=${quote}${dataUriOf(raw, content)}${quote}`;
      html = html.split(match[0]).join(replacement);
      inlined.add(raw);
    } catch {
      skipped.add(raw);
    }
  }

  // window.__ff.meta.audio 里的旁白 / 配乐 / 音效以 JSON 路径声明，不在 HTML 属性里；
  // 只内联能解析到项目文件且扩展名为音频的路径，避免误改其他 JSON。
  const jsonPathRe = /("path"\s*:\s*")([^"]+)(")/gi;
  for (const match of [...html.matchAll(jsonPathRe)]) {
    const raw = match[2] ?? "";
    if (!AUDIO_EXTENSIONS.has(extname(raw).toLowerCase())) continue;
    if (/^(?:data:|https?:|\/\/)/i.test(raw)) continue;
    try {
      const target = await resolveInside(projectDir, raw);
      const info = await stat(target);
      if (!info.isFile() || info.size > MAX_INLINE_BYTES) {
        skipped.add(raw);
        continue;
      }
      const content = await readFile(target);
      const replacement = `${match[1]}${dataUriOf(raw, content)}${match[3]}`;
      html = html.split(match[0]).join(replacement);
      inlined.add(raw);
    } catch {
      skipped.add(raw);
    }
  }

  // 下载后的独立 HTML 也要有播放控制栏 / 页面协议运行时；渲染环境会自行跳过。
  html = injectPlayerRuntime(html);

  return { html, inlined: [...inlined], skipped: [...skipped] };
};

const SKIP_DIRS = new Set([".ff", ".git", "node_modules"]);
const SKIP_SUFFIXES = [".mp4", ".mov", ".m4v", ".webm", ".zip"];
const SKIP_ROOT = new Set([PAGE_FILE, "preview.jpg", "preview-detail.jpg", "cover.jpg"]);

const walk = async (projectDir: string, relativeDir: string, filter: (path: string) => boolean): Promise<string[]> => {
  const { readdir } = await import("node:fs/promises");
  const dir = relativeDir === "" ? projectDir : join(projectDir, relativeDir);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const output: string[] = [];
  for (const entry of entries) {
    const relative = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    if (entry.isDirectory()) {
      output.push(...(await walk(projectDir, relative, filter)));
    } else if (entry.isFile() && filter(relative)) {
      output.push(relative);
    }
  }
  return output.sort((a, b) => a.localeCompare(b));
};

const entriesOf = async (projectDir: string, files: readonly string[]): Promise<ZipEntry[]> => {
  const entries: ZipEntry[] = [];
  for (const relative of files) {
    const info = await stat(join(projectDir, relative)).catch(() => undefined);
    if (!info?.isFile()) continue;
    entries.push({ path: relative, data: await readFile(join(projectDir, relative)), mtime: info.mtime });
  }
  return entries;
};

/** 可直接打开的作品包：page.html + assets/（含离线可用的所有素材）。 */
export const buildProjectZip = async (projectDir: string): Promise<{ buffer: Buffer; files: string[] }> => {
  if (!existsSync(join(projectDir, PAGE_FILE))) throw new Error("项目里还没有 page.html");
  const assets = await walk(projectDir, "assets", () => true);
  const files = [PAGE_FILE, ...assets];
  return { buffer: createZip(await entriesOf(projectDir, files)), files };
};

/** 可继续编辑的源码包：方案、composition、场景源码、素材、字幕与草稿（不含 .ff / 成片 / 预览图）。 */
export const buildSourceZip = async (projectDir: string): Promise<{ buffer: Buffer; files: string[] }> => {
  const files = await walk(
    projectDir,
    "",
    (relative) =>
      !SKIP_ROOT.has(relative) &&
      !SKIP_SUFFIXES.some((suffix) => relative.toLowerCase().endsWith(suffix)) &&
      !relative.endsWith(".log") &&
      !relative.endsWith(".tmp"),
  );
  const withMeta: string[] = [];
  for (const name of [".project.json", "brief.json", "drafts.json", "research.json", "page.html"]) {
    if (existsSync(join(projectDir, name)) && !files.includes(name)) withMeta.push(name);
  }
  const all = [...withMeta, ...files];
  return { buffer: createZip(await entriesOf(projectDir, all)), files: all };
};
