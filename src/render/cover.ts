/**
 * 作品封面（cover.jpg）：给用户看的代表性画面（左侧项目缩略图、MP4 poster）。
 *
 * - `preview_sheet` / `inspect` 自检 `page.html` 时，把约 40% 时长的一帧另存为 `cover.jpg`
 *   （标题与主体通常都已出现）；`preview.jpg` 仍是给 Agent 看的自检拼图。
 * - 没有封面但已有成片时（旧项目 / 直接导出），从 MP4 抽取约 40% 处的一帧。
 *
 * 失败一律不阻塞主流程（返回 false）。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { detectDeps } from "./deps.ts";
import { probe } from "./ffmpeg.ts";

export const COVER_FILE = "cover.jpg";
const COVER_AT_RATIO = 0.4;
const EXTRACT_TIMEOUT_MS = 15_000;

const run = (command: string, args: string[]): Promise<boolean> =>
  new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(ok);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { stdio: ["ignore", "ignore", "ignore"] });
    } catch {
      finish(false);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 已退出
      }
      finish(false);
    }, EXTRACT_TIMEOUT_MS);
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
  });

/** 从成片抽一帧作为封面；已有 `cover.jpg` 或缺少 ffmpeg / 成片时直接跳过。 */
export const ensureVideoCover = async (
  projectDir: string,
  mp4: string,
  options: { durationMs?: number } = {},
): Promise<boolean> => {
  const coverPath = join(projectDir, COVER_FILE);
  if (existsSync(coverPath)) return true;
  const input = join(projectDir, mp4);
  if (!existsSync(input)) return false;
  const deps = detectDeps();
  if (!deps.ffmpeg) return false;
  let durationMs = options.durationMs;
  if ((durationMs === undefined || durationMs <= 0) && deps.ffprobe) {
    try {
      durationMs = (await probe(deps.ffprobe, input)).durationMs;
    } catch {
      durationMs = undefined;
    }
  }
  const seconds = durationMs !== undefined && durationMs > 0 ? Math.max(0, (durationMs * COVER_AT_RATIO) / 1000) : 1;
  const temp = `${coverPath}.${process.pid}.tmp.jpg`;
  try {
    const ok = await run(deps.ffmpeg, [
      "-v",
      "error",
      "-ss",
      seconds.toFixed(3),
      "-i",
      input,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      "-y",
      temp,
    ]);
    const info = ok ? await stat(temp).catch(() => undefined) : undefined;
    if (info?.isFile() && info.size > 0) {
      await rename(temp, coverPath);
      return true;
    }
  } catch {
    // 抽帧失败不影响导出结果
  }
  await rm(temp, { force: true }).catch(() => undefined);
  return false;
};
