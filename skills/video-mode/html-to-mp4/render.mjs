#!/usr/bin/env node
// ============================================================
// render.mjs — Hyperframes 出片: capture → clips → chained xfade
//
// 用法:
//   node render.mjs <video.html> [outdir] [fade]
//   node render.mjs build/moon-phases.html /tmp/vid-moon 0.45
//
// 流程:
//   1. 读取 HTML 里所有 data-duration 得到每场景时长
//   2. headless Chrome + CDP 逐场景?f=N&clean=1 定格, 截 JPEG 序列
//   3. 每场景编码为 30fps clip (不内置 fade, 避免边界黑场)
//   4. ffprobe 实测各 clip 时长, chained xfade 交叉淡化合成
//   5. 若页面 config 指定了背景音乐(assets/bgm.*)，自动混入音轨并做响度归一
//   6. 输出 <html 同目录>/<html 名>.mp4（中间帧放临时目录，不留在项目里）
// ============================================================

import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, basename, dirname, join } from 'node:path';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const FFMPEG = process.env.FFMPEG || '/opt/homebrew/bin/ffmpeg';
const FFPROBE = process.env.FFPROBE || '/opt/homebrew/bin/ffprobe';
const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Ask the OS for an unused localhost port. binding :0 then closing releases it;
// on macOS the ephemeral port is not instantly reused, so Chrome can claim it.
async function getFreePort() {
  const net = await import('node:net');
  return await new Promise((res, rej) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

const [htmlInput, outDirArg, fadeArg] = process.argv.slice(2);
if (!htmlInput) {
  console.error('用法: node render.mjs <video.html> [outdir] [fade]');
  process.exit(1);
}
const htmlFile = resolve(process.cwd(), htmlInput);
const BASE = 'file://' + htmlFile;
const ID = basename(htmlFile).replace(/\.html$/, '');
// The finished MP4 sits next to the HTML file (index.html -> index.mp4), so the
// project folder stays tidy. Scratch frames/clips go to a temp dir and are
// removed at the end; pass an explicit outdir only to override the location.
const FINAL = outDirArg
  ? resolve(process.cwd(), outDirArg)
  : dirname(htmlFile);
const OUT = mkdtempSync(join(tmpdir(), 'hf-render-'));
const FADE = fadeArg ? parseFloat(fadeArg) : 0.45;
const htmlText = readFileSync(htmlFile, 'utf8');
const DUR = [...htmlText.matchAll(/data-duration="(\d+)"/g)].map((m) => Number(m[1]));
const FRAMES = DUR.length;
// 页面里 var AUDIO = {"music":"assets/bgm.m4a", "narration":"assets/narration.mp3", ...}
// 有背景音乐 / 朗读旁白就在出片时混入。
let MUSIC = null;
let NARRATION = null;
try {
  const m = /var AUDIO\s*=\s*(\{[^}]*\})/.exec(htmlText);
  if (m) {
    const audio = JSON.parse(m[1]);
    if (audio && !audio.muted) {
      if (typeof audio.music === 'string' && audio.music) {
        const candidate = resolve(dirname(htmlFile), audio.music);
        if (existsSync(candidate)) MUSIC = { path: candidate, volume: typeof audio.musicVolume === 'number' ? audio.musicVolume : 0.2 };
      }
      // 朗读旁白: 整段铺底, 音量默认 1.0(对白要清楚)。
      if (typeof audio.narration === 'string' && audio.narration) {
        const candidate = resolve(dirname(htmlFile), audio.narration);
        if (existsSync(candidate)) NARRATION = { path: candidate, volume: typeof audio.narrationVolume === 'number' ? audio.narrationVolume : 1.0 };
      }
    }
  }
} catch { /* 没有可用音频就出无声片 */ }
if (!FRAMES) { console.error('✗ 找不到 data-duration, 不是 Hyperframes 产物'); process.exit(1); }

// Each render grabs its own free TCP port and its own throwaway Chrome profile.
// A fixed port (the old 9394) collides when two exports overlap or a previous
// Chrome has not exited; a reused --user-data-dir then hands back a stale
// SingletonLock so the new Chrome refuses to start. Either way waitForTarget()
// never sees a live CDP endpoint and the render dies with "no CDP target"
// (surfacing to the UI as "render 退出码 1"). Allocating per run removes both.
const PROFILE = mkdtempSync(join(tmpdir(), `hf-chrome-${ID}-`));
const PORT = await getFreePort();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const exceptions = [];

let chromeStderr = '';
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--force-device-scale-factor=1',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--window-size=1920,1080',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
// Keep the tail of Chrome's own stderr: if it dies on launch (bad flag, missing
// binary, profile lock) we want the reason instead of a bare "no CDP target".
chrome.stderr.on('data', (b) => { chromeStderr = (chromeStderr + b.toString()).slice(-2000); });

function send(method, params = {}) {
  return new Promise((resolve_, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve: resolve_, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evaluate(expr) {
  const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(res.exceptionDetails).slice(0, 200));
  return res.result.value;
}
async function waitForTarget() {
  for (let i = 0; i < 60; i++) {
    // If Chrome has already exited there is no point waiting the full ~12s.
    if (chrome.exitCode !== null) {
      throw new Error(`Chrome 启动即退出 (code ${chrome.exitCode})` + (chromeStderr ? `: ${chromeStderr.trim()}` : ''));
    }
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools'));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('no CDP target (端口 ' + PORT + ' 未就绪)' + (chromeStderr ? `: ${chromeStderr.trim()}` : ''));
}
async function waitActive(f) {
  for (let i = 0; i < 80; i++) {
    await sleep(120);
    const act = await evaluate('[...document.querySelectorAll(".frame")].findIndex(el=>el.classList.contains("active"))');
    if (act === f - 1) return;
  }
  throw new Error('scene ' + f + ' not active');
}
async function captureScene(f) {
  rmSync(`${OUT}/s${f}`, { recursive: true, force: true });
  mkdirSync(`${OUT}/s${f}`, { recursive: true });
  await send('Page.navigate', { url: BASE + '?f=' + f + '&clean=1' });
  await waitActive(f);
  const t0 = Date.now();
  const until = t0 + DUR[f - 1];
  let n = 0;
  while (Date.now() < until) {
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 84 });
    n++;
    writeFileSync(`${OUT}/s${f}/f${String(n).padStart(5, '0')}.jpg`, Buffer.from(shot.data, 'base64'));
    await sleep(24);
  }
  const elapsed = Date.now() - t0;
  const fps = Math.max(8, Math.round(n / (elapsed / 1000)));
  console.log(`scene ${f}: ${n} frames / ${(elapsed / 1000).toFixed(1)}s -> fps ${fps}`);
  return fps;
}
function ff(cmd) {
  execSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'] });
}
function probeDur(file) {
  return Number(execSync(
    `${FFPROBE} -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${file}"`,
    { encoding: 'utf8' }
  ).trim());
}

async function main() {
  const wsUrl = await waitForTarget();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push((msg.params.exceptionDetails.exception?.description || '').split('\n')[0]);
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

  mkdirSync(OUT, { recursive: true });

  // 1) capture
  const perScene = [];
  for (let f = 1; f <= FRAMES; f++) perScene.push(await captureScene(f));

  // 2) encode per-scene clips (no fade; timeline 30fps)
  for (let f = 1; f <= FRAMES; f++) {
    ff(`${FFMPEG} -y -framerate ${perScene[f - 1]} -i ${OUT}/s${f}/f%05d.jpg ` +
       `-vf "scale=1920:1080,format=yuv420p" -c:v libx264 -preset veryfast -crf 19 -r 30 ${OUT}/clip${f}.mp4`);
  }

  // 3) chained xfade with measured durations
  let cpm = `${FFMPEG} -y`;
  for (let f = 1; f <= FRAMES; f++) cpm += ` -i ${OUT}/clip${f}.mp4`;
  const pre = [];
  for (let f = 1; f <= FRAMES; f++) pre.push(`[${f - 1}:v]settb=AVTB,setpts=PTS-STARTPTS,fps=30[v${f - 1}]`);
  const durs = [];
  for (let f = 1; f <= FRAMES; f++) durs.push(probeDur(`${OUT}/clip${f}.mp4`));
  const chain = [];
  let prev = 'v0';
  let acc = durs[0]; // Σdur[0..k-1]
  for (let k = 1; k < FRAMES; k++) {
    // O_k = Σdur[0..k-1] − k·FADE (每次交叠把前链缩短 FADE)
    const offset = acc - k * FADE;
    chain.push(`[${prev}][v${k}]xfade=transition=fade:duration=${FADE}:offset=${offset.toFixed(3)}[x${k}]`);
    prev = `x${k}`;
    acc += durs[k];
  }
  const fc = pre.join(';') + ';' + chain.join(';');
  mkdirSync(FINAL, { recursive: true });
  const finalFile = join(FINAL, ID + '.mp4');
  const total = durs.reduce((a, b) => a + b, 0) - FADE * (FRAMES - 1);
  const videoArgs = `-map "[${prev}]" -c:v libx264 -preset medium -crf 19 -pix_fmt yuv420p`;
  if (NARRATION && MUSIC) {
    // 画面 + 旁白 + 背景音乐: 旁白整段铺底; 音乐循环/裁剪到成片时长,
    // 在旁白响时 ducking 压低, 再整体响度归一后合流。
    // Input order after the FRAMES image inputs: music first (FRAMES), narration second (FRAMES+1).
    const mIdx = FRAMES;
    const nIdx = FRAMES + 1;
    const nvol = Math.max(0.05, Math.min(1, NARRATION.volume));
    const mvol = Math.max(0.02, Math.min(1, MUSIC.volume));
    const af =
      // 旁白补静音到成片时长(apad), 否则 amix 会在旁白结束时把整段截短。
      `[${nIdx}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${nvol.toFixed(2)},` +
      `apad=whole_dur=${total.toFixed(3)},` +
      `loudnorm=I=-16:TP=-2:LRA=11,alimiter=limit=0.95,asplit=2[nar][key];` +
      `[${mIdx}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${mvol.toFixed(2)}[bg];` +
      `[bg][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=350[bgduck];` +
      `[nar][bgduck]amix=inputs=2:duration=longest:dropout_transition=0,alimiter=limit=0.95[aout]`;
    ff(`${cpm} -stream_loop -1 -i "${MUSIC.path}" -i "${NARRATION.path}" -filter_complex "${fc};${af}" ` +
       `${videoArgs} -map "[aout]" -c:a aac -b:a 160k -shortest "${finalFile}"`);
    console.log(`narration: ${NARRATION.path} (vol ${nvol.toFixed(2)}) + music: ${MUSIC.path} (ducked, vol ${mvol.toFixed(2)})`);
  } else if (NARRATION) {
    // 只要旁白, 无背景音乐。旁白补静音到成片时长, 免得 -shortest 把视频截短。
    const nvol = Math.max(0.05, Math.min(1, NARRATION.volume));
    const af = `[${FRAMES}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${nvol.toFixed(2)},apad=whole_dur=${total.toFixed(3)},loudnorm=I=-16:TP=-2:LRA=11,alimiter=limit=0.95[aout]`;
    ff(`${cpm} -i "${NARRATION.path}" -filter_complex "${fc};${af}" ` +
       `${videoArgs} -map "[aout]" -c:a aac -b:a 160k -shortest "${finalFile}"`);
    console.log(`narration: ${NARRATION.path} (vol ${nvol.toFixed(2)}, no music)`);
  } else if (MUSIC) {
    // 画面 + 背景音乐(无旁白): 音乐循环/裁剪到成片时长, 响度归一后合流。
    const vol = Math.max(0.05, Math.min(1, MUSIC.volume));
    const af = `[${FRAMES}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(2)},loudnorm=I=-16:TP=-2:LRA=11,alimiter=limit=0.95[aout]`;
    ff(`${cpm} -stream_loop -1 -i "${MUSIC.path}" -filter_complex "${fc};${af}" ` +
       `${videoArgs} -map "[aout]" -c:a aac -b:a 160k -shortest "${finalFile}"`);
    console.log('music: ' + MUSIC.path + ' (vol ' + vol.toFixed(2) + ', loudnorm -16 LUFS)');
  } else {
    ff(`${cpm} -filter_complex "${fc}" ${videoArgs} "${finalFile}"`);
  }
  rmSync(OUT, { recursive: true, force: true });
  console.log('scenes: ' + durs.map((d) => d.toFixed(2) + 's').join(' / '));
  console.log('DONE -> ' + finalFile + '  (~' + total.toFixed(1) + 's)');
  if (exceptions.length) console.log('⚠ 捕获期间 JS 异常: ' + exceptions.join(' | '));
  cleanup();
  process.exit(0);
}

// Kill Chrome and delete this run's throwaway profile so no SingletonLock is
// left behind for the next export to trip over.
function cleanup() {
  try { chrome.kill('SIGKILL'); } catch { /* already gone */ }
  try { rmSync(PROFILE, { recursive: true, force: true }); } catch { /* best effort */ }
  try { rmSync(OUT, { recursive: true, force: true }); } catch { /* best effort */ }
}

main().catch((e) => { console.error('FAIL', e); cleanup(); process.exit(1); });