import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCaptions, upsertCaption } from "./captions.ts";

test("readCaptions：保留时间非法的字幕，不静默过滤，写入时再明确报错", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-captions-invalid-"));
  await mkdir(join(dir, "captions"), { recursive: true });
  await writeFile(
    join(dir, "captions", "captions.json"),
    JSON.stringify({
      version: 1,
      cues: [{ id: "bad", text: "时间倒置", startMs: 2000, endMs: 1000 }],
    }),
  );
  const document = await readCaptions(dir);
  assert.equal(document.cues.length, 1);
  assert.equal(document.cues[0]?.id, "bad");

  await assert.rejects(
    () => upsertCaption(dir, { id: "next", text: "新字幕", startMs: 0, endMs: 800 }),
    /时间范围不合法/,
    "保留非法记录后写入会明确拒绝，不能悄悄把它丢掉",
  );
});
