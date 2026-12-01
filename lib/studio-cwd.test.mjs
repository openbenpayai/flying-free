import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { studioProjectDisablesSkills, writeStudioProjectSkillPolicy } = await createJiti(import.meta.url, { moduleCache: false })
  .import("./studio-cwd.ts");

async function projectDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "flying-free-studio-cwd-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("writing the studio skill policy disables all skills and marks the folder", async (t) => {
  const cwd = await projectDir(t);
  assert.equal(studioProjectDisablesSkills(cwd), false);

  writeStudioProjectSkillPolicy(cwd);

  const settings = JSON.parse(await readFile(join(cwd, ".pi", "settings.json"), "utf8"));
  assert.deepEqual(settings.skills, ["!**"]);
  assert.equal(studioProjectDisablesSkills(cwd), true);
  // The marker is what the session loader reads, even without project trust.
  const marker = JSON.parse(await readFile(join(cwd, ".pi", "studio-project.json"), "utf8"));
  assert.equal(marker.disableSkills, true);
});

test("writing the policy keeps other project settings", async (t) => {
  const cwd = await projectDir(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "p", skills: ["existing"] }));

  writeStudioProjectSkillPolicy(cwd);

  const settings = JSON.parse(await readFile(join(cwd, ".pi", "settings.json"), "utf8"));
  assert.equal(settings.defaultProvider, "p");
  assert.deepEqual(settings.skills, ["!**"]);
});
