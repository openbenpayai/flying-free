import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStudioResearch, writeStudioResearch } from "./studio-cwd.ts";

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "rs-"));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("no research.json reads null", () => {
  withDir((dir) => assert.equal(readStudioResearch(dir), null));
});

test("write then read round-trips lanes and cautions", () => {
  withDir((dir) => {
    writeStudioResearch(dir, {
      lanes: [{ id: "facts", title: "事实", status: "done", facts: [{ claim: "太阳是流体", source: "https://x" }] }],
      cautions: ["避免“燃烧”误用"],
    });
    const r = readStudioResearch(dir);
    assert.equal(r.lanes.length, 1);
    assert.equal(r.lanes[0].facts[0].claim, "太阳是流体");
    assert.deepEqual(r.cautions, ["避免“燃烧”误用"]);
  });
});

test("empty lanes is treated as no research", () => {
  withDir((dir) => {
    writeFileSync(join(dir, "research.json"), JSON.stringify({ lanes: [] }));
    assert.equal(readStudioResearch(dir), null);
  });
});
