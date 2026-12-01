#!/usr/bin/env node
// ============================================================
// music.mjs — 生成一段可用的背景音乐(纯代码合成, 不需要素材/版权)
//
// 用法:
//   node music.mjs --out assets/bgm.m4a --seconds 30
//   node music.mjs --out assets/bgm.m4a --seconds 30 --style piano --mood calm
//   node music.mjs --out assets/bgm.m4a --seconds 30 --style pad
//
// 参数:
//   --out <file>     输出音频(默认 assets/bgm.m4a; 写 .wav 则直接出 wav)
//   --seconds <n>    时长秒数(默认 30)
//   --style <s>      piano(钢琴) | pad(氛围垫) | pluck(拨弦)  默认 piano
//   --mood <m>       calm(平静) | warm(温暖) | tense(紧张)    默认 calm
//   --bpm <n>        速度(默认 66)
//   --seed <n>       随机种子(默认 7, 同种子结果一致)
//
// 产物是单声道 44.1kHz 音频, 可直接给页面 config.audio.music 用。
// 输出 .m4a/.mp3 时用 ffmpeg 转码(体积约为 wav 的 1/7); 没有 ffmpeg 就退回 wav。
// ============================================================

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = resolve(process.cwd(), opt('out', 'assets/bgm.m4a'));
const SECONDS = Math.max(2, Number(opt('seconds', '30')) || 30);
const STYLE = opt('style', 'piano');
const MOOD = opt('mood', 'calm');
const BPM = Math.max(30, Number(opt('bpm', '66')) || 66);
const SEED = Number(opt('seed', '7')) || 7;

const RATE = 44100;
const TOTAL = Math.floor(RATE * SECONDS);

// 小随机数发生器: 同种子 -> 同旋律, 便于复现
let seed = SEED >>> 0;
function rnd() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}

/** 音名 -> 频率(A4=440)。 */
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function freq(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) return 440;
  const semitone = NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const octave = Number(m[3]);
  return 440 * Math.pow(2, (semitone - 9) / 12 + (octave - 4));
}

// 和弦进行: 平静/温暖/紧张三种气质, 都用自然小调或大调, 不刺耳
const PROGRESSIONS = {
  calm: [['C3', 'E3', 'G3'], ['A2', 'C3', 'E3'], ['F2', 'A2', 'C3'], ['G2', 'B2', 'D3']],
  warm: [['F2', 'A2', 'C3'], ['C3', 'E3', 'G3'], ['D3', 'F3', 'A3'], ['G2', 'B2', 'D3']],
  tense: [['A2', 'C3', 'E3'], ['F2', 'A2', 'C3'], ['D3', 'F3', 'A3'], ['E3', 'G3', 'B3']],
};
const chords = PROGRESSIONS[MOOD] || PROGRESSIONS.calm;

const buffer = new Float32Array(TOTAL);

/** 加一个音: 基频 + 泛音, 指数衰减包络。 */
function addTone(startSec, durSec, hz, gain, harmonics, decay) {
  const start = Math.floor(startSec * RATE);
  const len = Math.floor(durSec * RATE);
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    if (idx >= TOTAL) break;
    const t = i / RATE;
    // 快速起音 + 指数衰减, 避免爆音
    const attack = Math.min(1, t / 0.012);
    const env = attack * Math.exp(-t / decay);
    let sample = 0;
    for (let h = 0; h < harmonics.length; h++) {
      sample += harmonics[h] * Math.sin(2 * Math.PI * hz * (h + 1) * t);
    }
    buffer[idx] += sample * env * gain;
  }
}

const TIMBRES = {
  // 钢琴: 泛音随次数快速衰减, 击弦后衰减较快
  piano: { harmonics: [1, 0.5, 0.26, 0.13, 0.07], decay: 0.55, gain: 0.20 },
  // 氛围垫: 泛音少而柔, 衰减极慢
  pad: { harmonics: [1, 0.32, 0.12], decay: 2.4, gain: 0.14 },
  // 拨弦: 泛音丰富, 衰减快
  pluck: { harmonics: [1, 0.6, 0.34, 0.2], decay: 0.28, gain: 0.16 },
};
const timbre = TIMBRES[STYLE] || TIMBRES.piano;

const beat = 60 / BPM;
const barBeats = 4;

// 铺底: 每个和弦持续一小节, 音符错开进入
for (let bar = 0, t = 0; t < SECONDS; bar++, t += beat * barBeats) {
  const chord = chords[bar % chords.length];
  chord.forEach((name, i) => {
    const hz = freq(name);
    const offset = STYLE === 'pad' ? i * beat * 0.5 : i * 0.045;
    addTone(t + offset, beat * barBeats * 1.2, hz, timbre.gain, timbre.harmonics, timbre.decay);
  });
}

// 旋律: 在和弦音上走, 偶尔跳进, 让背景不呆板
const SCALE_STEPS = [0, 2, 3, 5, 7, 8, 10]; // 自然小调音阶
for (let bar = 0, t = 0; t < SECONDS; bar++, t += beat * barBeats) {
  const chord = chords[bar % chords.length];
  const rootName = chord[0];
  const rootHz = freq(rootName);
  const notesInBar = 2 + Math.floor(rnd() * 3); // 每小节 2-4 个音
  for (let k = 0; k < notesInBar; k++) {
    const step = SCALE_STEPS[Math.floor(rnd() * SCALE_STEPS.length)];
    const hz = rootHz * Math.pow(2, (step + 12) / 12);
    const at = t + (k * beat * barBeats) / notesInBar + rnd() * 0.05;
    addTone(at, beat * 2.2, hz, timbre.gain * 0.55, timbre.harmonics, timbre.decay * 0.9);
  }
}

