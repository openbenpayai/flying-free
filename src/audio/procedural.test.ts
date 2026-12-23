import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AMBIENCE_STYLES,
  DEFAULT_SFX_DURATION_MS,
  PROCEDURAL_SAMPLE_RATE,
  SFX_STYLES,
  defaultDurationMsOf,
  generateProceduralAudio,
} from "./procedural.ts";

const peakOf = (wav: Buffer): number => {
  let peak = 0;
  for (let offset = 44; offset + 1 < wav.length; offset += 2) {
    peak = Math.max(peak, Math.abs(wav.readInt16LE(offset)));
  }
  return peak;
};

test("程序化音频：输出合法单声道 16-bit WAV，时长与采样数一致", () => {
  const result = generateProceduralAudio({ kind: "sfx", style: "whoosh", durationMs: 300, seed: 7 });
  assert.equal(result.kind, "sfx");
  assert.equal(result.style, "whoosh");
  assert.equal(result.durationMs, 300);
  assert.equal(result.sampleRate, PROCEDURAL_SAMPLE_RATE);
  assert.equal(result.wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(result.wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(result.wav.readUInt16LE(20), 1, "PCM");
  assert.equal(result.wav.readUInt16LE(22), 1, "单声道");
  assert.equal(result.wav.readUInt32LE(24), PROCEDURAL_SAMPLE_RATE);
  assert.equal(result.wav.readUInt16LE(34), 16, "16-bit");
  const samples = Math.round((300 / 1000) * PROCEDURAL_SAMPLE_RATE);
  assert.equal(result.wav.length, 44 + samples * 2);
  assert.equal(result.wav.readUInt32LE(40), samples * 2);
  assert.ok(peakOf(result.wav) > 500, "不是静音");
});

test("程序化音频：同参数同 seed 完全一致，换 seed / style 会有差异", () => {
  const a = generateProceduralAudio({ kind: "ambience", style: "cinematic-pulse", durationMs: 500, seed: 42 });
  const b = generateProceduralAudio({ kind: "ambience", style: "cinematic-pulse", durationMs: 500, seed: 42 });
  assert.deepEqual(a.wav, b.wav);
  const c = generateProceduralAudio({ kind: "ambience", style: "cinematic-pulse", durationMs: 500, seed: 43 });
  assert.notDeepEqual(a.wav, c.wav);
  const d = generateProceduralAudio({ kind: "ambience", style: "low-drone", durationMs: 500, seed: 42 });
  assert.notDeepEqual(a.wav, d.wav);
});

test("程序化音频：全部风格都能生成非静音片段，默认时长合理", () => {
  for (const style of AMBIENCE_STYLES) {
    assert.equal(defaultDurationMsOf("ambience", style), 20_000);
    const result = generateProceduralAudio({ kind: "ambience", style, durationMs: 200 });
    assert.ok(peakOf(result.wav) > 0, `ambience ${style} 不应为静音`);
  }
  for (const style of SFX_STYLES) {
    assert.equal(defaultDurationMsOf("sfx", style), DEFAULT_SFX_DURATION_MS[style]);
    const result = generateProceduralAudio({ kind: "sfx", style, durationMs: 200 });
    assert.ok(peakOf(result.wav) > 0, `sfx ${style} 不应为静音`);
  }
});

test("程序化音频：参数校验拒绝非法风格、时长越界与非法种子", () => {
  assert.throws(() => generateProceduralAudio({ kind: "ambience", style: "whoosh" }), /ambience style/);
  assert.throws(() => generateProceduralAudio({ kind: "sfx", style: "low-drone" }), /sfx style/);
  assert.throws(() => generateProceduralAudio({ kind: "sfx", style: "click", durationMs: 50 }), /durationMs/);
  assert.throws(() => generateProceduralAudio({ kind: "sfx", style: "click", durationMs: 400_000 }), /durationMs/);
  assert.throws(() => generateProceduralAudio({ kind: "sfx", style: "click", seed: -1 }), /seed/);
  assert.throws(() => generateProceduralAudio({ kind: "sfx", style: "click", intensity: 3 }), /intensity/);
});
