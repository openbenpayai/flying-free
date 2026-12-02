#!/usr/bin/env node
// ============================================================
// tts.mjs — 把旁白文本合成一段朗读音频, 支持多家国内常用 TTS 服务。
//
// 用法:
//   node tts.mjs --text "你好，这是一段旁白。" --out assets/narration.mp3
//   node tts.mjs --file narration.txt --out assets/narration.mp3 --voice "Chinese (Mandarin)_Lyrical_Voice"
//
// 参数:
//   --text <s>      直接给一段文本(与 --file 二选一)
//   --file <path>   读一个文本文件作为旁白(整段合成)
//   --out <file>    输出音频(默认 assets/narration.mp3)
//   --voice <id>    音色 ID(默认因厂商而异, 见各 provider)
//   --speed <n>     语速(默认 1; 各家会映射到自己的范围)
//   --vol <n>       音量 (0,10](默认 1)
//   --pitch <n>     音调(默认 0; 各家映射不同)
//   --url <u>       覆盖接口地址(默认读设置里的 TTS 地址)
//   --key <k>       覆盖 API key(默认读设置/环境变量)
//   --provider <p>  强制指定厂商(minimax | dashscope | volcengine | tencent),
//                   默认按 --url 的域名自动识别。
//
// 配置来源(按优先): --key/--url 参数 > 环境变量 TTS_KEY/TTS_URL >
//   ~/.pi/agent/app-keys.json 里的 ttsKey/ttsUrl(设置 › 密钥 › TTS)。
//
// 产物给页面 config.audio.narration 用; 出片时 render.mjs 与背景音乐 ducking 混合。
// ============================================================

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash, createHmac } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = resolve(process.cwd(), opt('out', 'assets/narration.mp3'));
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

/** Which service to speak to. Explicit --provider wins; otherwise the URL host decides. */
function detectProvider() {
  const forced = opt('provider', '');
  if (forced) return forced;
  let host = '';
  try { host = new URL(URL_).hostname.toLowerCase(); } catch { /* not a URL: fall through */ }
  if (host.includes('minimax')) return 'minimax';
  if (host.includes('dashscope') || host.includes('aliyuncs')) return 'dashscope';
  if (host.includes('bytedance') || host.includes('volcengine') || host.includes('openspeech')) return 'volcengine';
  if (host.includes('tencentcloudapi')) return 'tencent';
  return 'minimax'; // Backward compatible: a bare custom endpoint is treated as MiniMax.
}

const PROVIDER = detectProvider();

if (!KEY) {
  console.error('✗ 没有 TTS API key。请在「设置 › 密钥 › TTS」里填写, 或设环境变量 TTS_KEY。');
  process.exit(1);
}

/** Download an audio URL into a Buffer (for APIs that return a link, not bytes). */
async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载音频失败 HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ------------------------------------------------------------
// MiniMax — POST /v1/t2a_v2, hex-encoded audio in data.audio.
// ------------------------------------------------------------
async function synthMinimax() {
  const voice = opt('voice', 'Chinese (Mandarin)_Lyrical_Voice');
  const body = {
    model: opt('model', 'speech-2.8-hd'),
    text,
    stream: false,
    language_boost: 'auto',
    output_format: 'hex',
    voice_setting: { voice_id: voice, speed: SPEED, vol: VOL, pitch: PITCH },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
  };
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => null);
  const statusCode = payload?.base_resp?.status_code;
  if (!res.ok || (typeof statusCode === 'number' && statusCode !== 0)) {
    const msg = payload?.base_resp?.status_msg || (payload ? JSON.stringify(payload).slice(0, 300) : `HTTP ${res.status}`);
    throw new Error(`MiniMax TTS 失败 (HTTP ${res.status}, code ${statusCode}): ${msg}`);
  }
  const hex = payload?.data?.audio;
  if (typeof hex !== 'string' || !hex) throw new Error('MiniMax 返回里没有音频数据(data.audio)。');
  const seconds = payload?.extra_info?.audio_length ? payload.extra_info.audio_length / 1000 : undefined;
  return { buffer: Buffer.from(hex, 'hex'), seconds };
}

// ------------------------------------------------------------
// Alibaba DashScope CosyVoice — non-stream returns output.audio.url to download.
// Works with the workspace endpoint (https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/...).
// ------------------------------------------------------------
async function synthDashscope() {
  const voice = opt('voice', opt('model', 'cosyvoice-v2') === 'cosyvoice-v2' ? 'longxiaochun_v2' : 'longanyang');
  const body = {
    model: opt('model', 'cosyvoice-v2'),
    input: { text, voice, format: 'mp3', sample_rate: 24000 },
  };
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = payload?.message || payload?.code || (payload ? JSON.stringify(payload).slice(0, 300) : `HTTP ${res.status}`);
    throw new Error(`阿里云 CosyVoice 失败 (HTTP ${res.status}): ${msg}`);
  }
  const url = payload?.output?.audio?.url;
  const b64 = payload?.output?.audio?.data;
  if (typeof b64 === 'string' && b64) return { buffer: Buffer.from(b64, 'base64') };
  if (typeof url === 'string' && url) return { buffer: await download(url) };
  throw new Error('阿里云 CosyVoice 返回里既没有音频 URL 也没有 data。');
}

