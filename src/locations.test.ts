/**
 * 应用位置（`locations.ts`）：默认作品目录 `~/flying-free`、配置目录 `~/.flying-free`、
 * 工作目录优先级与 Viewer 默认端口。
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  configDir,
  configFile,
  DEFAULT_VIEWER_PORT,
  defaultWorkspaceDir,
  isLegacyHomeWorkCwd,
  readSavedWorkCwd,
  resolveWorkspaceDir,
} from "./locations.ts";

const HOME = "/home/me";

test("默认位置：作品目录 ~/flying-free，配置目录 ~/.flying-free，Viewer 默认端口 31415", () => {
  assert.equal(defaultWorkspaceDir(HOME), "/home/me/flying-free");
  assert.equal(configDir(HOME), "/home/me/.flying-free");
  assert.equal(configFile("settings.json", HOME), "/home/me/.flying-free/settings.json");
  assert.equal(configFile("viewer.json", HOME), "/home/me/.flying-free/viewer.json");
  assert.equal(DEFAULT_VIEWER_PORT, 31415);
});

test("工作目录优先级：明确指定 > FLYING_FREE_HOME > settings.json 的 workCwd > 默认 ~/flying-free", () => {
  const base = { home: HOME, cwd: "/cwd", env: { FLYING_FREE_HOME: "~/EnvWorks" }, saved: "/saved/work" };
  // 1. 明确指定（相对路径按 cwd；~ 按 home）
  assert.equal(resolveWorkspaceDir({ ...base, explicit: "/explicit/work" }), "/explicit/work");
  assert.equal(resolveWorkspaceDir({ ...base, explicit: "relative/work" }), "/cwd/relative/work");
  assert.equal(resolveWorkspaceDir({ ...base, explicit: "~/Explicit" }), "/home/me/Explicit");
  // 2. 环境变量
  assert.equal(resolveWorkspaceDir(base), "/home/me/EnvWorks");
  assert.equal(resolveWorkspaceDir({ ...base, env: { FLYING_FREE_HOME: "/env/work" } }), "/env/work");
  // 3. settings.json 保存的 workCwd
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: "/saved/work" }), "/saved/work");
  // 4. 默认
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {} }), "/home/me/flying-free");
});

test("空白值不生效：空串 / 只有空白继续往下回落", () => {
  assert.equal(
    resolveWorkspaceDir({ home: HOME, env: { FLYING_FREE_HOME: "  " }, saved: "/saved/work", explicit: " " }),
    "/saved/work",
  );
  assert.equal(resolveWorkspaceDir({ home: HOME, env: { FLYING_FREE_HOME: "" }, saved: "" }), "/home/me/flying-free");
});

test("旧配置兼容：保存的 workCwd 是用户主目录时回到默认作品目录，不往主目录散落项目", () => {
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: HOME }), "/home/me/flying-free");
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: "~" }), "/home/me/flying-free");
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: "~/." }), "/home/me/flying-free");
  // 其他已保存目录（包括旧默认 ~/flying-free）继续按设置生效，不自动搬家
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: "~/flying-free" }), "/home/me/flying-free");
  // 环境变量与明确指定仍然优先
  assert.equal(
    resolveWorkspaceDir({ home: HOME, env: { FLYING_FREE_HOME: "/env/work" }, saved: HOME }),
    "/env/work",
  );
  assert.equal(resolveWorkspaceDir({ home: HOME, env: {}, saved: HOME, explicit: "/explicit/work" }), "/explicit/work");
  assert.equal(isLegacyHomeWorkCwd(HOME, HOME), true);
  assert.equal(isLegacyHomeWorkCwd("/saved/work", HOME), false);
  assert.equal(isLegacyHomeWorkCwd(null, HOME), false);
});

test("readSavedWorkCwd：只读取 settings.json 的 workCwd，缺失或坏文件返回 null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-workspace-"));
  const good = join(dir, "settings.json");
  await writeFile(good, JSON.stringify({ workCwd: "  /tmp/work  ", endpoints: [{ key: "ignored" }] }));
  assert.equal(await readSavedWorkCwd(good), "/tmp/work");
  assert.equal(await readSavedWorkCwd(join(dir, "missing.json")), null);
  const bad = join(dir, "bad.json");
  await writeFile(bad, "{not json");
  assert.equal(await readSavedWorkCwd(bad), null);
  const empty = join(dir, "empty.json");
  await writeFile(empty, JSON.stringify({ workCwd: "   " }));
  assert.equal(await readSavedWorkCwd(empty), null);
});
