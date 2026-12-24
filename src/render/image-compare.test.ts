import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_EQUIVALENT_PSNR_DB, parsePsnrAverage } from "./image-compare.ts";

test("parsePsnrAverage：解析 ffmpeg psnr 输出（含 inf），无法解析返回 undefined", () => {
  assert.equal(
    parsePsnrAverage("PSNR y:82.641093 u:inf v:inf average:84.402005 min:84.402005 max:84.402005"),
    84.402005,
  );
  assert.equal(parsePsnrAverage("PSNR y:inf u:inf v:inf average:inf min:inf max:inf"), Number.POSITIVE_INFINITY);
  assert.equal(parsePsnrAverage("[Parsed_psnr_0 @ 0x1] PSNR y:31.2 u:40.1 v:41.0 average:32.123456 min:31.2 max:38"), 32.123456);
  assert.equal(parsePsnrAverage(""), undefined);
  assert.equal(parsePsnrAverage("no psnr here"), undefined);
  assert.equal(MIN_EQUIVALENT_PSNR_DB, 50);
});
