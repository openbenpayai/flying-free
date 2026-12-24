/**
 * 双页一致性抽检的 JPEG 比较（P3）。
 *
 * 两个独立渲染进程对同一帧的像素栅格化偶尔会有极小的抗锯齿 / 阴影差异
 * （实测 200 万像素里 190 个像素最大差 6，PSNR > 80dB），肉眼不可见。
 * 逐字节比较会把这种噪声误判成画面不一致并触发整段串行回退。
 *
 * 判定规则：先做字节相等快路径；不同则用 ffmpeg 解码两张 JPEG 计算 PSNR，
 * 只有 PSNR ≥ 50dB（平均误差极小、不可能掩盖排版 / 内容 / 颜色差异）才算一致。
 * 解码失败、超时或输出无法解析一律按「不一致」处理，保守回退。
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MIN_EQUIVALENT_PSNR_DB = 50;

/** 从 ffmpeg psnr 滤镜的 stderr 里取 average PSNR；没有则返回 undefined。 */
export const parsePsnrAverage = (stderr: string): number | undefined => {
  const match = /average:([0-9]+(?:\.[0-9]+)?|inf)/i.exec(stderr);
  if (!match) return undefined;
  const value = match[1] as string;
  if (/^inf$/i.test(value)) return Number.POSITIVE_INFINITY;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export type FrameMatcher = (a: Buffer, b: Buffer) => Promise<boolean>;

const runPsnr = async (ffmpeg: string, fileA: string, fileB: string): Promise<number | undefined> =>
  new Promise<number | undefined>((resolve) => {
    const child = spawn(
      ffmpeg,
      ["-hide_banner", "-v", "info", "-i", fileA, "-i", fileB, "-lavfi", "[0:v][1:v]psnr", "-f", "null", "-"],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 16_000) stderr = stderr.slice(-8000);
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 已退出
      }
    }, 15_000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(parsePsnrAverage(stderr));
    });
  });

/** 创建 JPEG 比较器：字节相等直接通过；否则用 ffmpeg PSNR 判定是否为可忽略的栅格化差异。 */
export const createJpegMatcher = (ffmpeg: string, minPsnrDb = MIN_EQUIVALENT_PSNR_DB): FrameMatcher => {
  return async (a: Buffer, b: Buffer): Promise<boolean> => {
    if (a.equals(b)) return true;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "ff-frame-compare-"));
      const fileA = join(dir, "a.jpg");
      const fileB = join(dir, "b.jpg");
      await Promise.all([writeFile(fileA, a), writeFile(fileB, b)]);
      const psnr = await runPsnr(ffmpeg, fileA, fileB);
      return psnr !== undefined && psnr >= minPsnrDb;
    } catch {
      return false;
    } finally {
      if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
};
