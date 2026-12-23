import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ASSET_MANIFEST_FILE,
  importAsset,
  importAssets,
  readAssetManifest,
  registerGeneratedAssets,
} from "./manager.ts";

const projectDir = (): Promise<string> => mkdtemp(join(tmpdir(), "ff-assets-"));

const filesUnder = async (dir: string, prefix = ""): Promise<string[]> => {
  const output: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) output.push(...(await filesUnder(join(dir, entry.name), relative)));
    else output.push(relative);
  }
  return output.sort();
};

test("importAssets：整批导入只写一次清单，并保留类型、尺寸与标签", async () => {
  const dir = await projectDir();
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(360, 20);

  const records = await importAssets(
    dir,
    [
      { content: png, filename: "cover.png", id: "cover", tags: [" hero ", "hero", ""] },
      { content: Buffer.from("hello"), filename: "notes.txt", kind: "other", id: "notes" },
    ],
    1234,
  );

  assert.deepEqual(records.map((item) => item.id), ["cover", "notes"]);
  assert.equal(records[0]?.width, 640);
  assert.equal(records[0]?.height, 360);
  assert.deepEqual(records[0]?.tags, ["hero"]);
  assert.equal(records[0]?.createdAt, 1234);
  assert.equal(await readFile(join(dir, records[0]?.path ?? ""), "utf8").catch(() => ""), png.toString("utf8"));
  assert.equal(await readFile(join(dir, records[1]?.path ?? ""), "utf8"), "hello");
  const manifest = JSON.parse(await readFile(join(dir, ASSET_MANIFEST_FILE), "utf8")) as {
    assets: Array<{ id: string }>;
  };
  assert.deepEqual(manifest.assets.map((item) => item.id), ["cover", "notes"]);
});

test("importAssets：任一项校验失败时整批零改动", async () => {
  const dir = await projectDir();
  await importAssets(dir, [{ content: Buffer.from("old"), filename: "old.txt", id: "old" }], 1);
  const beforeManifest = await readFile(join(dir, ASSET_MANIFEST_FILE), "utf8");
  const beforeFiles = await filesUnder(dir);

  await assert.rejects(
    importAssets(dir, [
      { content: Buffer.from("new"), filename: "new.png", id: "new-image" },
      { content: Buffer.from("replace"), filename: "old.txt", id: "old", replace: true },
    ]),
    /不支持整批替换/,
  );

  assert.equal(await readFile(join(dir, ASSET_MANIFEST_FILE), "utf8"), beforeManifest);
  assert.deepEqual(await filesUnder(dir), beforeFiles);
  assert.equal(existsSync(join(dir, "assets/images/new-image.png")), false);
});

test("importAssets：重复 id 与非项目内路径不会留下素材文件", async () => {
  const dir = await projectDir();
  await assert.rejects(
    importAssets(dir, [
      { content: Buffer.from("a"), filename: "a.txt", id: "same" },
      { content: Buffer.from("b"), filename: "b.txt", id: "same" },
    ]),
    /id 重复/,
  );
  await assert.rejects(
    importAssets(dir, [{ sourcePath: "../outside.png", filename: "outside.png", id: "outside" }]),
  );
  assert.deepEqual(await filesUnder(dir), []);
});

test("importAssets：清单提交失败时回滚已链接的文件并清理临时文件", async () => {
  const dir = await projectDir();
  await mkdir(join(dir, ASSET_MANIFEST_FILE), { recursive: true });

  await assert.rejects(
    importAssets(dir, [
      { content: Buffer.from("one"), filename: "one.png", id: "one" },
      { content: Buffer.from("two"), filename: "two.png", id: "two" },
    ]),
  );

  assert.equal(existsSync(join(dir, "assets/images/one.png")), false);
  assert.equal(existsSync(join(dir, "assets/images/two.png")), false);
  const leftovers = (await filesUnder(join(dir, "assets"))).filter((path) => path.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});

test("registerGeneratedAssets：同一路径重复登记保持稳定 id，并保留 tags 与原有字段", async () => {
  const dir = await projectDir();
  const original = await importAsset(dir, {
    content: Buffer.from("first"),
    filename: "voice-intro.mp3",
    id: "voice-intro",
    tags: ["narration", "intro"],
  });

  const first = await registerGeneratedAssets(dir, [{ path: original.path, durationMs: 1200 }], 10);
  assert.equal(first[0]?.id, "voice-intro");
  assert.deepEqual(first[0]?.tags, ["narration", "intro"]);
  assert.equal(first[0]?.durationMs, 1200);
  assert.equal(first[0]?.createdAt, original.createdAt);

  await writeFile(join(dir, original.path), "second");
  const second = await registerGeneratedAssets(dir, [{ path: original.path, durationMs: 1800 }], 20);
  assert.equal(second[0]?.id, "voice-intro");
  assert.deepEqual(second[0]?.tags, ["narration", "intro"]);
  assert.equal(second[0]?.durationMs, 1800);
  assert.equal(second[0]?.updatedAt, 20);
  const manifest = await readAssetManifest(dir);
  assert.equal(manifest.assets.length, 1);
  assert.notEqual(second[0]?.sha256, first[0]?.sha256);
});

test("registerGeneratedAssets：指定 id 与其他素材冲突时自动派生唯一 id，不覆盖原素材", async () => {
  const dir = await projectDir();
  await importAsset(dir, {
    content: Buffer.from("image"),
    filename: "existing.png",
    id: "voice-intro",
  });
  await mkdir(join(dir, "assets"), { recursive: true });
  await writeFile(join(dir, "assets/voice-intro.mp3"), "audio");

  const [record] = await registerGeneratedAssets(dir, [
    { path: "assets/voice-intro.mp3", id: "voice-intro", durationMs: 900 },
  ]);
  assert.ok(record);
  assert.notEqual(record.id, "voice-intro");
  assert.match(record.id, /^aud-/);
  const manifest = await readAssetManifest(dir);
  assert.equal(manifest.assets.length, 2);
  assert.equal(manifest.assets.find((item) => item.id === "voice-intro")?.kind, "image");
});

test("registerGeneratedAssets：缺失文件报错且不改清单", async () => {
  const dir = await projectDir();
  await assert.rejects(registerGeneratedAssets(dir, [{ path: "assets/missing.mp3" }]));
  assert.deepEqual(await filesUnder(dir), []);
});
