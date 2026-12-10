/**
 * 真跑一次导出：headless Chrome + ffmpeg + ffprobe。
 * 依赖缺失、或 Chrome 在受限环境里起不来时跳过（不伪装通过）。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { preflight } from "./deps.ts";
import { ExportError, exportVideo } from "./export.ts";

const PAGE = `<!doctype html><meta charset="utf-8"><html data-duration-ms="1000"><style>
html,body{margin:0;background:#101014;overflow:hidden}
.box{position:absolute;top:100px;width:120px;height:120px;background:#4ade80;animation:move 1s linear forwards}
@keyframes move{from{left:0}to{left:520px}}
</style><div class="box"></div><script>window.__ticks=0;setInterval(()=>{window.__ticks++},100);</script></html>`;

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
  await writeFile(join(dir, "index.html"), PAGE);

  let result;
  try {
    result = await exportVideo({ projectDir: dir, canvas: { width: 640, height: 360 } });
  } catch (error) {
    if (error instanceof ExportError && /沙箱|sandbox|启动失败|超时/.test(error.message)) {
      return t.skip(`Chrome 在当前环境起不来：${error.message.slice(0, 120)}`);
    }
    throw error;
  }

  assert.equal(result.mp4, "index.mp4");
  assert.equal(result.width, 640);
  assert.equal(result.height, 360);
  assert.equal(result.fps, 30);
  assert.equal(result.totalFrames, 30);
  assert.equal(result.durationSource, "data-duration");
  assert.ok(Math.abs(result.durationMs - 1000) <= 40, `时长 ${result.durationMs}ms`);
  assert.ok(result.bytes > 1000);
  assert.deepEqual((await readdir(dir)).sort(), ["index.html", "index.mp4"]);
  assert.equal(await countFrames(deps.deps.ffprobe, join(dir, "index.mp4")), 30);
});

test("真实导出：没有动画也没有声明时长 → 默认 5 秒并给出警告", { timeout: 180_000 }, async (t) => {
  if (process.env.FF_SKIP_RENDER_INTEGRATION === "1") return t.skip("FF_SKIP_RENDER_INTEGRATION=1");
  const deps = preflight({ fresh: true });
  if (!deps.ok || !deps.deps) return t.skip("缺少依赖");
  const dir = await mkdtemp(join(tmpdir(), "ff-export-real-"));
  await writeFile(join(dir, "index.html"), "<!doctype html><p style='font:40px sans-serif'>静态页</p>");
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