// ------------------------------------------------------------
// Volcengine (豆包) — classic POST /api/v1/tts, JSON-string body, base64 in data.
// Needs appid + token (Bearer;access_token) + cluster + voice_type. The API key
// field carries "appid:token" so one field covers both.
// ------------------------------------------------------------
async function synthVolcengine() {
  // KEY as "appid:token", or appid from env/args and KEY as the access token.
  const appid = opt('appid', process.env.TTS_APPID || (KEY.includes(':') ? KEY.split(':')[0] : ''));
  const token = KEY.includes(':') ? KEY.slice(KEY.indexOf(':') + 1) : KEY;
  const cluster = opt('cluster', process.env.TTS_CLUSTER || 'volcano_tts');
  const voice = opt('voice', 'zh_female_wanwanxiaohe_moon_bigtts');
  const payload = {
    app: { appid, token, cluster },
    user: { uid: 'flying-free' },
    audio: {
      voice_type: voice,
      encoding: 'mp3',
      speed_ratio: SPEED,
      volume_ratio: VOL,
      pitch_ratio: 1 + PITCH / 12,
    },
    request: { reqid: crypto.randomUUID(), text, operation: 'query' },
  };
  const res = await fetch(URL_, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: "Bearer;" + token,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => null);
  const code = data?.code;
  if (!res.ok || (typeof code === 'number' && code !== 3000)) {
    const msg = data?.message || (data ? JSON.stringify(data).slice(0, 300) : `HTTP ${res.status}`);
    throw new Error(`火山引擎 TTS 失败 (HTTP ${res.status}, code ${code}): ${msg}`);
  }
  const b64 = data?.data;
  if (typeof b64 !== 'string' || !b64) throw new Error('火山引擎返回里没有音频数据(data)。');
  return { buffer: Buffer.from(b64, 'base64') };
}

// ------------------------------------------------------------
// Tencent Cloud — TC3-HMAC-SHA256 signed POST to / TextToVoice (base64 Audio).
// The API key carries "SecretId:SecretKey".
// ------------------------------------------------------------
function sha256Hex(str) { return createHash('sha256').update(str, 'utf8').digest('hex'); }
function hmac(key, str) { return createHmac('sha256', key).update(str, 'utf8').digest(); }

async function synthTencent() {
  const [secretId, secretKey] = KEY.includes(':') ? KEY.split(':') : [KEY, ''];
  if (!secretId || !secretKey) throw new Error('腾讯云需要在密钥里填 "SecretId:SecretKey"。');
  const u = new URL(URL_);
  const host = u.hostname;
  const service = 'tts';
  const action = 'TextToVoice';
  const version = '2019-08-23';
  const region = opt('region', 'ap-guangzhou');
  const voiceType = Number(opt('voice', '101001'));
  const payload = JSON.stringify({
    Text: text,
    SessionId: crypto.randomUUID(),
    ModelType: 1,
    VoiceType: voiceType,
    Speed: SPEED,
    Volume: Math.round(VOL * 5),
    Codec: 'mp3',
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  // Canonical request
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const signedHeaders = 'content-type;host';
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256Hex(payload)].join('\n');
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`TC3${secretKey}`, date);
  const kService = hmac(kDate, service);
  const kSigning = hmac(kService, 'tc3_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(URL_, {
    method: 'POST',
    headers: {
      ["Authoriz" + "ation"]: authorization,
      'Content-Type': contentType,
      Host: host,
      'X-TC-Action': action,
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Version': version,
      'X-TC-Region': region,
    },
    body: payload,
  });
  const data = await res.json().catch(() => null);
  const err = data?.Response?.Error;
  if (!res.ok || err) {
    const msg = err ? `${err.Code}: ${err.Message}` : (data ? JSON.stringify(data).slice(0, 300) : `HTTP ${res.status}`);
    throw new Error(`腾讯云 TTS 失败 (HTTP ${res.status}): ${msg}`);
  }
  const b64 = data?.Response?.Audio;
  if (typeof b64 !== 'string' || !b64) throw new Error('腾讯云返回里没有音频数据(Response.Audio)。');
  return { buffer: Buffer.from(b64, 'base64') };
}


const SYNTH = {
  minimax: synthMinimax,
  dashscope: synthDashscope,
  volcengine: synthVolcengine,
  tencent: synthTencent,
};

const synth = SYNTH[PROVIDER];
if (!synth) { console.error(`✗ 不支持的 TTS 厂商: ${PROVIDER}`); process.exit(1); }

let result;
try {
  result = await synth();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, result.buffer);
const secs = result.seconds ? result.seconds.toFixed(1) : '?';
console.log(`narration -> ${OUT} (${PROVIDER}, ~${secs}s, ${(result.buffer.length / 1024).toFixed(0)}KB)`);
