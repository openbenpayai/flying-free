/**
 * 目录浏览（`dirs.ts`）：列子目录、隐藏项与符号链接不列、`~` 展开、新建目录的各类失败。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDirectory, DirError, expandPath, listDirectories } from "./dirs.ts";

test("expandPath：~ 展开，相对路径按 home 解析", () => {
  assert.equal(expandPath("~", "/home/me"), "/home/me");
  assert.equal(expandPath("~/code", "/home/me"), "/home/me/code");
  assert.equal(expandPath("/abs/path", "/home/me"), "/abs/path");
  assert.equal(expandPath("  rel/path  ", "/home/me"), "/home/me/rel/path");
  assert.equal(expandPath("", "/home/me"), "/home/me");
});

test("listDirectories：只列子目录，隐藏目录 / 符号链接 / 文件都不列", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-dirs-"));
  await mkdir(join(root, "alpha"));
  await mkdir(join(root, "beta"));
  await mkdir(join(root, ".hidden"));
  await mkdir(join(root, "project-x", "sessions"), { recursive: true });
  await writeFile(join(root, "file.txt"), "x", "utf8");
  await mkdir(join(root, "outside"), { recursive: true });
  await symlink(join(root, "outside"), join(root, "link")).catch(() => undefined);

  const listing = await listDirectories(root);
  assert.equal(listing.path, root);
  assert.deepEqual(
    listing.dirs.map((dir) => dir.name),
    ["alpha", "beta", "outside", "project-x"],
    "符号链接 link 不列；它指向的 outside 是真目录，照常列出",
  );
  assert.equal(listing.dirs.find((dir) => dir.name === "project-x")?.project, true);
  assert.equal(listing.dirs.find((dir) => dir.name === "alpha")?.project, undefined);
  assert.equal(listing.dirs.find((dir) => dir.name === "beta")?.note, undefined, "空目录不给 note");
});

test("listDirectories：根目录的 parent 是 null", async () => {
  const listing = await listDirectories("/");
  assert.equal(listing.parent, null);
});

test("listDirectories：不存在 404，不是目录 400", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-dirs-"));
  await assert.rejects(() => listDirectories(join(root, "nope")), (error: unknown) => {
    assert.ok(error instanceof DirError);
    assert.equal(error.status, 404);
    return true;
  });

  const file = join(root, "file.txt");
  await writeFile(file, "x", "utf8");
  await assert.rejects(() => listDirectories(file), (error: unknown) => {
    assert.ok(error instanceof DirError);
    assert.equal(error.status, 400);
    return true;
  });
});

test("createDirectory：成功 / 重名 409 / 父目录不存在 404 / 非法名字 400", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-dirs-"));

  const created = await createDirectory(root, "新项目");
  assert.equal(created, join(root, "新项目"));
  assert.deepEqual((await listDirectories(root)).dirs.map((dir) => dir.name), ["新项目"]);

  await assert.rejects(() => createDirectory(root, "新项目"), (error: unknown) => {
    assert.ok(error instanceof DirError);
    assert.equal(error.status, 409);
    return true;
  });

  await assert.rejects(() => createDirectory(join(root, "nope"), "x"), (error: unknown) => {
    assert.ok(error instanceof DirError);
    assert.equal(error.status, 404);
    return true;
  });

  for (const bad of ["", "  ", "a/b", "..", ".", ".hidden", "a\\b"]) {
    await assert.rejects(() => createDirectory(root, bad), (error: unknown) => {
      assert.ok(error instanceof DirError);
      assert.equal(error.status, 400);
      return true;
    }, `名字 ${JSON.stringify(bad)} 应该被拒`);
  }
});
