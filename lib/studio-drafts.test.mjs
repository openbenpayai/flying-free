import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStudioDrafts, selectStudioDraft } from "./studio-cwd.ts";

function withDir(drafts, fn) {
  const dir = mkdtempSync(join(tmpdir(), "dr-"));
  try {
    if (drafts) writeFileSync(join(dir, "drafts.json"), JSON.stringify(drafts));
    return fn(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("no drafts.json reads null", () => {
  withDir(null, (dir) => assert.equal(readStudioDrafts(dir), null));
});

test("reads versions and dimensions", () => {
  withDir({ comparisonDimensions: ["钩子"], versions: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }, (dir) => {
    const d = readStudioDrafts(dir);
    assert.equal(d.versions.length, 2);
    assert.deepEqual(d.comparisonDimensions, ["钩子"]);
  });
});

test("empty versions is treated as no drafts", () => {
  withDir({ versions: [] }, (dir) => assert.equal(readStudioDrafts(dir), null));
});

test("select records the chosen version", () => {
  withDir({ versions: [{ id: "a", name: "A" }] }, (dir) => {
    const next = selectStudioDraft(dir, "a");
    assert.equal(next.selected, "a");
    assert.equal(readStudioDrafts(dir).selected, "a");
  });
});

test("select on missing drafts returns null", () => {
  withDir(null, (dir) => assert.equal(selectStudioDraft(dir, "x"), null));
});
