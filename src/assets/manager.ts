/**
 * 项目素材库：把一个项目实际使用的图片、视频、音频与字体登记到 `assets/manifest.json`。
 *
 * 清单只保存项目内相对路径与内容摘要，不保存临时 URL、模型参数或密钥。素材始终复制到
 * `assets/` 下由项目持有，宿主生成的临时文件即使被清理也不会影响后续预览和导出。
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { atomicWriteFile, atomicWriteJson } from "../shared/fs.ts";
import { resolveInside } from "../shared/path-guard.ts";

export const ASSET_MANIFEST_FILE = "assets/manifest.json";

export type AssetKind = "image" | "video" | "audio" | "font" | "other";
export type AssetIssueCode = "missing_file" | "hash_mismatch" | "missing_reference" | "untracked_file" | "invalid_manifest";

export interface AssetRecord {
  id: string;
  path: string;
  kind: AssetKind;
  sha256: string;
  bytes: number;
  originalName?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
}

interface AssetsManifest {
  version: 1;
  assets: AssetRecord[];
}

export interface AssetIssue {
  code: AssetIssueCode;
  path?: string;
  assetId?: string;
  message: string;
  references?: string[];
}

export interface AssetLibrary {
  manifest: string;
  assets: AssetRecord[];
  issues: AssetIssue[];
  counts: Record<AssetKind, number>;
}

export interface ImportAssetInput {
  /** 宿主生成 / 下载后的文件；可为绝对路径，或项目内相对路径。 */
  sourcePath?: string;
  /** 直接传入二进制内容（MCP 用 base64 解码后调用）。 */
  content?: Buffer;
  filename?: string;
  /** 稳定 id；省略由文件名 + 内容摘要生成。 */
  id?: string;
  kind?: AssetKind;
  tags?: string[];
  /** id 已存在时替换原路径内容并保留引用。默认 false。 */
  replace?: boolean;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KIND_DIR: Record<AssetKind, string> = {
  image: "images",
  video: "videos",
  audio: "audio",
  font: "fonts",
  other: "files",
};
const EXT_KIND: Record<string, AssetKind> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".avif": "image",
  ".svg": "image",
  ".mp4": "video",
  ".mov": "video",
  ".m4v": "video",
  ".webm": "video",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".aac": "audio",
  ".ogg": "audio",
  ".flac": "audio",
  ".woff": "font",
  ".woff2": "font",
  ".ttf": "font",
  ".otf": "font",
};
const TEXT_EXT = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg", ".md", ".txt"]);
const MAX_ASSET_BYTES = 512 * 1024 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sha256 = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

const normalizePath = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "");

const cleanFilename = (value: string): string =>
  basename(value).replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]/g, "-").replace(/-+/g, "-").replace(/^[-.]+|[-.]+$/g, "") ||
  "asset";

const kindOf = (filename: string, hinted?: AssetKind): AssetKind =>
  hinted ?? EXT_KIND[extname(filename).toLowerCase()] ?? "other";

const parseAsset = (value: unknown): AssetRecord | undefined => {
  if (!isRecord(value)) return undefined;
  const id = typeof value.id === "string" && ID_RE.test(value.id) ? value.id : undefined;
  const path = typeof value.path === "string" ? normalizePath(value.path) : undefined;
  const hash = typeof value.sha256 === "string" ? value.sha256 : undefined;
  if (!id || !path || !hash) return undefined;
  const kindRaw = value.kind;
  const kind: AssetKind =
    kindRaw === "image" || kindRaw === "video" || kindRaw === "audio" || kindRaw === "font" || kindRaw === "other"
      ? kindRaw
      : kindOf(path);
  const integer = (key: string): number | undefined =>
    typeof value[key] === "number" && Number.isInteger(value[key]) && (value[key] as number) >= 0
      ? (value[key] as number)
      : undefined;
  const tags = Array.isArray(value.tags)
    ? value.tags.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
    : undefined;
  const width = integer("width");
  const height = integer("height");
  const durationMs = integer("durationMs");
  return {
    id,
    path,
    kind,
    sha256: hash,
    bytes: integer("bytes") ?? 0,
    ...(typeof value.originalName === "string" && value.originalName.trim() !== ""
      ? { originalName: value.originalName.trim() }
      : {}),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(tags && tags.length > 0 ? { tags } : {}),
    createdAt: integer("createdAt") ?? 0,
    updatedAt: integer("updatedAt") ?? 0,
  };
};

