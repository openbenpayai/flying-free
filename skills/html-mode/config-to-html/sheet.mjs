#!/usr/bin/env node
// ============================================================
// sheet.mjs — 一键「缩略拼图」contact sheet (给模型看帧用)
//
// 用法: node sheet.mjs <html路径> [帧数] [输出.png]
//   例: node sheet.mjs index.html 10 .shots/sheet.png
//
// 逐帧 ?f=N&clean=1 截图 → 拼成一张网格 PNG。模型只需 read 这 1 张图
// 就能一次看清所有帧，避免「逐帧 read PNG」那种很慢的多模态回合。
// 依赖: Google Chrome (CHROME_PATH 可覆盖)。不需要 ffmpeg。
// ============================================================

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const htmlArg = process.argv[2] || 'index.html';
const fileUrl = 'file://' + resolve(process.cwd(), htmlArg);
const expectFrames = Number(process.argv[3] || 8);
const outPath = resolve(process.cwd(), process.argv[4] || '.shots/sheet.png');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9355;
let ws, id = 0;
const pending = new Map();

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--force-device-scale-factor=1',
  `--remote-debugging-port=${PORT}`,
  '--user-data-dir=/tmp/hf-sheet-prof',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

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
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools'));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('no CDP target');
}
async function loadFrame(f) {
  await send('Page.navigate', { url: fileUrl + '?f=' + f + '&clean=1' });
  for (let i = 0; i < 60; i++) {
    await sleep(120);
    const ready = await evaluate('document.readyState');
    if (ready === 'complete') {
      const act = await evaluate('[...document.querySelectorAll(".frame")].findIndex(el=>el.classList.contains("active"))');
      if (act === f - 1) break;
    }
  }
  await sleep(1500); /* 等帧内 stagger 进场动画落定 */
}

async function main() {
  const wsUrl = await waitForTarget();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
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

  // 1) 逐帧截图为 data URI
  const shots = [];
  for (let f = 1; f <= expectFrames; f++) {
    await loadFrame(f);
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 72 });
    shots.push(shot.data);
    process.stdout.write(`\r  captured ${f}/${expectFrames}`);
  }
  process.stdout.write('\n');

  // 2) 拼图尺寸: 最多 4 列
  const cols = Math.min(4, expectFrames);
  const rows = Math.ceil(expectFrames / cols);
  const GAP = 14, PAD = 20, LABEL = 26;
  const thumbW = Math.floor((1920 - PAD * 2 - GAP * (cols - 1)) / cols);
  const thumbH = Math.round(thumbW * 9 / 16);
  const mw = PAD * 2 + cols * thumbW + (cols - 1) * GAP;
  const mh = PAD * 2 + rows * (thumbH + LABEL) + (rows - 1) * GAP;

  const cells = shots.map((b64, i) =>
    `<figure><figcaption>帧 ${i + 1}</figcaption><img src="data:image/jpeg;base64,${b64}" width="${thumbW}" height="${thumbH}"></figure>`
  ).join('');
  const montage = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;background:#111;font-family:-apple-system,'PingFang SC',sans-serif;}
    #m{box-sizing:border-box;width:${mw}px;padding:${PAD}px;display:grid;
       grid-template-columns:repeat(${cols},${thumbW}px);gap:${GAP}px;}
    figure{margin:0;} figcaption{color:#bbb;font-size:15px;height:${LABEL}px;line-height:${LABEL}px;}
    img{display:block;border:1px solid #333;border-radius:4px;}
  </style></head><body><div id="m">${cells}</div></body></html>`;

  const tmpHtml = '/tmp/hf-sheet-montage.html';
  writeFileSync(tmpHtml, montage);

  // 3) 截图合成页 → 一张 sheet PNG
  await send('Emulation.setDeviceMetricsOverride', { width: mw, height: mh, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'file://' + tmpHtml });
  for (let i = 0; i < 40; i++) { await sleep(120); if (await evaluate('document.readyState') === 'complete') break; }
  await sleep(400);
  const png = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(png.data, 'base64'));
  console.log(`✓ contact sheet -> ${outPath}  (${expectFrames} 帧, ${mw}×${mh})`);
  chrome.kill();
  process.exit(0);
}

main().catch((e) => { console.error('FAIL', e); chrome.kill(); process.exit(1); });
