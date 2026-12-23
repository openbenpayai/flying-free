/**
 * 作品实际尺寸探测：MP4 `tkhd` 宽高（含旋转矩阵）与页面 `window.__ff.meta` 声明。
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvasLabelOf, readDeclaredHtmlSize, readMp4Size } from "./media.ts";

const box = (type: string, ...payloads: Buffer[]): Buffer => {
  const body = Buffer.concat(payloads);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, "latin1");
  body.copy(out, 8);
  return out;
};

const FIXED_ONE = 0x00010000;

interface TkhdOptions {
  width: number;
  height: number;
  version?: 0 | 1;
  /** 90° 旋转：a=0、d=0、b=1（编码尺寸与显示尺寸互换） */
  rotated?: boolean;
}

const tkhd = ({ width, height, version = 0, rotated = false }: TkhdOptions): Buffer => {
  const payload = Buffer.alloc(version === 1 ? 96 : 84);
  payload.writeUInt8(version, 0);
  const matrixStart = version === 1 ? 52 : 40;
  if (rotated) {
    payload.writeInt32BE(0, matrixStart);
    payload.writeInt32BE(FIXED_ONE, matrixStart + 4);
    payload.writeInt32BE(-FIXED_ONE, matrixStart + 8);
    payload.writeInt32BE(0, matrixStart + 12);
  } else {
    payload.writeInt32BE(FIXED_ONE, matrixStart);
    payload.writeInt32BE(FIXED_ONE, matrixStart + 12);
  }
  const offset = version === 1 ? 88 : 76;
  payload.writeUInt32BE(width * 65536, offset);
  payload.writeUInt32BE(height * 65536, offset + 4);
  return box("tkhd", payload);
};

const mp4 = (options: TkhdOptions | TkhdOptions[]): Buffer => {
  const tracks = Array.isArray(options) ? options : [options];
  return Buffer.concat([
    box("ftyp", Buffer.from("isom0000isom", "latin1")),
    box("mdat", Buffer.from("fake")),
    box("moov", ...tracks.map((track) => box("trak", tkhd(track)))),
  ]);
};

const tempMp4 = async (data: Buffer): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-media-"));
  const file = join(dir, "video.mp4");
  await writeFile(file, data);
  return file;
};

test("readMp4Size：竖屏成片读出真实 1080×1920，与声明画幅无关", async () => {
  const file = await tempMp4(mp4({ width: 1080, height: 1920 }));
  assert.deepEqual(await readMp4Size(file), { width: 1080, height: 1920 });
});

test("readMp4Size：支持 version 1 的 tkhd、多 track（取第一条视频轨）与旋转矩阵", async () => {
  const v1 = await tempMp4(mp4({ width: 3840, height: 2160, version: 1 }));
  assert.deepEqual(await readMp4Size(v1), { width: 3840, height: 2160 });

  // 音频轨在前（宽高 0）也能跳过
  const multi = await tempMp4(mp4([{ width: 0, height: 0 }, { width: 1440, height: 1080 }]));
  assert.deepEqual(await readMp4Size(multi), { width: 1440, height: 1080 });

  // 手机竖屏：编码 1920×1080 + 旋转矩阵 → 显示 1080×1920
  const rotated = await tempMp4(mp4({ width: 1920, height: 1080, rotated: true }));
  assert.deepEqual(await readMp4Size(rotated), { width: 1080, height: 1920 });
});

test("readMp4Size：非 MP4 / 文件不存在返回 null，不抛错", async () => {
  assert.equal(await readMp4Size("/definitely/not/here.mp4"), null);
  const junk = await tempMp4(Buffer.from("not a video at all"));
  assert.equal(await readMp4Size(junk), null);
});

test("readDeclaredHtmlSize：读 window.__ff.meta 声明的宽高", () => {
  const html = `<!doctype html><html><head><script>
    window.__ff = { meta: { width: 1080, height: 1920, durationMs: 60000, fps: 30, audio: { music: { path: "a.mp3", gainDb: -12 } } } };
    window.__ff.seek = (t) => {};
  </script></head><body></body></html>`;
  assert.deepEqual(readDeclaredHtmlSize(html), { width: 1080, height: 1920 });
  assert.equal(readDeclaredHtmlSize("<html><body>no meta</body></html>"), null);
  // 只有时长、没有宽高：不能拿默认 16:9 冒充声明
  assert.equal(readDeclaredHtmlSize("<script>window.__ff = { meta: { durationMs: 12000 } };</script>"), null);
});

test("canvasLabelOf：按实际宽高给画幅标签，匹配预设优先", () => {
  assert.equal(canvasLabelOf(1080, 1920, "16:9"), "9:16");
  assert.equal(canvasLabelOf(1920, 1080, "9:16"), "16:9");
  assert.equal(canvasLabelOf(1080, 1350, "16:9"), "4:5");
  assert.equal(canvasLabelOf(2520, 1080, "16:9"), "7:3");
  assert.equal(canvasLabelOf(0, 0, "16:9"), "16:9");
});
