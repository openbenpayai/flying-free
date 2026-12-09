/**
 * 目录浏览：工作目录选择器用。只列子目录，不列文件、不跟随符号链接。
 */
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export interface DirEntry {
  name: string;
  /** 目录下有多少项（子目录 + 文件），只作提示 */
  note?: string;
  /** 是创作台项目（有 .project.json 或 sessions/） */
  project?: boolean;
}

export interface DirListing {
  path: string;
  parent: string | null;
  dirs: DirEntry[];
}

const isProjectDir = async (dir: string): Promise<boolean> => {
  for (const marker of [".project.json", "sessions"]) {
    try {
      await stat(join(dir, marker));
      return true;
    } catch {
      // 没有这个标记，看下一个
    }
  }
  return false;
};

const countEntries = async (dir: string): Promise<number> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => !entry.name.startsWith(".")).length;
};

/** `~` 展开；相对路径按 home 解析。 */
export const expandPath = (input: string, home = homedir()): string => {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return join(home, trimmed.slice(2));
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(home, trimmed);
};

export class DirError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const listDirectories = async (input: string | null | undefined): Promise<DirListing> => {
  const path = expandPath(input ?? "");
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new DirError(404, `目录不存在：${path}`);
  }
  if (!info.isDirectory()) throw new DirError(400, `不是目录：${path}`);

  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  const dirs: DirEntry[] = [];
  for (const entry of entries) {
    // 隐藏目录与符号链接都不列：前者是配置，后者可能指向目录外
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const child = join(path, entry.name);
    const count = await countEntries(child);
    dirs.push({
      name: entry.name,
      ...(count > 0 ? { note: `${count} 项` } : {}),
      ...((await isProjectDir(child)) ? { project: true } : {}),
    });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(path);
  return { path, parent: parent === path ? null : parent, dirs };
};

/** 在 `parent` 下建一个子目录；名字必须是单层目录名。 */
export const createDirectory = async (parentInput: string, nameInput: string): Promise<string> => {
  const parent = expandPath(parentInput);
  const name = nameInput.trim();
  if (!name) throw new DirError(400, "目录名不能为空");
  if (name.includes("/") || name.includes("\\") || name === "." || name === ".." || name.startsWith(".")) {
    throw new DirError(400, "目录名只能是单层名字，且不能以点开头");
  }
  const parentInfo = await stat(parent).catch(() => undefined);
  if (!parentInfo?.isDirectory()) throw new DirError(404, `父目录不存在：${parent}`);
  const created = join(parent, name);
  try {
    await mkdir(created);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new DirError(409, `已存在同名文件或目录：${basename(created)}`);
    if (code === "EACCES" || code === "EPERM") throw new DirError(403, "没有权限在这个目录下创建");
    throw error;
  }
  return created;
};
