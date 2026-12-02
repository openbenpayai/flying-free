import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, normalize, relative, resolve, sep } from "node:path";
import { createZip, type ZipEntry } from "./zip";

/**
 * Relative asset references an index.html pulls in: `src`/`poster` attributes,
 * `url(...)` in inline styles, and bare audio paths passed to `new Audio(...)`.
 * Absolute/remote/data/blob refs and /api URLs are ignored. Mirrors the rewrite
 * rules the HTML preview uses (components/FileViewer.tsx `withPreviewAssetUrls`),
 * so what the preview shows is exactly what gets bundled.
 */
export function collectLocalAssetRefs(html: string): string[] {
  const refs = new Set<string>();
  const locals = (rel: string) => !/^(?:https?:|data:|blob:|\/api\/|#)/i.test(rel.trim());
  const add = (rel: string) => {
    const cleaned = rel.trim().replace(/^\.\//, "");
    if (cleaned && locals(cleaned)) refs.add(cleaned);
  };

  for (const m of html.matchAll(/\b(?:src|poster)=(["'])([^"']+)\1/gi)) add(m[2]);
  for (const m of html.matchAll(/url\((["']?)([^"')]+)\1\)/gi)) add(m[2]);
  for (const m of html.matchAll(/(["'])((?:[\w.-]+\/)*[\w.-]+\.(?:m4a|mp3|wav|ogg|aac|flac))\1/gi)) add(m[2]);

  return [...refs];
}

/** Whether `target` stays inside `root` (no `../` escape). */
function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !rel.split(sep).includes("..");
}

/**
 * Bundle an index.html and the local asset files it references into one ZIP, so
 * a download opens with its images/audio in place instead of broken relative
 * links. The HTML goes in under `indexName` verbatim; each readable, in-project
 * asset goes in under its own relative path. Missing or out-of-project refs are
 * simply skipped — a broken reference in the page stays broken, not fatal.
 */
export function bundleHtmlWithAssets(htmlPath: string, now = new Date()): { zip: Buffer; name: string } {
  const dir = dirname(htmlPath);
  const html = readFileSync(htmlPath);
  const entries: ZipEntry[] = [{ name: "index.html", data: html }];

  for (const rel of collectLocalAssetRefs(html.toString("utf8"))) {
    const target = resolve(dir, normalize(rel));
    if (!isInside(dir, target)) continue;
    try {
      if (!existsSync(target) || !statSync(target).isFile()) continue;
      entries.push({ name: rel.split(sep).join("/"), data: readFileSync(target) });
    } catch {
      // Unreadable asset: skip it rather than fail the whole download.
    }
  }

  return { zip: createZip(entries, now), name: "project.zip" };
}
