/**
 * 应用位置：作品目录与全局配置目录的唯一来源。
 *
 * - 作品目录（项目根）：默认 `~/flying-free/`。
 *   解析优先级（高 → 低）：
 *   1. 用户明确指定的路径（MCP 的绝对项目路径 / CLI 传入的目录）
 *   2. 环境变量 `FLYING_FREE_HOME`
 *   3. `~/.flying-free/settings.json` 里保存的 `workCwd`
 *   4. 默认 `~/flying-free/`
 *   旧配置兼容：保存的 `workCwd` 恰好是用户主目录（早期版本散落项目的位置）时视为未设置，回到默认作品目录。
 * - 全局配置目录固定在 `~/.flying-free/`：settings / viewer。
 *
 * 路径一律用 `node:path` 拼，不手写分隔符（Windows 也一样）。
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const CONFIG_DIR_NAME = ".flying-free";
export const WORKSPACE_DIR_NAME = "flying-free";
/** 作品展示服务（Viewer）的默认端口。 */
export const DEFAULT_VIEWER_PORT = 31415;

/** `~` / `~/x` 展开；相对路径按 `base` 解析。 */
const expandTilde = (value: string, home: string): string => {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(home, value.slice(2));
  return value;
};

/**
 * 全局配置目录：默认 `~/.flying-free/`。
 * 显式传入 `home` 时使用 `<home>/.flying-free`；测试 / 高级部署可用
 * `FLYING_FREE_CONFIG_DIR` 整体重定向配置目录（不污染真实配置与运行中的 Viewer）。
 */
export const configDir = (home?: string): string => {
  if (home !== undefined) return join(home, CONFIG_DIR_NAME);
  const override = process.env.FLYING_FREE_CONFIG_DIR?.trim();
  if (override) return resolve(override);
  return join(homedir(), CONFIG_DIR_NAME);
};

/** 全局配置文件：`~/.flying-free/<name>`。 */
export const configFile = (name: string, home?: string): string =>
  home === undefined ? join(configDir(), name) : join(configDir(home), name);

/** 默认作品目录：`~/flying-free/`。 */
export const defaultWorkspaceDir = (home = homedir()): string => join(home, WORKSPACE_DIR_NAME);

export const defaultSettingsFile = (): string => configFile("settings.json");
/** Viewer 的端口与访问 key（0600）；多个 MCP 进程共用同一个展示服务。 */
export const defaultViewerFile = (): string => configFile("viewer.json");

/** Viewer 后台服务的共享运行时目录：`~/.flying-free/viewer-runtime/`。 */
export const viewerRuntimeDir = (): string => join(configDir(), "viewer-runtime");

/**
 * 读取全局设置文件里保存的 `workCwd`（只认这一个字段，不加载模型 / 密钥配置）。
 * 文件缺失或格式不对一律返回 null。
 */
export const readSavedWorkCwd = async (file = defaultSettingsFile()): Promise<string | null> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const value = (parsed as { workCwd?: unknown }).workCwd;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

export interface WorkspaceDirOptions {
  /** 用户明确指定的作品目录（最高优先级）；相对路径按 cwd 解析 */
  explicit?: string | null;
  /** `settings.json` 里保存的 workCwd */
  saved?: string | null;
  /** 环境变量来源（默认 process.env），只读 `FLYING_FREE_HOME` */
  env?: NodeJS.ProcessEnv;
  /** 测试注入 home */
  home?: string;
  /** 测试 / CLI 注入当前目录（解析 explicit 的相对路径） */
  cwd?: string;
}

const nonEmpty = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const resolveWith = (value: string, base: string, home: string): string =>
  resolve(base, expandTilde(value, home));

/** 旧版保存的 `workCwd` 是否恰好是用户主目录（会把项目散落在主目录里）。 */
export const isLegacyHomeWorkCwd = (saved: string | null | undefined, home = homedir()): boolean => {
  const value = nonEmpty(saved);
  if (value === undefined) return false;
  return resolveWith(value, home, home) === resolve(home);
};

/**
 * 解析作品目录（工作目录）：
 * 明确指定 > `FLYING_FREE_HOME` > `settings.json` 的 workCwd > `~/flying-free/`。
 * 旧配置里保存的 `workCwd` 是主目录时视为未设置（不继续往主目录里建项目，也不自动移动已有作品）。
 */
export const resolveWorkspaceDir = (options: WorkspaceDirOptions = {}): string => {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const explicit = nonEmpty(options.explicit);
  if (explicit !== undefined) return resolveWith(explicit, options.cwd ?? process.cwd(), home);
  const fromEnv = nonEmpty(env.FLYING_FREE_HOME);
  if (fromEnv !== undefined) return resolveWith(fromEnv, home, home);
  const saved = nonEmpty(options.saved);
  if (saved !== undefined && !isLegacyHomeWorkCwd(saved, home)) return resolveWith(saved, home, home);
  return defaultWorkspaceDir(home);
};
