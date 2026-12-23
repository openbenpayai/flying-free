import assert from "node:assert/strict";
import { hostname } from "node:os";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  EXPORT_LOCK_FILE,
  ExportBusyError,
  acquireExportLease,
  readExportRuntimeStatus,
} from "./export-coordinator.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));
const staleToken = "stale-token";

test("导出租约：同一项目互斥，进度实时可见，完成与失败都会释放锁", async () => {
  const projectDir = await tempDir("ff-export-lease-");
  const initial = await readExportRuntimeStatus(projectDir);
  assert.deepEqual(initial, { busy: null, error: null });

  const lease = await acquireExportLease(projectDir, { kind: "export", progress: 1, text: "准备导出…" });
  try {
    assert.deepEqual(await readExportRuntimeStatus(projectDir), {
      busy: { kind: "export", progress: 1, text: "准备导出…" },
      error: null,
    });
    await assert.rejects(
      () => acquireExportLease(projectDir, { kind: "export", progress: 1, text: "第二个导出" }),
      (error: unknown) => error instanceof ExportBusyError && error.code === "EXPORT_BUSY",
    );

    lease.update({ kind: "export", progress: 48, text: "渲染 48%" });
    assert.equal((await readExportRuntimeStatus(projectDir)).busy?.progress, 48);
    await lease.finish({ code: "render_failed", message: "导出失败", at: 1234 });
  } finally {
    await lease.finish(null);
  }

  const failed = await readExportRuntimeStatus(projectDir);
  assert.equal(failed.busy, null);
  assert.deepEqual(failed.error, { code: "render_failed", message: "导出失败", at: 1234 });

  const next = await acquireExportLease(projectDir, { kind: "export", progress: 2, text: "重新导出" });
  try {
    const active = await readExportRuntimeStatus(projectDir);
    assert.equal(active.busy?.text, "重新导出");
    assert.equal(active.error, null);
  } finally {
    await next.finish(null);
  }
  assert.deepEqual(await readExportRuntimeStatus(projectDir), { busy: null, error: null });
});

test("导出租约：过期锁可被接管，新租约不会被旧所有者释放", async () => {
  const projectDir = await tempDir("ff-export-stale-");
  await mkdir(join(projectDir, ".ff"), { recursive: true });
  const now = Date.now();
  await writeFile(
    join(projectDir, EXPORT_LOCK_FILE),
    JSON.stringify({
      token: staleToken,
      pid: process.pid,
      host: hostname(),
      startedAt: now - 60_000,
      updatedAt: now - 45_000,
    }),
  );

  const lease = await acquireExportLease(projectDir, { kind: "export", progress: 3, text: "接管导出" });
  try {
    assert.notEqual(lease.token, staleToken);
    assert.equal((await readExportRuntimeStatus(projectDir)).busy?.text, "接管导出");
  } finally {
    await lease.finish(null);
  }
});

test("导出租约：旧租约完成时不会清除新租约的状态或锁", async () => {
  const projectDir = await tempDir("ff-export-takeover-");
  const oldLease = await acquireExportLease(projectDir, { kind: "export", progress: 5, text: "旧导出" });
  const now = Date.now();
  await writeFile(
    join(projectDir, EXPORT_LOCK_FILE),
    JSON.stringify({
      token: oldLease.token,
      pid: process.pid,
      host: hostname(),
      startedAt: now - 60_000,
      updatedAt: now - 45_000,
    }),
  );

  const newLease = await acquireExportLease(projectDir, { kind: "export", progress: 10, text: "新导出" });
  try {
    await oldLease.finish({ code: "render_failed", message: "旧导出失败", at: 1234 });
    const status = await readExportRuntimeStatus(projectDir);
    assert.equal(status.busy?.text, "新导出");
    assert.equal(status.error, null);
  } finally {
    await newLease.finish(null);
  }
  assert.deepEqual(await readExportRuntimeStatus(projectDir), { busy: null, error: null });
});