// 首尾只做极短的防爆音淡化: 开头若淡入太久, 播放前几秒几乎没声,
// 会让用户以为"没有背景音乐"。0.15s 足够避免爆音。
const fadeIn = Math.floor(RATE * 0.15);
const fadeOut = Math.floor(RATE * 0.5);
for (let i = 0; i < fadeIn && i < TOTAL; i++) buffer[i] *= i / fadeIn;
for (let i = 0; i < fadeOut && i < TOTAL; i++) buffer[TOTAL - 1 - i] *= i / fadeOut;

// 峰值归一化到约 -1.5dB(0.84), 让背景音乐在手机外放也听得见;
// 再按 RMS 做一次轻提升, 避免整曲过轻。
// 软压缩: 把超出阈值的峰值压下去, 给 RMS 提升留空间(尤其拨弦这种稀疏音色)
const THRESH = 0.35, RATIO = 3.5;
for (let i = 0; i < TOTAL; i++) {
  const x = buffer[i];
  const a = Math.abs(x);
  if (a > THRESH) {
    const over = a - THRESH;
    const y = THRESH + over / RATIO;
    buffer[i] = Math.sign(x) * y;
  }
}

let peak = 0, sumSq = 0;
for (let i = 0; i < TOTAL; i++) { const a = Math.abs(buffer[i]); if (a > peak) peak = a; sumSq += buffer[i] * buffer[i]; }
const rms = Math.sqrt(sumSq / TOTAL);
// 先把 RMS 提到约 -18dBFS(背景音的可听底线), 再统一限峰值, 避免不同音色音量差太多。
let scale = 1;
if (rms > 0) {
  // 稀疏音色(拨弦)RMS 天生低, 目标压得更狠一点, 否则听起来明显偏轻。
  const targetDb = STYLE === 'pluck' ? -14 : -18;
  const target = Math.pow(10, targetDb / 20);
  if (rms < target) scale = Math.min(10, target / rms);
}
// 峰值限到 0.9 以内, 防削顶
let peak2 = 0;
for (let i = 0; i < TOTAL; i++) { const a = Math.abs(buffer[i] * scale); if (a > peak2) peak2 = a; }
if (peak2 > 0.9) scale *= 0.9 / peak2;

// 写 16-bit PCM 单声道 WAV
const dataBytes = TOTAL * 2;
const out = Buffer.alloc(44 + dataBytes);
out.write('RIFF', 0);
out.writeUInt32LE(36 + dataBytes, 4);
out.write('WAVE', 8);
out.write('fmt ', 12);
out.writeUInt32LE(16, 16);
out.writeUInt16LE(1, 20);       // PCM
out.writeUInt16LE(1, 22);       // mono
out.writeUInt32LE(RATE, 24);
out.writeUInt32LE(RATE * 2, 28);
out.writeUInt16LE(2, 32);
out.writeUInt16LE(16, 34);
out.write('data', 36);
out.writeUInt32LE(dataBytes, 40);
for (let i = 0; i < TOTAL; i++) {
  const v = Math.max(-1, Math.min(1, buffer[i] * scale));
  out.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
}

mkdirSync(dirname(OUT), { recursive: true });
const wantsCompressed = /\.(m4a|mp3|aac)$/i.test(OUT);
if (!wantsCompressed) {
  writeFileSync(OUT, out);
  console.log(`✓ ${OUT}  (${SECONDS}s, ${STYLE}/${MOOD}, ${BPM}bpm, ${(out.length / 1024 / 1024).toFixed(1)}MB)`);
} else {
  // 先用临时 wav, 再让 ffmpeg 压成 m4a/mp3; ffmpeg 缺失时退回 wav。
  const tmp = OUT.replace(/\.(m4a|mp3|aac)$/i, '') + '.tmp.wav';
  writeFileSync(tmp, out);
  const { spawnSync } = await import('node:child_process');
  const codec = /\.mp3$/i.test(OUT) ? ['-c:a', 'libmp3lame', '-b:a', '128k'] : ['-c:a', 'aac', '-b:a', '96k'];
  const res = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', tmp, ...codec, OUT], { encoding: 'utf8' });
  if (res.status === 0) {
    try { (await import('node:fs')).unlinkSync(tmp); } catch { /* keep it */ }
    const size = (await import('node:fs')).statSync(OUT).size;
    console.log(`✓ ${OUT}  (${SECONDS}s, ${STYLE}/${MOOD}, ${BPM}bpm, ${(size / 1024).toFixed(0)}KB)`);
  } else {
    const fallback = OUT.replace(/\.(m4a|mp3|aac)$/i, '.wav');
    writeFileSync(fallback, out);
    try { (await import('node:fs')).unlinkSync(tmp); } catch { /* keep it */ }
    console.warn(`! ffmpeg 不可用, 已输出 wav: ${fallback}`);
  }
}
