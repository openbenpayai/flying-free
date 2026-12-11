/**
 * 文件工具（tool-design-v0 §3.1、§5）。
 * 失败一律 throw——pi 会把它变成 isError 的 toolResult；截断与脱敏在 kernel 的 afterToolCall 统一做。
 */
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { abortError, resolveInside } from "./path-guard.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const DEFAULT_READ_LINES = 2000;
const MAX_DIR_ENTRIES = 500;

export interface DiffSummary {
  added: number;
  removed: number;
  preview: string[];
}

/** 写操作留痕：给 UI 与版本对比用的 diff 摘要（头尾公共部分裁掉，只数中间变化）。 */
export const diffSummary = (before: string, after: string): DiffSummary => {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const removed = endA - start;
  const added = endB - start;
  const preview = [
    ...a.slice(start, Math.min(endA, start + 3)).map((line) => `- ${line}`),
    ...b.slice(start, Math.min(endB, start + 3)).map((line) => `+ ${line}`),
  ].slice(0, 6);
  return { added, removed, preview };
};

const writeFileAtomic = async (absolute: string, content: string): Promise<void> => {
  await mkdir(dirname(absolute), { recursive: true });
  const temporary = `${absolute}.tmp-${Math.random().toString(36).slice(2)}`;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, absolute);
};

