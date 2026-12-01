#!/usr/bin/env node
// ============================================================
// tts.mjs — 用 MiniMax 同步语音合成(POST /v1/t2a_v2)把旁白文本生成一段朗读音频
//
// 用法:
//   node tts.mjs --text "你好，这是一段旁白。" --out assets/narration.mp3
//   node tts.mjs --file narration.txt --out assets/narration.mp3 --voice "Chinese (Mandarin)_Lyrical_Voice"
//
// 参数:
//   --text <s>      直接给一段文本(与 --file 二选一)
//   --file <path>   读一个文本文件作为旁白(整段合成)
//   --out <file>    输出 mp3(默认 assets/narration.mp3)
//   --voice <id>    MiniMax 音色 voice_id(默认 "Chinese (Mandarin)_Lyrical_Voice")
//   --speed <n>     语速 0.5–2(默认 1)
//   --vol <n>       音量 (0,10](默认 1)
//   --pitch <n>     音调 -12–12(默认 0)
//   --url <u>       覆盖接口地址(默认读设置里的 TTS 地址, 再不行用国内站)
//
// 配置来源(按优先): --url/--key 参数 > 环境变量 TTS_URL/TTS_KEY >
//   ~/.pi/agent/app-keys.json 里的 ttsUrl/ttsKey(设置 › 密钥 › TTS)。
// MiniMax 新版同步接口只需 Authorization: Bearer <API_KEY>, 不需要 GroupId。
// 产物是单声道 mp3, 给页面 config.audio.narration 用; 出片时 render.mjs 与背景音乐 ducking 混合。
// ============================================================

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = resolve(process.cwd(), opt('out', 'assets/narration.mp3'));
const VOICE = opt('voice', 'Chinese (Mandarin)_Lyrical_Voice');
const SPEED = Number(opt('speed', '1')) || 1;
const VOL = Number(opt('vol', '1')) || 1;
const PITCH = Number(opt('pitch', '0')) || 0;

// Text: --text or --file.
const fileOpt = opt('file', '');
let text = opt('text', '');
if (!text && fileOpt) {
  const p = resolve(process.cwd(), fileOpt);
  if (!existsSync(p)) { console.error(`✗ 读不到旁白文件: ${p}`); process.exit(1); }
  text = readFileSync(p, 'utf8');
}
text = (text || '').trim();
if (!text) { console.error('✗ 没有旁白文本: 用 --text 或 --file 提供。'); process.exit(1); }

// Config: CLI > env > the app-keys file written by Settings › Keys.
function readAppKeys() {
  try {
    const p = resolve(homedir(), '.pi', 'agent', 'app-keys.json');
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch { return {}; }
}

const keys = readAppKeys();
const URL_ = opt('url', process.env.TTS_URL || keys.ttsUrl || 'https://api.minimax.cn/v1/t2a_v2');
const KEY = opt('key', process.env.TTS_KEY || keys.ttsKey || '');
if (!KEY) {
  console.error('✗ 没有 TTS API key。请在「设置 › 密钥 › TTS」里填写, 或设环境变量 TTS_KEY。');
  process.exit(1);
}

const body = {
  model: 'speech-2.8-hd',
  text,
  stream: false,
  language_boost: 'auto',
  output_format: 'hex',
  voice_setting: { voice_id: VOICE, speed: SPEED, vol: VOL, pitch: PITCH },
  audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
};

const res = await fetch(URL_, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
  body: JSON.stringify(body),
});

let payload;
try { payload = await res.json(); } catch { payload = null; }

const statusCode = payload?.base_resp?.status_code;
if (!res.ok || (typeof statusCode === 'number' && statusCode !== 0)) {
  const msg = payload?.base_resp?.status_msg || (payload ? JSON.stringify(payload).slice(0, 300) : `HTTP ${res.status}`);
  console.error(`✗ MiniMax TTS 失败 (HTTP ${res.status}, code ${statusCode}): ${msg}`);
  process.exit(1);
}

const hex = payload?.data?.audio;
if (typeof hex !== 'string' || !hex) {
  console.error('✗ 返回里没有音频数据(data.audio)。');
  process.exit(1);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.from(hex, 'hex'));
const secs = payload?.extra_info?.audio_length ? (payload.extra_info.audio_length / 1000).toFixed(1) : '?';
console.log(`narration -> ${OUT} (voice ${VOICE}, ~${secs}s, ${(Buffer.byteLength(hex, 'hex') / 1024).toFixed(0)}KB)`);
