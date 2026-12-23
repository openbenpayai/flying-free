import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { QualityAuditSummary } from "../quality/report.ts";
import { QUALITY_FILE, readQualityState, recordQualityCheck } from "./state.ts";

const tempProject = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-state-quality-"));
  await writeFile(join(dir, "page.html"), "<!doctype html><h1>v1</h1>");
  return dir;
};

const summary = {
  pageErrors: [],
  blockedRequests: [],
  warnings: [],
  width: 1920,
  height: 1080,
  durationMs: 5000,
  frames: 6,
};

const audit: QualityAuditSummary = {
  overall: "warning",
  issueCount: 1,
  visualReviewRequired: true,
  layers: {
    engineering: { status: "pass", errors: 0, warnings: 0 },
    layout: { status: "pass", errors: 0, warnings: 0 },
    timeline: { status: "pass", errors: 0, warnings: 0 },
    render: { status: "warning", errors: 0, warnings: 1 },
  },
};

test("quality.json：读取旧记录，保存新审计摘要，并在页面修改后标记过期", async () => {
  const dir = await tempProject();
  await recordQualityCheck(dir, "page.html", summary, 1000);
  const legacy = await readQualityState(dir);
  assert.equal(legacy.checked, true);
  assert.equal(legacy.audit, undefined);

  const record = await recordQualityCheck(dir, "page.html", { ...summary, audit }, 2000);
  assert.deepEqual(record?.audit, audit);
  const saved = JSON.parse(await readFile(join(dir, QUALITY_FILE), "utf8")) as {
    checks: Record<string, { audit?: QualityAuditSummary }>;
  };
  assert.deepEqual(saved.checks["page.html"]?.audit, audit);

  const fresh = await readQualityState(dir);
  assert.equal(fresh.checked, true);
  assert.deepEqual(fresh.audit, audit);

  await writeFile(join(dir, "page.html"), "<!doctype html><h1>v2</h1>");
  const stale = await readQualityState(dir);
  assert.equal(stale.checked, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.audit, undefined);
});

test("quality.json：损坏或不完整的 audit 会被忽略，不影响旧质量记录读取", async () => {
  const dir = await tempProject();
  await recordQualityCheck(dir, "page.html", { ...summary, audit }, 1000);
  const file = join(dir, QUALITY_FILE);
  const saved = JSON.parse(await readFile(file, "utf8")) as {
    checks: Record<string, { audit?: Partial<QualityAuditSummary> }>;
  };
  saved.checks["page.html"]!.audit = { overall: "pass", issueCount: 0 };
  await writeFile(file, JSON.stringify(saved));

  const state = await readQualityState(dir);
  assert.equal(state.checked, true);
  assert.equal(state.errors, 0);
  assert.equal(state.audit, undefined);
});
