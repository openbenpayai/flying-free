#!/usr/bin/env node
// ============================================================
// make-video.mjs — 数据驱动 Hyperframes 生成器
//
// 用法:
//   node make-video.mjs configs/sun-round.json
//   node make-video.mjs configs/sun-round.json -o build/sun-round.html
//   node make-video.mjs configs/x.json --theme paper-editorial
//
// config 结构:
// {
//   "id": "短文件名", "title": "<title> 标签",
//   "theme": "dark-cinema" | { ...覆盖token } ,
//   "seed": 可选数字(星空确定性随机, 缺省由 id 算出),
//   "frames": [
//     { "type":"hero-sun", "duration":4000,
//       "kicker":"…", "eyebrow":"…", "title":"…", "sub":"…",
//       "titleSize":128, ...组件参数 },
//   ]
// }
//
// 文本约定: title/sub 里 \\n → <br/>, 《高亮》 → <span class="hl">
// ============================================================

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { THEMES, DEFAULT_THEME, resolveTheme } from './themes.mjs';
import { componentsFor, COMPONENT_TYPES, CELESTIAL_COMPONENT_TYPES } from './components.mjs';
import { renderShell } from './shell.mjs';


function usage() {
  console.error(`用法:
  node make-video.mjs <config.json> [-o out.html] [--theme 主题名]

可用主题: ${Object.keys(THEMES).join(' / ')}
组件: ${COMPONENT_TYPES.join(' / ')}`);
  process.exit(1);
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 文本约定: \\n→<br/>、《x》→<span class="hl">x</span>
function text2html(s) {
  return esc(s)
    .replace(/\n/g, '<br/>')
    .replace(/《([^》]+)》/g, '<span class="hl">$1</span>');
}

function hashSeed(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return (h >>> 0) || 1;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const cfgPath = args.find((a) => !a.startsWith('-'));
  const out = args.indexOf('-o') >= 0 ? args[args.indexOf('-o') + 1] : null;
  const themeIdx = args.indexOf('--theme');
  const theme = themeIdx >= 0 ? args[themeIdx + 1] : null;
  if (!cfgPath) usage();
  return { cfgPath, out, theme };
}

async function main() {
  const { cfgPath, out, theme } = parseArgs(process.argv);

  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const frames = cfg.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    console.error('✗ config 缺少 frames 数组');
    process.exit(1);
  }
  const id = cfg.id || cfgPath.replace(/\.json$/, '').split(/[\\/]/).pop();
  const totalDurMs = frames.reduce((a, f) => a + (f.duration || 3000), 0);

  // 主题
  const themeSpec = theme || cfg.theme;
  if (typeof themeSpec === 'string' && !THEMES[themeSpec]) {
    console.error(`✗ 未知主题 "${themeSpec}" (可选: ${Object.keys(THEMES).join(', ')})`);
    process.exit(1);
  }
  const { tokens, label, fontUrl } = resolveTheme(themeSpec);
  const seed = cfg.seed != null ? cfg.seed : hashSeed(id);
  const transition = cfg.transition || 'fade';

  // 逐帧生成
  let framesHtml = '';
  // 天体组件按需启用: config.celestial 或 theme.celestial 为真时才并入。
  const wantsCelestial = cfg.celestial === true
    || (themeSpec && typeof themeSpec === 'object' && themeSpec.celestial === true);
  const COMPONENTS = componentsFor({ celestial: wantsCelestial });
  const ALL_TYPES = wantsCelestial ? [...COMPONENT_TYPES, ...CELESTIAL_COMPONENT_TYPES] : COMPONENT_TYPES;
  const meta = { frames: [] };
  frames.forEach((f, idx) => {
    const n = idx + 1;
    const type = f.type || 'custom';
    const component = COMPONENTS[type];
    if (!component) {
      console.error(`✗ 帧 ${n}: 未知组件 "${type}" (可选: ${ALL_TYPES.join(', ')})`);
      process.exit(1);
    }
    const dur = Number(f.duration) || 3000;
    const ctx = { n, text: text2html, dur, trans: f.transition || transition };
    const out = component(f, ctx);
    if (typeof out === 'string') framesHtml += out;
    else { console.error(`✗ 帧 ${n}: 组件 "${type}" 必须返回 HTML 字符串`); process.exit(1); }
    meta.frames.push({
      i: n,
      duration: dur,
      transition: ctx.trans,
      scene: f.scene || `${type} · ${String(f.title || '').replace(/\s+/g, ' ').slice(0, 60)}`,
    });
  });

  // 声音: 默认完全静音, 只有用户明确要求时才由 config.audio 开启。
  // audio.music 指到项目里的音频文件即播背景音乐; audio.sfx=true 才有帧切换音效。
  const audio = Object.assign(
    { muted: true },
    cfg.audio && typeof cfg.audio === 'object' ? cfg.audio : {},
  );

  // 拼装
  // 画幅: 默认横屏 1920×1080; config.width/height 可改(如竖屏 1080×1920).
  const stageW = Number(cfg.width) > 0 ? Number(cfg.width) : 1920;
  const stageH = Number(cfg.height) > 0 ? Number(cfg.height) : 1080;
  let html = renderShell({
    title: cfg.title || id,
    tokens,
    fontUrl,
    seed,
    lang: cfg.lang || 'zh-CN',
    audio,
    stageW,
    stageH,
  });
  html = html
    .replace('<!--__FRAMES__-->', framesHtml.trim())
    .replace('<!--__META__-->', `<!-- HYPERFRAMES_META: ${JSON.stringify(meta)} -->`)
    .replace('__SEED__', String(seed))
    .replace('__AUDIO__', JSON.stringify(audio));

  const outPath = resolve(process.cwd(), out || `build/${id}.html`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);

  console.log(`✓ ${cfgPath} → ${outPath}`);
  console.log(`  帧数 ${frames.length} | 总时长 ${(totalDurMs / 1000).toFixed(1)}s | 主题「${label}」(${themeSpec === undefined ? cfg.theme || DEFAULT_THEME : typeof themeSpec === 'string' ? themeSpec : 'custom'}) | seed ${seed} | ${(html.length / 1024).toFixed(1)}KB`);
}

main().catch((e) => {
  console.error('✗', e);
  process.exit(1);
});