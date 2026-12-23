import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildStandaloneHtml } from "./deliver.ts";

const project = async (files: Record<string, string | Buffer>): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-deliver-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
};

test("离线 HTML：内联 CSS / 属性素材与 window.__ff.meta.audio 路径，并注入播放运行时", async () => {
  const html = `<!doctype html><html><head>
<link rel="stylesheet" href="assets/style.css">
</head><body>
<img src="assets/pic.png">
<script>
window.__ff = {
  meta: {
    durationMs: 8000,
    audio: {
      "voice": [{"path":"assets/voice.mp3","startMs":0}],
      "music": {"path":"assets/music.m4a"},
      "sounds": [{"path":"assets/whoosh.wav","startMs":1000}, {"path":"assets/missing.ogg"}]
    }
  }
};
</script>
</body></html>`;
  const dir = await project({
    "page.html": html,
    "assets/style.css": "body{background:url(assets/pic.png)}",
    "assets/pic.png": Buffer.from([1, 2, 3]),
    "assets/voice.mp3": Buffer.from("voice"),
    "assets/music.m4a": Buffer.from("music"),
    "assets/whoosh.wav": Buffer.from("whoosh"),
  });

  const result = await buildStandaloneHtml(dir);

  assert.match(result.html, /data:image\/png;base64,/);
  assert.match(result.html, /data:audio\/mpeg;base64,/);
  assert.match(result.html, /data:audio\/mp4;base64,/);
  assert.match(result.html, /data:audio\/wav;base64,/);
  assert.ok(!result.html.includes('"path":"assets/voice.mp3"'), "音频 JSON 路径应替换为 data URI");
  assert.ok(result.html.includes('"path":"assets/missing.ogg"'), "缺失音频保留原路径并记录");
  assert.ok(result.skipped.includes("assets/missing.ogg"));
  assert.equal(result.html.split('data-ff-player="1"').length - 1, 1, "下载 HTML 也注入一次播放运行时");
  assert.deepEqual((await readdir(dir)).sort(), ["assets", "page.html"], "只读，不在项目里写文件");
});
