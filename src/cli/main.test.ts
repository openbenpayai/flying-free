import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runCli } from "./main.ts";
import { USAGE } from "./main.ts";

const tmp = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const run = async (argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
};

const writeFiles = async (root: string, files: Record<string, string>): Promise<void> => {
  for (const [relative, content] of Object.entries(files)) {
    const file = join(root, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
};

const treeOf = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), relative);
      else out.push(relative);
    }
  };
  await walk(root, "");
  return out.sort();
};

test("USAGE：列出新增的 lint / timeline / build / check 与 inspect --detail", () => {
  for (const token of ["lint", "timeline", "build", "check", "--detail summary|full"]) {
    assert.ok(USAGE.includes(token), `USAGE 缺少 ${token}`);
  }
});

test("CLI lint / timeline / build：--json 单份 JSON，阻塞问题返回非零退出码", async () => {
  const dir = await tmp("ff-cli-new-");
  await writeFiles(dir, {
    "page.html": '<!doctype html><html data-duration-ms="5000"><body>ok</body></html>',
  });

  // lint 失败（缺 .project.json 仅 warning 不阻塞；这里制造缺页面？用不存在的音频制造 error）
  await writeFiles(dir, {
    "page.html": `<!doctype html><html data-duration-ms="5000"><body><script>window.__ff={meta:{durationMs:5000,audio:{voice:[{id:"v1",path:"assets/nope.mp3",startMs:0}]}}};</script></body></html>`,
  });
  const lintFail = await run(["lint", dir, "--json"]);
  assert.equal(lintFail.code, 1);
  const lintPayload = JSON.parse(lintFail.stdout) as { success: boolean; command: string; status: string; issues: Array<{ code: string }> };
  assert.equal(lintPayload.success, false);
  assert.equal(lintPayload.command, "lint");
  assert.equal(lintPayload.status, "fail");
  assert.ok(lintPayload.issues.some((issue) => issue.code === "page_audio_missing"));

  // timeline 没有 composition：明确提示且退出 0
  const timelineEmpty = await run(["timeline", dir, "--json"]);
  assert.equal(timelineEmpty.code, 0);
  const timelinePayload = JSON.parse(timelineEmpty.stdout) as { hasComposition: boolean; message?: string };
  assert.equal(timelinePayload.hasComposition, false);
  assert.match(timelinePayload.message ?? "", /composition\.json/);

  // build --dry-run 不写任何工程数据；无 composition 时冲突退出 1
  const before = await treeOf(dir);
  const dry = await run(["build", dir, "--dry-run", "--json"]);
  assert.equal(dry.code, 1);
  const dryPayload = JSON.parse(dry.stdout) as { ok: boolean; dryRun: boolean; conflicts: Array<{ code: string }> };
  assert.equal(dryPayload.ok, false);
  assert.equal(dryPayload.dryRun, true);
  assert.ok(dryPayload.conflicts.some((conflict) => conflict.code === "no_scenes"));
  assert.deepEqual(await treeOf(dir), before, "build --dry-run 不写入任何工程数据");
});

test("CLI build：正式组装写入 page.html 并以 0 退出；冲突时保留原页面", async () => {
  const dir = await tmp("ff-cli-build-");
  await writeFiles(dir, {
    "composition.json": JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [{ id: "a", name: "第一幕", source: "scenes/a.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 }],
      sounds: [],
    }),
    "scenes/a.html": "<div>scene a</div>",
  });
  const built = await run(["build", dir, "--json"]);
  assert.equal(built.code, 0);
  const payload = JSON.parse(built.stdout) as { ok: boolean; page: string; sceneCount: number; dryRun: boolean };
  assert.equal(payload.ok, true);
  assert.equal(payload.page, "page.html");
  assert.equal(payload.sceneCount, 1);
  assert.equal(payload.dryRun, false);
  assert.match(await readFile(join(dir, "page.html"), "utf8"), /id="ff-scene-a"/);

  const original = await readFile(join(dir, "page.html"), "utf8");
  await writeFile(
    join(dir, "composition.json"),
    JSON.stringify({
      version: 1,
      durationMode: "extend",
      scenes: [{ id: "a", name: "第一幕", source: "scenes/missing.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 }],
      sounds: [],
    }),
  );
  const conflict = await run(["build", dir, "--json"]);
  assert.equal(conflict.code, 1);
  assert.equal(await readFile(join(dir, "page.html"), "utf8"), original);
});

test("CLI check / inspect：参数校验失败时输出单份 JSON 并返回非零", async () => {
  const dir = await tmp("ff-cli-check-");
  await writeFiles(dir, { "page.html": "<!doctype html>" });

  const badPreset = await run(["check", dir, "--preset", "nope", "--json"]);
  assert.equal(badPreset.code, 1);
  const payload = JSON.parse(badPreset.stdout) as { success: boolean; code?: string; error?: string };
  assert.equal(payload.success, false);
  assert.equal(payload.code, "invalid_args");
  assert.match(payload.error ?? "", /--preset/);

  const badDetail = await run(["inspect", dir, "--detail", "nope", "--json"]);
  assert.equal(badDetail.code, 1);
  const detailPayload = JSON.parse(badDetail.stdout) as { success: boolean; code?: string };
  assert.equal(detailPayload.success, false);
  assert.equal(detailPayload.code, "invalid_args");

  const lintHelp = await run(["lint", "--help"]);
  assert.equal(lintHelp.code, 0);
  assert.match(lintHelp.stdout, /flying-free lint/);
  const checkHelp = await run(["check", "--help"]);
  assert.equal(checkHelp.code, 0);
  assert.match(checkHelp.stdout, /flying-free check/);
});
