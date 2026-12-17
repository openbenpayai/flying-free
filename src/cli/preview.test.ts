/** `preview` 静态服务：服务 page.html 与项目内相对资源，拒绝越界、缺失与写入方法。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CliError } from "./errors.ts";
import { startPreviewServer } from "./preview.ts";

test("preview：/ 返回 page.html，相对资源可访问，缺失 404，越界 403，POST 405", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-cli-preview-"));
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>hi</h1>", "utf8");
  await mkdir(join(dir, "assets"), { recursive: true });
  await writeFile(join(dir, "assets", "a.txt"), "asset-body", "utf8");

  const server = await startPreviewServer({ projectDir: dir, port: 0 });
  try {
    assert.equal(server.project, dir.split("/").pop());
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

    const root = await fetch(server.url);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(await root.text(), "<!doctype html><h1>hi</h1>");

    const asset = await fetch(`${server.url}assets/a.txt`);
    assert.equal(asset.status, 200);
    assert.equal(await asset.text(), "asset-body");

    const head = await fetch(`${server.url}page.html`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const missing = await fetch(`${server.url}missing.txt`);
    assert.equal(missing.status, 404);

    const traversal = await fetch(`${server.url}%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    assert.equal(traversal.status, 403);

    const post = await fetch(server.url, { method: "POST" });
    assert.equal(post.status, 405);
  } finally {
    await server.close();
  }
});

test("preview：没有 page.html 或目录不存在时报 CliError", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-cli-preview-empty-"));
  await assert.rejects(
    () => startPreviewServer({ projectDir: dir, port: 0 }),
    (error: unknown) => error instanceof CliError && error.code === "no_page",
  );
  await assert.rejects(
    () => startPreviewServer({ projectDir: join(dir, "nope"), port: 0 }),
    (error: unknown) => error instanceof CliError && error.code === "no_project",
  );
});
