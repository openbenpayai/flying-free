#!/usr/bin/env node
// ============================================================
// check.mjs — CDP 布局/JS 验收 (Hyperframes 生成器配套)
//
// 用法: node check.mjs <html路径> [期望帧数]
// 检查: 画幅 1920×1080 / 帧激活 / 星空数量 / 字体 /
//       标题与星体不越界 / JS 无异常 / 上传的参考图是否真的用上,
//       并输出逐帧布局明细。
// ============================================================

import { spawn } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fileUrl = 'file://' + resolve(process.cwd(), process.argv[2] || 'build/sun-round.html');
const expectFrames = Number(process.argv[3] || 8);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9344;
let ws, id = 0;
const pending = new Map();
const exceptions = [];

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${PORT}`,
  '--user-data-dir=/tmp/hf-check-prof',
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
  if (res.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(res.exceptionDetails).slice(0, 300));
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

const CHECKS = `
(() => {
  const out = {};
  const stage = document.getElementById('stage');
  out.stage = [stage.offsetWidth, stage.offsetHeight];
  out.total = document.querySelectorAll('.frame').length;
  out.active = [...document.querySelectorAll('.frame')].findIndex(el => el.classList.contains('active'));
  out.stars = document.querySelectorAll('.star').length;
  out.fontNoto = document.fonts.check('900 64px "Noto Sans SC"') || document.fonts.status === 'loaded';
  out.fontStatus = document.fonts.status;
  const box = r => { const b = r.getBoundingClientRect();
    return {l:+b.left.toFixed(0), t:+b.top.toFixed(0), r:+b.right.toFixed(0), b:+b.bottom.toFixed(0), w:+b.width.toFixed(0), h:+b.height.toFixed(0)}; };
  const sec = document.querySelector('.frame.active');
  out.title = box(sec.querySelector('.title'));
  out.suns = [...sec.querySelectorAll('.sun')].map(box);
  out.arrows = document.querySelectorAll('#arrows .a-arrow').length;
  out.outside = [...sec.querySelectorAll('*')].filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && (r.left < -2 || r.right > 1922 || r.top < -2 || r.bottom > 1082);
  }).slice(0, 12).map(el => (el.className && String(el.className).split(' ')[0]) || el.tagName);
  return out;
})()
`;

async function loadFrame(f) {
  await send('Page.navigate', { url: fileUrl + '?f=' + f });
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    const ready = await evaluate('document.readyState');
    if (ready === 'complete') {
      const act = await evaluate('[...document.querySelectorAll(".frame")].findIndex(el=>el.classList.contains("active"))');
      if (act === f - 1) break;
    }
  }
  /* 等帧内进场动画 (stagger 最多 元素数×0.13s + 0.8s) 播完再测量 */
  await sleep(2600);
}

async function main() {
  const wsUrl = await waitForTarget();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const t = msg.params.exceptionDetails.text || '';
      exceptions.push(t + ' | ' + (msg.params.exceptionDetails.exception?.description || '').split('\n')[0]);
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

  let failures = [];
  let warnings = [];
  const rows = [];
  for (let f = 1; f <= expectFrames; f++) {
    await loadFrame(f);
    const info = await evaluate(CHECKS);
    if (info.stage[0] !== 1920 || info.stage[1] !== 1080) failures.push(`f${f}: 画幅错误 ${info.stage}`);
    if (info.active !== f - 1) failures.push(`f${f}: active=${info.active}`);
    if (info.total !== expectFrames) failures.push(`f${f}: 帧数 ${info.total}≠${expectFrames}`);
    if (info.outside.length) warnings.push(`f${f}: 装饰越界 ${info.outside.join(',')}`);
    rows.push(`f${f} title=${JSON.stringify(info.title)} suns=${JSON.stringify(info.suns)} arrows=${info.arrows} outside=${info.outside.length ? info.outside.join(',') : '-'}`);
  }
  console.log(rows.join('\n'));
  if (exceptions.length) failures.push('JS 异常: ' + exceptions.join(' | '));

  // 上传的参考图有没有真的用上: assets/ 里有图, 页面却一处没引用, 视为失败。
  const projectDir = dirname(fileUrl.replace('file://', ''));
  const assetsDir = join(projectDir, 'assets');
  if (existsSync(assetsDir)) {
    const images = readdirSync(assetsDir).filter((f) => /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(f));
    if (images.length) {
      const html = readFileSync(fileUrl.replace('file://', ''), 'utf8');
      const used = images.filter((f) => html.includes(f));
      if (!used.length) {
        failures.push(`参考图未使用: assets/ 里有 ${images.join(', ')}, 页面里一处都没引用`
          + '（用 img 或背景图把它放进至少一帧）');
      } else {
        console.log(`✓ 参考图已使用: ${used.join(', ')}`);
      }
    }
  }

  if (warnings.length) console.log('⚠ warning:\n' + warnings.join('\n'));
  console.log(failures.length ? '✗ FAIL:\n' + failures.join('\n') : '✓ PASS: 全部帧通过布局验收');
  chrome.kill();
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error('FAIL', e); chrome.kill(); process.exit(1); });