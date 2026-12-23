import assert from "node:assert/strict";
import { test } from "node:test";
import { findChrome, preflight } from "./deps.ts";

test("findChrome：环境变量优先，其次常见安装位置；找不到返回 undefined", () => {
  const exists = (path: string): boolean => path === "/Applications/Chromium.app/Contents/MacOS/Chromium";
  assert.equal(findChrome({ env: {}, exists }), "/Applications/Chromium.app/Contents/MacOS/Chromium");
  assert.equal(findChrome({ env: { FF_CHROME_PATH: "/tmp/chrome" }, exists: (path) => path === "/tmp/chrome" }), "/tmp/chrome");
  // 环境变量给了但那个路径不存在：退回常见位置
  assert.equal(findChrome({ env: { FF_CHROME_PATH: "/nope" }, exists }), "/Applications/Chromium.app/Contents/MacOS/Chromium");
  assert.equal(findChrome({ env: {}, exists: () => false }), undefined);
});

test("findChrome 不依赖 ffmpeg：自检拼图只要 Chrome", () => {
  const exists = (path: string): boolean => path === "/usr/bin/chromium";
  assert.equal(findChrome({ env: {}, exists }), "/usr/bin/chromium");
  const preflightResult = preflight({ env: {}, exists, fresh: true });
  assert.equal(preflightResult.ok, false, "没有 ffmpeg / ffprobe 时导出不可用");
  assert.deepEqual(preflightResult.missing.map((item) => item.name).sort(), ["ffmpeg", "ffprobe"]);
});
