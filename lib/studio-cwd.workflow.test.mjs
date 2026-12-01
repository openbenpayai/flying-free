import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStudioWorkflow, updateStudioWorkflow } from "./studio-cwd.ts";

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "wf-"));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a project with no state file starts at brief", () => {
  withDir((dir) => {
    const s = readStudioWorkflow(dir);
    assert.equal(s.stage, "brief");
    assert.deepEqual(s.completed, []);
  });
});

test("update advances the stage, records completions and writes the file", () => {
  withDir((dir) => {
    const next = updateStudioWorkflow(dir, {
      stage: "preview",
      completed: ["brief", "research", "drafts"],
      artifacts: { preview: ["index.html"] },
    });
    assert.equal(next.stage, "preview");
    assert.deepEqual(next.completed, ["brief", "research", "drafts"]);
    assert.equal(existsSync(join(dir, "workflow-state.json")), true);
    const onDisk = JSON.parse(readFileSync(join(dir, "workflow-state.json"), "utf8"));
    assert.equal(onDisk.stage, "preview");
    assert.deepEqual(onDisk.artifacts.preview, ["index.html"]);
  });
});

test("an unknown stage is ignored and an invalid completed entry dropped", () => {
  withDir((dir) => {
    updateStudioWorkflow(dir, { stage: "brief" });
    const next = updateStudioWorkflow(dir, { stage: "nope", completed: ["brief", "bogus"] });
    assert.equal(next.stage, "brief");
    assert.deepEqual(next.completed, ["brief"]);
  });
});

test("choices and artifacts merge across updates", () => {
  withDir((dir) => {
    updateStudioWorkflow(dir, { choices: { style: "paper-editorial" }, artifacts: { brief: ["brief.json"] } });
    const next = updateStudioWorkflow(dir, { choices: { audience: "kids" }, artifacts: { drafts: ["drafts.json"] } });
    assert.deepEqual(next.choices, { style: "paper-editorial", audience: "kids" });
    assert.deepEqual(next.artifacts.brief, ["brief.json"]);
    assert.deepEqual(next.artifacts.drafts, ["drafts.json"]);
  });
});
