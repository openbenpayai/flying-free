/**
 * 外部依赖探测（render-design-v0 §10.1）：ffmpeg / ffprobe / Chrome。
 * 顺序：环境变量 → 常见安装位置。探测结果按进程缓存。
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface RenderDeps {
  ffmpeg: string;
  ffprobe: string;
  chrome: string;
}

export interface MissingDep {
  name: "ffmpeg" | "ffprobe" | "chrome";
  hint: string;
}

export interface PreflightResult {
  ok: boolean;
  missing: MissingDep[];
  deps?: RenderDeps;
}

const BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

const HINTS: Record<MissingDep["name"], string> = {
  ffmpeg: "安装 ffmpeg：macOS `brew install ffmpeg`，Debian/Ubuntu `apt install ffmpeg`；或用 FF_FFMPEG_PATH 指定路径。",
  ffprobe: "ffprobe 随 ffmpeg 一起安装；或用 FF_FFPROBE_PATH 指定路径。",
  chrome: "安装 Google Chrome / Chromium / Edge；或用 FF_CHROME_PATH 指定可执行文件路径。",
};

const firstExisting = (candidates: string[], exists: (path: string) => boolean): string | undefined =>
  candidates.find((candidate) => exists(candidate));

/** 只找 Chrome（自检拼图不需要 ffmpeg / ffprobe）。找不到返回 undefined。 */
export const findChrome = (
  options: { env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean } = {},
): string | undefined => {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  return (env.FF_CHROME_PATH && exists(env.FF_CHROME_PATH) ? env.FF_CHROME_PATH : undefined) ?? firstExisting(CHROME_CANDIDATES, exists);
};

/** 启动时 / doctor 用的单项探测结果：缺哪项就只把哪项列入 missing。 */
export interface DetectedDeps {
  ffmpeg?: string;
  ffprobe?: string;
  chrome?: string;
  missing: MissingDep[];
}

/** 逐项探测 ffmpeg / ffprobe / Chrome（环境变量优先，其次常见安装位置）。 */
export const detectDeps = (
  options: { env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean } = {},
): DetectedDeps => {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const bin = (name: string, envName: string): string | undefined =>
    (env[envName] && exists(env[envName] as string) ? (env[envName] as string) : undefined) ??
    firstExisting(BIN_DIRS.map((dir) => join(dir, name)), exists);

  const ffmpeg = bin("ffmpeg", "FF_FFMPEG_PATH");
  const ffprobe = bin("ffprobe", "FF_FFPROBE_PATH");
  const chrome = findChrome({ env, exists });

  const missing: MissingDep[] = [];
  if (!ffmpeg) missing.push({ name: "ffmpeg", hint: HINTS.ffmpeg });
  if (!ffprobe) missing.push({ name: "ffprobe", hint: HINTS.ffprobe });
  if (!chrome) missing.push({ name: "chrome", hint: HINTS.chrome });
  return {
    ...(ffmpeg === undefined ? {} : { ffmpeg }),
    ...(ffprobe === undefined ? {} : { ffprobe }),
    ...(chrome === undefined ? {} : { chrome }),
    missing,
  };
};

const detect = (env: NodeJS.ProcessEnv, exists: (path: string) => boolean): PreflightResult => {
  const found = detectDeps({ env, exists });
  if (found.missing.length > 0) return { ok: false, missing: found.missing };
  return {
    ok: true,
    missing: [],
    deps: { ffmpeg: found.ffmpeg as string, ffprobe: found.ffprobe as string, chrome: found.chrome as string },
  };
};

let cached: PreflightResult | undefined;

/** 探测依赖。`options` 只给测试用（换 env / exists）；默认按进程缓存。 */
export const preflight = (options: { env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean; fresh?: boolean } = {}): PreflightResult => {
  if (!options.env && !options.exists && !options.fresh && cached) return cached;
  const result = detect(options.env ?? process.env, options.exists ?? existsSync);
  if (!options.env && !options.exists) cached = result;
  return result;
};
