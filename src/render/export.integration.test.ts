/**
 * 真跑一次导出：headless Chrome + ffmpeg + ffprobe。
 * 依赖缺失、或 Chrome 在受限环境里起不来时跳过（不伪装通过）。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { closeAllBrowsers } from "./chrome.ts";
import { preflight } from "./deps.ts";
import { ExportError, exportVideo } from "./export.ts";

// 测试进程结束时立即关掉复用中的 Chrome，不等空闲回收（否则测试进程会多挂 60 秒）
after(async () => {
  await closeAllBrowsers().catch(() => undefined);
});

const PAGE = `<!doctype html><meta charset="utf-8"><html data-duration-ms="1000"><style>
html,body{margin:0;background:#101014;overflow:hidden}
.box{position:absolute;top:100px;width:120px;height:120px;background:#4ade80;animation:move 1s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
</style><div class="box"></div><script>window.__ticks=0;setInterval(()=>{window.__ticks++},100);</script></html>`;

/**
 * 取某一帧里"亮块"的左边界（灰度 > 100 的第一列）。
 * 用来验证时间轴：1 秒从 0 线性走到 520px，0.5 秒就该在 260px。
 */
const blockLeftAt = (ffmpeg: string, file: string, frame: number, width: number, height: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      "-v", "error",
      "-i", file,
      "-vf", `select=eq(n\\,${frame})`,
      "-vframes", "1",
      "-f", "rawvideo",
      "-pix_fmt", "gray",
      "-",
    ]);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("close", () => {
      const raw = Buffer.concat(chunks);
      if (raw.length < width * height) return reject(new Error(`解不出第 ${frame} 帧（${raw.length} 字节）`));
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if ((raw[y * width + x] as number) > 100) return resolve(x);
        }
      }
      resolve(-1);
    });
    child.on("error", reject);
  });

const countFrames = async (ffprobe: string, file: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const child = spawn(ffprobe, ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", file]);
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("close", (code) => (code === 0 ? resolve(Number(out.trim())) : reject(new Error(`ffprobe ${code}`))));
    child.on("error", reject);
  });

test("真实导出：1 秒动画 → 30 帧 H.264 mp4", { timeout: 120_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const deps = preflight({ fresh: true });
  if (!deps.ok || !deps.deps) return t.skip(`缺少依赖：${deps.missing.map((item) => item.name).join("、")}`);

  const dir = await mkdtemp(join(tmpdir(), "ff-export-real-"));
  await writeFile(join(dir, "page.html"), PAGE);
  await writeFile(join(dir, "brief.json"), JSON.stringify({ title: "年度报告" }));

  let result;
  try {
    result = await exportVideo({ projectDir: dir, canvas: { width: 640, height: 360 } });
  } catch (error) {
    if (error instanceof ExportError && /沙箱|sandbox|启动失败|超时/.test(error.message)) {
      return t.skip(`Chrome 在当前环境起不来：${error.message.slice(0, 120)}`);
    }
    throw error;
  }

  assert.equal(result.mp4, "年度报告.mp4");
  assert.equal(result.width, 640);
  assert.equal(result.height, 360);
  assert.equal(result.fps, 30);
  assert.equal(result.totalFrames, 30);
  assert.equal(result.durationSource, "data-duration");
  assert.ok(Math.abs(result.durationMs - 1000) <= 40, `时长 ${result.durationMs}ms`);
  assert.ok(result.bytes > 1000);
  assert.deepEqual((await readdir(dir)).sort(), ["brief.json", "page.html", "年度报告.mp4"].sort());
  assert.equal(await countFrames(deps.deps.ffprobe, join(dir, "年度报告.mp4")), 30);
});

test("真实导出：关键帧位置正确，且同一段动画重复导出一致", { timeout: 240_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const deps = preflight({ fresh: true });
  if (!deps.ok || !deps.deps) return t.skip("缺少依赖");
  // 1 秒从 0 线性走到 520px：第 15 帧（0.5s）应在 260px，第 0 帧在 0
  const page = `<!doctype html><meta charset="utf-8"><html data-duration-ms="1000"><style>
html,body{margin:0;background:#101014;overflow:hidden}
.box{position:absolute;top:100px;width:120px;height:120px;background:#4ade80;animation:move 1s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
</style><div class="box"></div></html>`;

  const once = async (): Promise<{ first: number; half: number }> => {
    const dir = await mkdtemp(join(tmpdir(), "ff-export-frames-"));
    await writeFile(join(dir, "page.html"), page);
    const result = await exportVideo({ projectDir: dir, canvas: { width: 640, height: 360 } });
    const file = join(dir, result.mp4);
    return {
      first: await blockLeftAt(deps.deps!.ffmpeg, file, 0, 640, 360),
      half: await blockLeftAt(deps.deps!.ffmpeg, file, 15, 640, 360),
    };
  };

  let first: { first: number; half: number };
  try {
    first = await once();
  } catch (error) {
    if (error instanceof ExportError && /沙箱|sandbox|启动失败|超时/.test(error.message)) return t.skip("Chrome 起不来");
    throw error;
  }
  assert.ok(Math.abs(first.first) <= 2, `第 0 帧应在起点，实际 ${first.first}px`);
  assert.ok(Math.abs(first.half - 260) <= 8, `0.5 秒应在 260px 附近，实际 ${first.half}px（时间轴与画面不一致）`);

  const second = await once();
  assert.equal(second.half, first.half, "同一段动画两次导出，同一时间点的画面必须一致");
});

test("真实导出：没有动画也没有声明时长 → 默认 5 秒并给出警告", { timeout: 180_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const deps = preflight({ fresh: true });
  if (!deps.ok || !deps.deps) return t.skip("缺少依赖");
  const dir = await mkdtemp(join(tmpdir(), "ff-export-real-"));
  await writeFile(join(dir, "page.html"), "<!doctype html><p style='font:40px sans-serif'>静态页</p>");
  let result;
  try {
    result = await exportVideo({ projectDir: dir, canvas: { width: 320, height: 320 }, fps: 10 });
  } catch (error) {
    if (error instanceof ExportError && /沙箱|sandbox|启动失败|超时/.test(error.message)) return t.skip("Chrome 起不来");
    throw error;
  }
  assert.equal(result.durationSource, "default");
  assert.equal(result.totalFrames, 50);
  assert.ok(result.warnings.some((warning) => /默认 5 秒/.test(warning)));
});
