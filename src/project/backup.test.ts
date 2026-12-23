/**
 * 上次有效作品备份的判定：只有自检通过（无报错 / 拦截请求）或已导出的 page.html
 * 在被覆盖前才更新唯一备份；不通过的中间态不占用备份位。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { backupValidPageBeforeChange, readPageBackup, restorePageBackup } from "./backup.ts";

const sha1 = (content: string): string => createHash("sha1").update(content).digest("hex");

const writeQuality = async (
  dir: string,
  content: string,
  patch: { errors?: number; blockedRequests?: number } = {},
): Promise<void> => {
  await mkdir(join(dir, ".ff"), { recursive: true });
  await writeFile(
    join(dir, ".ff", "quality.json"),
    JSON.stringify({
      version: 1,
      checks: {
        "page.html": {
          entry: "page.html",
          hash: sha1(content),
          checkedAt: 1,
          errors: 0,
          blockedRequests: 0,
          warnings: 0,
          width: 1920,
          height: 1080,
          durationMs: 1000,
          frames: 2,
          ...patch,
        },
      },
    }),
  );
};

const projectWithPage = async (content: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-backup-"));
  await writeFile(join(dir, "page.html"), content);
  return dir;
};

test("只备份自检通过的有效页面；有页面错误或拦截请求的版本不覆盖备份", async () => {
  const v1 = "<!doctype html><h1>V1</h1>";
  const dir = await projectWithPage(v1);

  // 没有自检记录：不算有效，不备份
  assert.equal(await backupValidPageBeforeChange(dir, "<h1>V2</h1>"), false);
  assert.equal(await readPageBackup(dir), null);

  // 自检有报错：不备份
  await writeQuality(dir, v1, { errors: 2 });
  assert.equal(await backupValidPageBeforeChange(dir, "<h1>V2</h1>"), false);
  assert.equal(await readPageBackup(dir), null);

  // 页面无报错但有被拦截的外网请求：不备份
  await writeQuality(dir, v1, { blockedRequests: 1 });
  assert.equal(await backupValidPageBeforeChange(dir, "<h1>V2</h1>"), false);
  assert.equal(await readPageBackup(dir), null);

  // 自检通过：备份 V1
  await writeQuality(dir, v1);
  assert.equal(await backupValidPageBeforeChange(dir, "<h1>V2</h1>"), true);
  assert.equal((await readPageBackup(dir))?.content.toString("utf8"), v1);

  // 内容未变化时不重复写
  await writeFile(join(dir, "page.html"), v1);
  assert.equal(await backupValidPageBeforeChange(dir, v1), false);

  // 恢复：备份写回 page.html
  const restored = await restorePageBackup(dir);
  assert.equal(restored?.content.toString("utf8"), v1);
  assert.equal(restored?.previousPreserved, false);
});

test("依赖指纹：自检产物（拼图 / 局部截图 / 封面）不改变指纹，作品内容改变才变", async () => {
  const { calculateProjectFingerprint } = await import("./fingerprint.ts");
  const dir = await mkdtemp(join(tmpdir(), "ff-fingerprint-"));
  await writeFile(join(dir, "page.html"), "<!doctype html>");
  await mkdir(join(dir, "assets"), { recursive: true });
  await writeFile(join(dir, "assets", "voice.mp3"), "voice");

  const before = await calculateProjectFingerprint(dir);

  // 自检产物全部写一遍：指纹必须不变，否则刚导出的成片会被误标过期
  for (const name of ["preview.jpg", "preview-detail.jpg", "preview-crop-1.jpg", "cover.jpg"]) {
    await writeFile(join(dir, name), "jpeg");
  }
  const afterPreview = await calculateProjectFingerprint(dir);
  assert.equal(afterPreview.fingerprint, before.fingerprint, "自检产物不参与依赖指纹");

  // 作品内容变了才算变
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>改过</h1>");
  const afterEdit = await calculateProjectFingerprint(dir);
  assert.notEqual(afterEdit.fingerprint, before.fingerprint, "改页面要改变指纹");
});
