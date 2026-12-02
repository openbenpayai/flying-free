import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { collectLocalAssetRefs, bundleHtmlWithAssets } = await createJiti(import.meta.url, { moduleCache: false })
  .import("./html-bundle.ts");

async function projectDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "flying-free-html-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("collects relative src/poster, url() and audio refs, skips remote and /api", () => {
  const html = `
    <img src="assets/ref-01.png">
    <video src='assets/clip.mp4' poster="./assets/poster.webp"></video>
    <div style="background:url(assets/bg.jpg)"></div>
    <a href="https://example.com/x.png">x</a>
    <img src="data:image/png;base64,AAAA">
    <img src="/api/files/foo.png">
    <script>new Audio("assets/bgm.m4a")</script>
  `;
  const refs = collectLocalAssetRefs(html);
  assert.deepEqual(refs.sort(), ["assets/bgm.m4a", "assets/bg.jpg", "assets/ref-01.png", "assets/poster.webp", "assets/clip.mp4"].sort());
});

test("bundles the page with only the assets it references, keeping relative paths", async (t) => {
  const dir = await projectDir(t);
  await mkdir(join(dir, "assets"), { recursive: true });
  await writeFile(join(dir, "index.html"), '<img src="assets/ref-01.png"><span>hi</span>');
  await writeFile(join(dir, "assets", "ref-01.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(dir, "assets", "unused.png"), Buffer.from([1, 2, 3]));
  await writeFile(join(dir, "config.json"), "{}");

  const { zip, name } = bundleHtmlWithAssets(join(dir, "index.html"));
  assert.equal(name, "project.zip");
  const text = zip.toString("latin1");
  // The referenced asset and the page are in; the unused asset and config.json are not.
  assert.ok(text.includes("assets/ref-01.png"), "keeps the referenced asset");
  assert.ok(text.includes("index.html"), "includes the page");
  assert.ok(!text.includes("unused.png"), "skips an unreferenced asset");
  assert.ok(!text.includes("config.json"), "skips unrelated project files");
});