export const readAssetManifest = async (projectDir: string): Promise<AssetsManifest> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, ASSET_MANIFEST_FILE), "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed.assets)) return { version: 1, assets: [] };
    const assets = parsed.assets.map(parseAsset).filter((item): item is AssetRecord => item !== undefined);
    const seen = new Set<string>();
    return {
      version: 1,
      assets: assets.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      }),
    };
  } catch {
    return { version: 1, assets: [] };
  }
};

const writeManifest = (projectDir: string, assets: AssetRecord[]): Promise<void> =>
  atomicWriteJson(join(projectDir, ASSET_MANIFEST_FILE), { version: 1, assets });

const imageSize = (content: Buffer, ext: string): { width: number; height: number } | undefined => {
  if (ext === ".png" && content.length >= 24 && content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    const width = content.readUInt32BE(16);
    const height = content.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (ext === ".gif" && content.length >= 10 && /^GIF8[79]a$/.test(content.subarray(0, 6).toString("ascii"))) {
    return { width: content.readUInt16LE(6), height: content.readUInt16LE(8) };
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    let offset = 2;
    if (content.length < 4 || content[0] !== 0xff || content[1] !== 0xd8) return undefined;
    while (offset + 9 < content.length) {
      if (content[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = content[offset + 1] ?? 0;
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const length = content.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > content.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
        const height = content.readUInt16BE(offset + 5);
        const width = content.readUInt16BE(offset + 7);
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      offset += 2 + length;
    }
  }
  if (ext === ".webp" && content.length >= 30 && content.subarray(0, 4).toString("ascii") === "RIFF") {
    const chunk = content.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X") return { width: 1 + content.readUIntLE(24, 3), height: 1 + content.readUIntLE(27, 3) };
    if (chunk === "VP8 " && content.length >= 30) {
      const width = content.readUInt16LE(26) & 0x3fff;
      const height = content.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
  }
  return undefined;
};

const consume = async (projectDir: string, input: ImportAssetInput): Promise<{ content: Buffer; filename: string }> => {
  if (input.content !== undefined) {
    if (input.content.byteLength === 0) throw new Error("素材内容为空");
    if (input.content.byteLength > MAX_ASSET_BYTES) throw new Error("单个素材不能超过 512MB");
    return { content: input.content, filename: cleanFilename(input.filename ?? "asset") };
  }
  if (!input.sourcePath) throw new Error("需要 sourcePath 或 content");
  const source = isAbsolute(input.sourcePath)
    ? input.sourcePath
    : await resolveInside(projectDir, input.sourcePath);
  const info = await stat(source).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`素材文件不存在：${input.sourcePath}`);
  if (info.size > MAX_ASSET_BYTES) throw new Error("单个素材不能超过 512MB");
  return {
    content: await readFile(source),
    filename: cleanFilename(input.filename ?? basename(source)),
  };
};

const extensionOf = (filename: string): string => {
  const ext = extname(filename).toLowerCase();
  return ext.length <= 12 && /^\.[a-z0-9]+$/.test(ext) ? ext : "";
};

const normalizedTags = (tags: readonly string[] | undefined): string[] | undefined => {
  const cleaned = [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))].slice(0, 24);
  return cleaned.length > 0 ? cleaned : undefined;
};

const generatedAssetId = (
  kind: AssetKind,
  digest: string,
  taken: ReadonlySet<string>,
): string => {
  const prefix = kind === "image" ? "img" : kind === "audio" ? "aud" : kind === "video" ? "vid" : "asset";
  let id: string;
  do {
    id = `${prefix}-${digest.slice(0, 10)}-${randomUUID().slice(0, 5)}`;
  } while (taken.has(id));
  return id;
};

/** 导入一个素材；内容复制进项目并写入清单。 */
export const importAsset = async (
  projectDir: string,
  input: ImportAssetInput,
  now = Date.now(),
): Promise<AssetRecord> => {
  const { content, filename } = await consume(projectDir, input);
  const digest = sha256(content);
  const ext = extensionOf(filename);
  const kind = kindOf(filename, input.kind);
  const requestedId = input.id?.trim();
  if (requestedId !== undefined && !ID_RE.test(requestedId)) {
    throw new Error("素材 id 需以字母或数字开头，只含字母、数字、下划线、连字符（最长 64）");
  }
  const manifest = await readAssetManifest(projectDir);
  const id =
    requestedId ??
    generatedAssetId(kind, digest, new Set(manifest.assets.map((item) => item.id)));
  const existing = manifest.assets.find((item) => item.id === id);
  if (existing && input.replace !== true) {
    throw new Error(`素材 id 已存在：${id}；需要替换请传 replace: true`);
  }
  if (existing) return replaceAsset(projectDir, id, { content, filename, ...(input.tags === undefined ? {} : { tags: input.tags }) }, now);
  const relative = `assets/${KIND_DIR[kind]}/${id}${ext}`;
  const target = await resolveInside(projectDir, relative);
  await mkdir(dirname(target), { recursive: true });
  await atomicWriteFile(target, content);
  const dimensions = kind === "image" ? imageSize(content, ext) : undefined;
  const tags = normalizedTags(input.tags);
  const record: AssetRecord = {
    id,
    path: relative,
    kind,
    sha256: digest,
    bytes: content.byteLength,
    originalName: filename,
    ...(dimensions === undefined ? {} : dimensions),
    ...(tags === undefined ? {} : { tags }),
    createdAt: now,
    updatedAt: now,
  };
  await writeManifest(projectDir, [...manifest.assets.filter((item) => item.id !== id), record]);
  return record;
};

/** 整批导入新素材；任一项校验或写入失败时不改动项目。 */
export const importAssets = async (
  projectDir: string,
  inputs: readonly ImportAssetInput[],
  now = Date.now(),
): Promise<AssetRecord[]> => {
  if (inputs.length === 0) throw new Error("至少需要一个待导入素材");
  const manifest = await readAssetManifest(projectDir);
  const takenIds = new Set(manifest.assets.map((item) => item.id));
  const prepared: Array<{
    content: Buffer;
    record: AssetRecord;
    target: string;
  }> = [];
  for (const [index, input] of inputs.entries()) {
    if (input.replace === true) throw new Error(`第 ${index + 1} 项不支持整批替换，请单独使用 replace`);
    const { content, filename } = await consume(projectDir, input);
    const digest = sha256(content);
    const ext = extensionOf(filename);
    const kind = kindOf(filename, input.kind);
    const requestedId = input.id?.trim();
    if (requestedId !== undefined && !ID_RE.test(requestedId)) {
      throw new Error("素材 id 需以字母或数字开头，只含字母、数字、下划线、连字符（最长 64）");
    }
    const id = requestedId ?? generatedAssetId(kind, digest, takenIds);
    if (takenIds.has(id)) throw new Error(`第 ${index + 1} 项素材 id 重复或已存在：${id}`);
    takenIds.add(id);
    const relative = `assets/${KIND_DIR[kind]}/${id}${ext}`;
    const target = await resolveInside(projectDir, relative);
    if (existsSync(target)) throw new Error(`素材目标文件已存在：${relative}`);
    const dimensions = kind === "image" ? imageSize(content, ext) : undefined;
    const tags = normalizedTags(input.tags);
    const record: AssetRecord = {
      id,
      path: relative,
      kind,
      sha256: digest,
      bytes: content.byteLength,
      originalName: filename,
      ...(dimensions === undefined ? {} : dimensions),
      ...(tags === undefined ? {} : { tags }),
      createdAt: now,
      updatedAt: now,
    };
    prepared.push({ content, record, target });
  }

  const staged: Array<{ temporary: string; target: string }> = [];
  const committed: string[] = [];
  try {
    for (const item of prepared) {
      await mkdir(dirname(item.target), { recursive: true });
      const temporary = `${item.target}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporary, item.content);
      staged.push({ temporary, target: item.target });
    }
    for (const item of staged) {
      await link(item.temporary, item.target);
      committed.push(item.target);
    }
    await writeManifest(projectDir, [...manifest.assets, ...prepared.map((item) => item.record)]);
    return prepared.map((item) => item.record);
  } catch (error) {
    await Promise.all(committed.map((target) => rm(target, { force: true }).catch(() => undefined)));
    throw error;
  } finally {
    await Promise.all(staged.map((item) => rm(item.temporary, { force: true }).catch(() => undefined)));
  }
};

export const registerGeneratedAssets = async (
  projectDir: string,
  inputs: ReadonlyArray<{ path: string; id?: string; durationMs?: number }>,
  now = Date.now(),
): Promise<AssetRecord[]> => {
  const manifest = await readAssetManifest(projectDir);
  const records = [...manifest.assets];
  const registered: AssetRecord[] = [];
  for (const input of inputs) {
    const source = await resolveInside(projectDir, input.path);
    const content = await readFile(source);
    const relative = normalizePath(input.path);
    const digest = sha256(content);
    const existingAt = records.findIndex((item) => item.path === relative);
    const requestedId = input.id?.trim();
    if (requestedId !== undefined && !ID_RE.test(requestedId)) throw new Error(`素材 id 不合法：${requestedId}`);
    let id = existingAt >= 0 ? (records[existingAt] as AssetRecord).id : requestedId;
    if (id === undefined) {
      const stem = basename(relative, extname(relative)).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 50);
      id = /^[A-Za-z0-9]/.test(stem) ? stem : `aud-${digest.slice(0, 10)}`;
    }
    if (records.some((item, index) => index !== existingAt && item.id === id)) {
      id = `aud-${digest.slice(0, 10)}-${randomUUID().slice(0, 5)}`;
    }
    while (records.some((item, index) => index !== existingAt && item.id === id)) {
      id = `aud-${digest.slice(0, 10)}-${randomUUID().slice(0, 5)}`;
    }
    const existing = existingAt >= 0 ? records[existingAt] : undefined;
    const nowRecord: AssetRecord = {
      ...existing,
      id,
      path: relative,
      kind: "audio",
      sha256: digest,
      bytes: content.byteLength,
      originalName: existing?.originalName ?? basename(relative),
      ...(input.durationMs === undefined
        ? existing?.durationMs === undefined
          ? {}
          : { durationMs: existing.durationMs }
        : { durationMs: input.durationMs }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existingAt >= 0) records[existingAt] = nowRecord;
    else records.push(nowRecord);
    registered.push(nowRecord);
  }
  await writeManifest(projectDir, records);
  return registered;
};

export interface ReplaceAssetInput {
  content?: Buffer;
  sourcePath?: string;
  filename?: string;
  tags?: string[];
}

/** 替换同 id 素材的内容，保留原路径与所有引用；依赖指纹会因内容变化而更新。 */
export const replaceAsset = async (
  projectDir: string,
  id: string,
  input: ReplaceAssetInput,
  now = Date.now(),
): Promise<AssetRecord> => {
  const manifest = await readAssetManifest(projectDir);
  const existing = manifest.assets.find((item) => item.id === id);
  if (!existing) throw new Error(`素材不存在：${id}`);
  const { content, filename } = await consume(projectDir, input);
  const target = await resolveInside(projectDir, existing.path);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await atomicWriteFile(temporary, content);
  await rename(temporary, target);
  const ext = extname(existing.path).toLowerCase();
  const dimensions = existing.kind === "image" ? imageSize(content, ext) : undefined;
  const tags = input.tags === undefined ? existing.tags : normalizedTags(input.tags);
  const next: AssetRecord = {
    ...existing,
    sha256: sha256(content),
    bytes: content.byteLength,
    originalName: cleanFilename(filename ?? existing.originalName ?? existing.path),
    ...(dimensions === undefined ? {} : dimensions),
    ...(tags === undefined ? {} : { tags }),
    updatedAt: now,
  };
  if (dimensions === undefined) {
    delete next.width;
    delete next.height;
  }
  await writeManifest(projectDir, manifest.assets.map((item) => (item.id === id ? next : item)));
  return next;
};

const listTextFiles = async (projectDir: string, relativeDir = ""): Promise<string[]> => {
  const dir = relativeDir === "" ? projectDir : join(projectDir, relativeDir);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const output: string[] = [];
  for (const entry of entries) {
    const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    if (entry.isDirectory()) {
      output.push(...(await listTextFiles(projectDir, relativePath)));
    } else if (entry.isFile() && TEXT_EXT.has(extname(entry.name).toLowerCase())) {
      output.push(relativePath);
    }
  }
  return output;
};

const ASSET_REFERENCE_RE = /assets\/[A-Za-z0-9_\-./\u4e00-\u9fff]+\.(?:png|jpe?g|gif|webp|avif|svg|mp4|mov|m4v|webm|mp3|wav|m4a|aac|ogg|flac|woff2?|ttf|otf)/gi;

export const scanAssetReferences = async (projectDir: string): Promise<Record<string, string[]>> => {
  const references: Record<string, string[]> = {};
  for (const relativePath of await listTextFiles(projectDir)) {
    const content = await readFile(join(projectDir, relativePath), "utf8").catch(() => "");
    for (const match of content.matchAll(ASSET_REFERENCE_RE)) {
      const path = normalizePath(match[0]);
      if (!references[path]?.includes(relativePath)) (references[path] ??= []).push(relativePath);
    }
  }
  return references;
};

/** 查看清单、文件完整性、引用缺失与未登记素材。 */
export const inspectAssetLibrary = async (projectDir: string): Promise<AssetLibrary> => {
  const manifest = await readAssetManifest(projectDir);
  const references = await scanAssetReferences(projectDir);
  const issues: AssetIssue[] = [];
  const tracked = new Set(manifest.assets.map((item) => item.path));
  for (const asset of manifest.assets) {
    const file = join(projectDir, asset.path);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) {
      issues.push({
        code: "missing_file",
        path: asset.path,
        assetId: asset.id,
        message: `素材文件不存在：${asset.path}`,
        ...(references[asset.path] ? { references: references[asset.path] } : {}),
      });
      continue;
    }
    const content = await readFile(file).catch(() => undefined);
    if (content && sha256(content) !== asset.sha256) {
      issues.push({
        code: "hash_mismatch",
        path: asset.path,
        assetId: asset.id,
        message: `素材内容与清单不一致：${asset.path}`,
      });
    }
  }
  for (const [path, files] of Object.entries(references)) {
    if (tracked.has(path)) continue;
    const exists = existsSync(join(projectDir, path));
    issues.push({
      code: exists ? "missing_reference" : "missing_file",
      path,
      message: exists
        ? `文件被引用但未登记到素材清单：${path}`
        : `引用的素材不存在：${path}`,
      references: files,
    });
  }
  const counts: Record<AssetKind, number> = { image: 0, video: 0, audio: 0, font: 0, other: 0 };
  for (const asset of manifest.assets) counts[asset.kind] += 1;
  return { manifest: ASSET_MANIFEST_FILE, assets: manifest.assets, issues, counts };
};

export const removeAsset = async (
  projectDir: string,
  id: string,
  options: { force?: boolean } = {},
): Promise<{ removed: AssetRecord; removedFile: boolean }> => {
  const manifest = await readAssetManifest(projectDir);
  const existing = manifest.assets.find((item) => item.id === id);
  if (!existing) throw new Error(`素材不存在：${id}`);
  const references = await scanAssetReferences(projectDir);
  const usedBy = (references[existing.path] ?? []).filter((file) => file !== ASSET_MANIFEST_FILE);
  if (usedBy.length > 0 && options.force !== true) {
    throw new Error(`素材仍被引用：${usedBy.join("、")}；先移除引用或传 force: true`);
  }
  await writeManifest(projectDir, manifest.assets.filter((item) => item.id !== id));
  let removedFile = false;
  if (!manifest.assets.some((item) => item.id !== id && item.path === existing.path)) {
    await rm(join(projectDir, existing.path), { force: true }).catch(() => undefined);
    removedFile = true;
  }
  return { removed: existing, removedFile };
};
