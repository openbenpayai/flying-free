/** 路径守卫：所有 fs 工具共用。resolve + realpath，越界抛错（tool-design-v0 §5）。 */
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const isInside = (root: string, target: string): boolean =>
  target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);

const realpathOfNearestExisting = async (target: string): Promise<string> => {
  const missing: string[] = [];
  let current = target;
  while (true) {
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (info) break;
    const parent = dirname(current);
    if (parent === current) return target;
    missing.unshift(basename(current));
    current = parent;
  }
  const real = await realpath(current);
  return missing.length > 0 ? join(real, ...missing) : real;
};

/** 把项目内相对路径解析成绝对路径；越界（含符号链接越界）抛错。 */
export const resolveInside = async (projectDir: string, relativePath: string): Promise<string> => {
  if (relativePath === "") throw new Error("路径不能为空");
  if (isAbsolute(relativePath)) throw new Error(`路径必须是项目内相对路径：${relativePath}`);
  const root = await realpath(projectDir);
  const target = resolve(root, relativePath);
  if (!isInside(root, target)) throw new Error(`路径越出项目目录：${relativePath}`);
  const real = await realpathOfNearestExisting(target);
  if (!isInside(root, real)) throw new Error(`路径通过符号链接越出项目目录：${relativePath}`);
  return real;
};

export const abortError = (): Error => {
  const error = new Error("Operation aborted");
  error.name = "AbortError";
  return error;
};