const readIfExists = async (absolute: string): Promise<string | undefined> => {
  try {
    return await readFile(absolute, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

const countOccurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

const readFileParams = obj({
  path: str({ description: "项目内相对路径" }),
  offset: opt(int({ description: "起始行（1 起）", minimum: 1 })),
  limit: opt(int({ description: "最多读多少行，默认 2000", minimum: 1 })),
});

export const readFileTool = (deps: ToolDeps): StudioTool<typeof readFileParams> => ({
  name: "read_file",
  label: "读取文件",
  description: "读文本（带行号）或图片（png / jpg / webp，≤ 5MB）。路径相对项目根目录。",
  parameters: readFileParams,
  async execute(_toolCallId, params, signal) {
    const absolute = await resolveInside(deps.projectDir, params.path);
    const info = await stat(absolute);
    if (info.isDirectory()) throw new Error(`${params.path} 是目录，用 list_dir`);
    if (signal?.aborted) throw abortError();

    const mimeType = IMAGE_MIME[extname(absolute).toLowerCase()];
    if (mimeType) {
      if (info.size > MAX_IMAGE_BYTES) {
        throw new Error(`图片超过 5MB（${info.size} 字节），请先缩小后再读`);
      }
      const data = (await readFile(absolute)).toString("base64");
      deps.session.markRead(absolute);
      return {
        content: [{ type: "image", data, mimeType }],
        details: { path: params.path, kind: "image", bytes: info.size },
      };
    }

    const text = await readFile(absolute, "utf8");
    // 以换行结尾的文件，最后那个空串不是一行
    const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
    const offset = Math.max(1, params.offset ?? 1);
    const limit = params.limit ?? DEFAULT_READ_LINES;
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = slice.map((line, index) => `${String(offset + index).padStart(6, " ")}\t${line}`).join("\n");
    const lastShown = offset - 1 + slice.length;
    const truncated = lastShown < lines.length;
    deps.session.markRead(absolute);
    return {
      content: [
        {
          type: "text",
          text: truncated
            ? `${numbered}\n…（共 ${lines.length} 行，只显示到第 ${lastShown} 行；用 offset 继续读）`
            : numbered,
        },
      ],
      details: {
        path: params.path,
        kind: "text",
        lines: slice.length,
        totalLines: lines.length,
        bytes: info.size,
        truncated,
      },
    };
  },
});

const listDirParams = obj({
  path: opt(str({ description: "项目内相对路径，默认项目根目录" })),
  recursive: opt(bool({ description: "是否递归列出子目录" })),
});

interface DirEntry {
  path: string;
  type: "file" | "dir";
  bytes?: number;
}

/** 原子写的中间文件（`x.json.<pid>.tmp`、`x.tmp-ab12`、`x.tmp`）：不属于项目产物，遍历时跳过。 */
const isAtomicTempName = (name: string): boolean => name.includes(".tmp");

const listEntries = async (root: string, recursive: boolean): Promise<DirEntry[]> => {
  const entries: DirEntry[] = [];
  const queue = [root];
  while (queue.length > 0 && entries.length < MAX_DIR_ENTRIES) {
    const current = queue.shift() as string;
    // 目录可能在遍历途中被删（子目录 / 状态文件原子写的中间态）：读不到就当空目录跳过
    let items;
    try {
      items = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const item of items) {
      if (entries.length >= MAX_DIR_ENTRIES) break;
      const absolute = join(current, item.name);
      if (item.isDirectory()) {
        entries.push({ path: relative(root, absolute), type: "dir" });
        if (recursive) queue.push(absolute);
      } else if (item.isFile()) {
        if (isAtomicTempName(item.name)) continue;
        // readdir 与 stat 之间文件可能已被删除 / 改名（如 `.ff/state` 下原子写的 .tmp）：
        // 这种「遍历途中消失」的条目直接跳过，不能让整次 list_dir 失败。
        let info;
        try {
          info = await stat(absolute);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        entries.push({ path: relative(root, absolute), type: "file", bytes: info.size });
      }
      // 符号链接不跟随：既不列内容也不递归，避免绕出项目目录
    }
  }
  return entries;
};

export const listDirTool = (deps: ToolDeps): StudioTool<typeof listDirParams> => ({
  name: "list_dir",
  label: "列出目录",
  description: "列目录，可递归。路径相对项目根目录；不跟随符号链接。",
  parameters: listDirParams,
  async execute(_toolCallId, params, signal) {
    const absolute = await resolveInside(deps.projectDir, params.path ?? ".");
    if (signal?.aborted) throw abortError();
    const entries = await listEntries(absolute, params.recursive === true);
    const truncated = entries.length >= MAX_DIR_ENTRIES;
    const text = entries
      .map((entry) => `${entry.type === "dir" ? "dir " : "file"} ${entry.path}${entry.bytes === undefined ? "" : ` (${entry.bytes} bytes)`}`)
      .join("\n");
    return {
      content: [{ type: "text", text: entries.length === 0 ? "（空目录）" : text }],
      details: { path: params.path ?? ".", entries, truncated },
    };
  },
});

const writeFileParams = obj({
  path: str({ description: "项目内相对路径" }),
  content: str({ description: "完整文件内容" }),
});

export const writeFileTool = (deps: ToolDeps): StudioTool<typeof writeFileParams> => ({
  name: "write_file",
  label: "写入文件",
  description: "写文件。覆盖已有文件前必须先 read_file 读过它。路径相对项目根目录。",
  parameters: writeFileParams,
  executionMode: "sequential",
  async execute(_toolCallId, params, signal) {
    const absolute = await resolveInside(deps.projectDir, params.path);
    const existing = await readIfExists(absolute);
    if (existing !== undefined && !deps.session.hasRead(absolute)) {
      throw new Error(`覆盖 ${params.path} 之前必须先 read_file 读一遍`);
    }
    if (signal?.aborted) throw abortError();
    await writeFileAtomic(absolute, params.content);
    deps.session.markRead(absolute);
    const bytes = Buffer.byteLength(params.content, "utf8");
    // 项目文件变了：前端据此重拉项目快照（右侧面板 / 画布）
    deps.bus.publish({ type: "project_changed" });
    return {
      content: [{ type: "text", text: `已写入 ${params.path}（${bytes} 字节）` }],
      details: {
        path: params.path,
        bytes,
        created: existing === undefined,
        diff: diffSummary(existing ?? "", params.content),
      },
    };
  },
});

const editFileParams = obj({
  path: str({ description: "项目内相对路径" }),
  oldString: str({ description: "要被替换的原文，必须与文件内容完全一致" }),
  newString: str({ description: "替换后的文本" }),
  replaceAll: opt(bool({ description: "替换所有匹配；默认要求恰好匹配一次" })),
});

export const editFileTool = (deps: ToolDeps): StudioTool<typeof editFileParams> => ({
  name: "edit_file",
  label: "编辑文件",
  description: "精确字符串替换。oldString 必须恰好匹配一次（除非 replaceAll）。编辑前必须先 read_file。",
  parameters: editFileParams,
  executionMode: "sequential",
  async execute(_toolCallId, params, signal) {
    const absolute = await resolveInside(deps.projectDir, params.path);
    const existing = await readIfExists(absolute);
    if (existing === undefined) throw new Error(`${params.path} 不存在；新建文件用 write_file`);
    if (!deps.session.hasRead(absolute)) throw new Error(`编辑 ${params.path} 之前必须先 read_file 读一遍`);
    if (params.oldString === "") throw new Error("oldString 不能为空");
    const matches = countOccurrences(existing, params.oldString);
    if (matches === 0) throw new Error(`在 ${params.path} 里没有找到 oldString`);
    if (matches > 1 && params.replaceAll !== true) {
      throw new Error(`oldString 在 ${params.path} 里匹配了 ${matches} 处；请给出更长的上下文，或用 replaceAll`);
    }
    if (signal?.aborted) throw abortError();
    const parts = existing.split(params.oldString);
    const next =
      params.replaceAll === true
        ? parts.join(params.newString)
        : `${parts[0] ?? ""}${params.newString}${parts.slice(1).join(params.oldString)}`;
    await writeFileAtomic(absolute, next);
    deps.session.markRead(absolute);
    const replacements = params.replaceAll === true ? matches : 1;
    deps.bus.publish({ type: "project_changed" });
    return {
      content: [{ type: "text", text: `已修改 ${params.path}（${replacements} 处）` }],
      details: { path: params.path, replacements, diff: diffSummary(existing, next) },
    };
  },
});
