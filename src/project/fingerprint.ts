/**
 * 作品依赖指纹：把真正决定画面与声音的源码和素材一起做 SHA-256。
 *
 * 质量记录与成片记录都用它判断是否过期。与 mtime / page.html 单文件哈希不同，
 * 同路径替换一张图片或一段旁白也会得到新指纹。成片、封面、自检拼图和 `.ff` 状态不参与计算。
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";

const SKIP_DIRS = new Set([".ff", ".git", "node_modules"]);
const SKIP_ROOT_FILES = new Set(["preview.jpg", "preview-detail.jpg", "cover.jpg"]);
const SKIP_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".webm", ".tmp", ".log"]);
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 512 * 1024 * 1024;

export interface ProjectFingerprint {
  /** `sha256:<hex>`，方便在状态与日志里肉眼区分算法。 */
  fingerprint: string;
  digest: string;
  files: Record<string, string>;
  bytes: number;
  truncated: boolean;
}

const skipPath = (relativePath: string, root = false): boolean => {
  const parts = relativePath.split("/");
  if (parts.some((part) => part.startsWith(".") && part !== ".")) return true;
  if (parts.some((part) => SKIP_DIRS.has(part))) return true;
  const name = parts[parts.length - 1] ?? "";
  if (root && SKIP_ROOT_FILES.has(name)) return true;
  if (name.startsWith(".ff-") || name.includes(".tmp-")) return true;
  return SKIP_EXTENSIONS.has(extname(name).toLowerCase());
};

const collect = async (
  root: string,
  relativeDir: string,
  output: string[],
): Promise<boolean> => {
  const dir = relativeDir === "" ? root : join(root, relativeDir);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  let truncated = false;
  for (const entry of entries) {
    const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (skipPath(relativePath, relativeDir === "")) continue;
    if (entry.isDirectory()) {
      if (await collect(root, relativePath, output)) truncated = true;
      continue;
    }
    if (!entry.isFile()) continue;
    if (output.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    output.push(relativePath.replaceAll("\\", "/"));
  }
  return truncated;
}

export const listFingerprintFiles = async (projectDir: string): Promise<{ files: string[]; truncated: boolean }> => {
  const files: string[] = [];
  const truncated = await collect(projectDir, "", files);
  files.sort((a, b) => a.localeCompare(b));
  return { files, truncated };
};

/** 计算项目当前依赖指纹。文件集合和内容都进入摘要。 */
export const calculateProjectFingerprint = async (projectDir: string): Promise<ProjectFingerprint> => {
  const { files: paths, truncated } = await listFingerprintFiles(projectDir);
  const hash = createHash("sha256");
  const files: Record<string, string> = {};
  let bytes = 0;
  for (const relativePath of paths) {
    const file = join(projectDir, relativePath);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const content = await readFile(file).catch(() => undefined);
    if (!content) continue;
    const fileHash = createHash("sha256").update(content).digest("hex");
    files[relativePath] = fileHash;
    bytes += content.byteLength;
    hash.update(relativePath);
    hash.update("\0");
    hash.update(fileHash);
    hash.update("\n");
  }
  const digest = hash.digest("hex");
  return {
    fingerprint: `sha256:${digest}`,
    digest,
    files,
    bytes,
    truncated,
  };
};

/** 只要摘要字符串的轻量入口；调用方需要逐文件信息时用 calculateProjectFingerprint。 */
export const readProjectFingerprint = async (projectDir: string): Promise<string> =>
  (await calculateProjectFingerprint(projectDir)).fingerprint;
