// ============================================================
// components.mjs — 视觉组件库
// 每个组件: (conf, ctx) => { html }，其中
//   ctx.n       帧序号 1-based
//   ctx.text()  文本转换: \\n→<br/>、《高亮》→<span class="hl">
//   ctx.dur     帧时长 ms
//   ctx.trans    过渡 (默认 fade)
// 组件使用全局类(.title/.sub/.sun/.a-* 等)与主题变量, 不硬编码颜色。
// ============================================================

import { frameTag, frameEnd } from './frame-parts.mjs';
import { CELESTIAL_COMPONENTS } from './components-celestial.mjs';

const COMPONENTS = {
  // ---------- 11. 横向条形图: 数据对比 (GDP/排名/占比等) ----------
  'bar-chart'(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const vals = items.map((it) => Number(it.value) || 0);
    const max = conf.max || Math.max(1, ...vals);
    const unit = conf.unit ? S(conf.unit) : '';
    const rows = items.map((it) => {
      const v = Number(it.value) || 0;
      const pct = Math.max(2, Math.min(100, Math.round((v / max) * 100)));
      const color = it.color || 'var(--accent)';
      return `      <div class="anim" style="display:flex; align-items:center; gap:24px; width:100%">
        <div class="font-bold" style="width:340px; text-align:right; font-size:30px; color:var(--text); flex:none">${S(it.label || '')}</div>
        <div class="flex-1" style="position:relative; height:46px; background:var(--panel); border:1px solid var(--panel-border); border-radius:10px; overflow:hidden">
          <div style="position:absolute; left:0; top:0; bottom:0; width:${pct}%; background:${color}; opacity:.9; border-radius:10px"></div>
        </div>
        <div class="font-black" style="width:280px; font-size:30px; color:var(--accent); flex:none">${S(String(it.display != null ? it.display : v))}${unit}${it.note ? ` <span class="sub" style="font-size:18px; opacity:.6">${S(it.note)}</span>` : ''}</div>
      </div>`;
    }).join('\n');
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 84}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="sub anim mt-4">${S(conf.sub)}</p>` : ''}
    <div class="flex flex-col" style="width:90%; max-width:1640px; margin-top:56px; gap:22px">
${rows}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 12. KPI 大数字卡 ----------
  'kpi-cards'(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const cards = items.map((it, i) => `      <div class="a-floaty" style="animation-delay:${i * 0.3}s; flex:1; min-width:${conf.cardW || 360}px; max-width:520px; background:var(--panel); border:1px solid var(--panel-border); border-radius:var(--radius); padding:44px 40px; display:flex; flex-direction:column; gap:10px">
        <div class="font-black" style="font-size:${conf.valueSize || 84}px; line-height:1; color:var(--accent); text-shadow:0 0 40px rgba(var(--accent-rgb),.35)">${S(String(it.value != null ? it.value : ''))}${it.unit ? `<span style="font-size:32px; margin-left:6px; color:var(--muted)">${S(it.unit)}</span>` : ''}</div>
        <div class="font-bold" style="font-size:29px; color:var(--text)">${S(it.label || '')}</div>
        ${it.sub ? `<div class="sub" style="font-size:20px; text-align:left; line-height:1.5">${S(it.sub)}</div>` : ''}
      </div>`).join('\n');
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 82}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="sub anim mt-4">${S(conf.sub)}</p>` : ''}
    <div class="flex items-stretch justify-center" style="width:92%; max-width:1680px; margin-top:56px; gap:36px; flex-wrap:wrap">
${cards}
    </div>
    ${conf.footnote ? `<p class="sub anim mt-8" style="font-size:20px; opacity:.55">${S(conf.footnote)}</p>` : ''}
` +
      frameEnd
    );
  },

  // ---------- 13. 折线图: 趋势 (SVG) ----------
  'line-chart'(conf, ctx) {
    const S = ctx.text;
    const pts = conf.points || [];
    const W = 1400, H = 520, padL = 60, padB = 70, padT = 40, padR = 40;
    const vals = pts.map((p) => Number(p.value) || 0);
    const min = conf.min != null ? conf.min : Math.min(...vals, 0);
    const max = conf.max != null ? conf.max : Math.max(1, ...vals);
    const span = max - min || 1;
    const xy = pts.map((p, i) => {
      const x = padL + (pts.length <= 1 ? 0 : (W - padL - padR) * (i / (pts.length - 1)));
      const y = padT + (H - padT - padB) * (1 - ((Number(p.value) || 0) - min) / span);
      return [x, y];
    });
    const poly = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const marks = xy.map(([x, y], i) => `        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="var(--accent)"></circle>
        <text x="${x.toFixed(1)}" y="${H - 24}" fill="var(--muted)" font-size="22" text-anchor="middle" font-family="sans-serif">${S(pts[i].label || '')}</text>
        <text x="${x.toFixed(1)}" y="${(y - 18).toFixed(1)}" fill="var(--accent)" font-size="24" font-weight="700" text-anchor="middle" font-family="sans-serif">${S(String(pts[i].value))}</text>`).join('\n');
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 84}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="sub anim mt-4">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:36px; width:92%; max-width:1500px">
      <svg viewBox="0 0 ${W} ${H}" width="100%" fill="none">
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="rgba(var(--accent-rgb),.3)" stroke-width="2"/>
        <polyline points="${poly}" fill="none" stroke="var(--accent)" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
${marks}
      </svg>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 14. 通用封面: 纯排版, 无天体 ----------
  cover(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col items-center justify-center" style="width:100%;max-width:1560px;text-align:center">
      ${conf.eyebrow ? `<div class="anim eyebrow">${S(conf.eyebrow)}</div>` : ''}
      <h1 class="anim title" style="font-size:${conf.titleSize || 132}px">${S(conf.title)}</h1>
      ${conf.sub ? `<p class="anim sub mt-8" style="font-size:${conf.subSize || 30}px">${S(conf.sub)}</p>` : ''}
      ${conf.rule === false ? '' : `<div class="anim" style="margin-top:40px;width:420px;height:2px;background:var(--accent);opacity:.85"></div>`}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 15. 标题 + 正文段 ----------
  'title-body'(conf, ctx) {
    const S = ctx.text;
    const body = conf.body || [];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col" style="width:100%;max-width:1500px">
      ${conf.eyebrow ? `<div class="anim eyebrow" style="text-align:left">${S(conf.eyebrow)}</div>` : ''}
      <h1 class="anim title" style="text-align:left;font-size:${conf.titleSize || 96}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-6" style="text-align:left;font-size:${conf.subSize || 30}px">${S(conf.sub)}</p>` : ''}
      ${body.length ? `<div class="anim" style="margin-top:34px;display:flex;flex-direction:column;gap:18px">
${body.map((line) => `        <p style="font-size:${conf.bodySize || 27}px;line-height:1.85;color:var(--muted);margin:0">${S(line)}</p>`).join('\n')}
      </div>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 16. 要点列表: 序号 + 文字 ----------
  'bullet-list'(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col" style="width:100%;max-width:1420px">
      <h1 class="anim title" style="text-align:left;font-size:${conf.titleSize || 88}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-4" style="text-align:left;font-size:${conf.subSize || 28}px">${S(conf.sub)}</p>` : ''}
      <div style="margin-top:40px;display:flex;flex-direction:column;gap:${conf.gap || 22}px">
${items.map((it, i) => `        <div class="anim" style="display:flex;align-items:flex-start;gap:20px">
          <div style="flex:none;width:44px;height:44px;border-radius:50%;background:var(--accent);color:var(--cta-text);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:20px">${i + 1}</div>
          <div style="font-size:${conf.itemSize || 28}px;line-height:1.7;color:var(--text)">${S(it)}</div>
        </div>`).join('\n')}
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 17. 卡片网格 ----------
  cards(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const cols = conf.cols || Math.min(items.length || 3, 4);
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 84}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 27}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:52px;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:28px;width:100%;max-width:1620px">
${items.map((it) => `      <div style="background:var(--panel);border:1px solid var(--panel-border);border-radius:var(--radius);padding:34px 30px;display:flex;flex-direction:column;gap:12px">
        <div style="font-size:${conf.valueSize || 52}px;font-weight:900;color:var(--accent);line-height:1.05">${S(String(it.value != null ? it.value : ''))}${it.unit ? `<span style="font-size:22px;color:var(--muted);margin-left:6px">${S(it.unit)}</span>` : ''}</div>
        <div style="font-size:${conf.labelSize || 24}px;font-weight:700;color:var(--text)">${S(it.label || '')}</div>
        ${it.sub ? `<div style="font-size:18px;line-height:1.6;color:var(--muted)">${S(it.sub)}</div>` : ''}
      </div>`).join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 18. 左右分栏: 左文右图/色块 ----------
  split(conf, ctx) {
    const S = ctx.text;
    const points = conf.points || [];
    const right = conf.image
      ? `<img src="${conf.image}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius)" />`
      : `<div style="width:100%;height:100%;border-radius:var(--radius);background:var(--panel);border:1px solid var(--panel-border)"></div>`;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex items-center w-full h-full" style="gap:56px">
      <div class="flex-1" style="max-width:880px">
        ${conf.eyebrow ? `<div class="anim eyebrow" style="text-align:left">${S(conf.eyebrow)}</div>` : ''}
        <h1 class="anim title" style="text-align:left;font-size:${conf.titleSize || 84}px">${S(conf.title || '')}</h1>
        ${conf.sub ? `<p class="anim sub mt-5" style="text-align:left;font-size:${conf.subSize || 27}px">${S(conf.sub)}</p>` : ''}
        ${points.length ? `<div class="anim" style="margin-top:26px;display:flex;flex-direction:column;gap:12px">
${points.map((p) => `          <div style="display:flex;gap:12px;font-size:24px;color:var(--muted)"><span style="color:var(--accent)">·</span><span>${S(p)}</span></div>`).join('\n')}
        </div>` : ''}
      </div>
      <div class="anim" style="flex:none;width:${conf.imageW || 620}px;height:${conf.imageH || 620}px">${right}</div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 19. 引言 ----------
  quote(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col items-center" style="width:100%;max-width:1400px;text-align:center">
      <div class="anim" style="font-size:${conf.size || 76}px;font-weight:900;line-height:1.42;color:var(--text)">「${S(conf.text || '')}」</div>
      ${conf.source ? `<div class="anim sub mt-8" style="font-size:26px">— ${S(conf.source)}</div>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 20. 通用结尾: 无天体光球 ----------
  outro(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col items-center" style="width:100%;max-width:1500px;text-align:center">
      ${conf.eyebrow ? `<div class="anim eyebrow">${S(conf.eyebrow)}</div>` : ''}
      <div class="anim" style="width:120px;height:2px;background:var(--accent);opacity:.85;margin-bottom:34px"></div>
      <h1 class="anim title" style="font-size:${conf.titleSize || 96}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-6" style="font-size:${conf.subSize || 28}px">${S(conf.sub)}</p>` : ''}
      ${conf.cta ? `<div class="anim a-ctapulse" style="margin-top:38px;padding:18px 44px;border-radius:999px;background:linear-gradient(var(--accent),var(--accent-deep));color:var(--cta-text);font-weight:700;font-size:28px;letter-spacing:.06em">${S(conf.cta)}</div>` : ''}
      ${conf.footer ? `<p class="anim sub mt-8" style="font-size:19px;opacity:.42">${S(conf.footer)}</p>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 21. 水波: 层层波浪线 ----------
  waves(conf, ctx) {
    const S = ctx.text;
    const lines = conf.lines || 6;
    const rows = [];
    for (let i = 0; i < lines; i++) {
      const y = 40 + i * (conf.gap || 56);
      const amp = (conf.amp || 16) * (1 - i / (lines + 3));
      const dur = 6 + i * 1.2;
      rows.push(`        <path d="M0 ${y} q 120 -${amp} 240 0 t 240 0 t 240 0 t 240 0 t 240 0 t 240 0 t 240 0 t 240 0"
          fill="none" stroke="var(--accent)" stroke-width="${conf.weight || 2}"
          opacity="${(0.55 - i * 0.06).toFixed(2)}"
          style="animation:waveShift ${dur}s linear infinite"/>`);
    }
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <style>
      @keyframes waveShift { from { transform: translateX(0) } to { transform: translateX(-240px) } }
    </style>
    <div class="anim" style="position:absolute;left:0;right:0;bottom:0;height:${conf.h || 420}px;overflow:hidden;opacity:.9">
      <svg viewBox="0 0 1920 ${conf.h || 420}" preserveAspectRatio="none" style="width:100%;height:100%">
${rows.join('\n')}
      </svg>
    </div>
    <div class="flex flex-col items-center" style="position:relative;z-index:2;width:100%;max-width:1400px;text-align:center">
      ${conf.eyebrow ? `<div class="anim eyebrow">${S(conf.eyebrow)}</div>` : ''}
      <h1 class="anim title" style="font-size:${conf.titleSize || 104}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-6" style="font-size:${conf.subSize || 28}px">${S(conf.sub)}</p>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 22. 漩涡: 螺旋 + 旋转 ----------
  vortex(conf, ctx) {
    const S = ctx.text;
    const turns = conf.turns || 5;
    const r0 = conf.r0 || 30, r1 = conf.r1 || 420;
    let d = '';
    for (let t = 0; t <= turns * 60; t++) {
      const a = (t / 60) * Math.PI * 2;
      const r = r0 + (r1 - r0) * (t / (turns * 60));
      const x = 960 + Math.cos(a) * r;
      const y = (conf.cy || 540) + Math.sin(a) * r;
      d += (t === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
    }
    const arms = conf.arms || 2;
    const paths = [];
    for (let i = 0; i < arms; i++) {
      paths.push(`      <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="${conf.weight || 2.4}"
        opacity="${(0.7 - i * 0.18).toFixed(2)}"
        transform="rotate(${(360 / arms) * i} 960 ${conf.cy || 540})"/>`);
    }
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="anim" style="position:absolute;inset:0">
      <svg viewBox="0 0 1920 1080" style="width:100%;height:100%">
        <g class="a-arc" style="animation-duration:${conf.spin || 18}s">
${paths.join('\n')}
        </g>
      </svg>
    </div>
    <div class="flex flex-col items-center" style="position:relative;z-index:2;width:100%;max-width:1200px;text-align:center">
      ${conf.eyebrow ? `<div class="anim eyebrow">${S(conf.eyebrow)}</div>` : ''}
      <h1 class="anim title" style="font-size:${conf.titleSize || 96}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-6" style="font-size:${conf.subSize || 27}px">${S(conf.sub)}</p>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 23. 图示 + 说明: 左图右文 / 上图下文, 用 SVG 简图 ----------
  diagram(conf, ctx) {
    const S = ctx.text;
    const points = conf.points || [];
    const side = conf.layout !== 'stack';
    // shape: circle | sphere | rings | grid | arrow | bar
    const shape = conf.shape || 'circle';
    const art = {
      circle: `<circle cx="300" cy="300" r="200" fill="none" stroke="var(--accent)" stroke-width="3"/>
        <circle cx="300" cy="300" r="200" fill="var(--accent)" opacity=".08"/>`,
      sphere: `<circle cx="300" cy="300" r="200" fill="var(--accent)" opacity=".14"/>
        <ellipse cx="300" cy="300" rx="200" ry="70" fill="none" stroke="var(--accent)" stroke-width="2" opacity=".55"/>
        <ellipse cx="300" cy="300" rx="70" ry="200" fill="none" stroke="var(--accent)" stroke-width="2" opacity=".55"/>
        <circle cx="300" cy="300" r="200" fill="none" stroke="var(--accent)" stroke-width="3"/>`,
      rings: [110, 165, 220, 275].map((r) => `<circle cx="300" cy="300" r="${r}" fill="none" stroke="var(--accent)" stroke-width="2" opacity="${(0.7 - r / 600).toFixed(2)}"/>`).join(''),
      grid: Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) =>
        `<circle cx="${140 + i * 80}" cy="${140 + j * 80}" r="6" fill="var(--accent)" opacity=".5"/>`).join('')).join(''),
      arrow: `<path d="M120 300 H440" stroke="var(--accent)" stroke-width="4"/>
        <path d="M440 300 l-36 -22 v44 z" fill="var(--accent)"/>
        <path d="M120 200 h320" stroke="var(--accent)" stroke-width="2" opacity=".4"/>
        <path d="M120 400 h320" stroke="var(--accent)" stroke-width="2" opacity=".4"/>`,
      bar: Array.from({ length: 6 }, (_, i) =>
        `<rect x="${110 + i * 68}" y="${470 - (i + 1) * 55}" width="44" height="${(i + 1) * 55}" fill="var(--accent)" opacity="${(0.35 + i * 0.11).toFixed(2)}"/>`).join(''),
    }[shape] || '';
    const artBox = `<div class="anim" style="flex:none;width:${side ? (conf.artW || 520) : 620}px;height:${side ? (conf.artW || 520) : 380}px">
      <svg viewBox="0 0 600 600" style="width:100%;height:100%">${art}</svg>
    </div>`;
    const copy = `<div class="flex-1" style="min-width:0;${side ? '' : 'margin-top:36px;text-align:center'}">
      ${conf.eyebrow ? `<div class="anim eyebrow" style="text-align:${side ? 'left' : 'center'}">${S(conf.eyebrow)}</div>` : ''}
      <h1 class="anim title" style="text-align:${side ? 'left' : 'center'};font-size:${conf.titleSize || 82}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-5" style="text-align:${side ? 'left' : 'center'};font-size:${conf.subSize || 27}px">${S(conf.sub)}</p>` : ''}
      ${points.length ? `<div class="anim" style="margin-top:28px;display:flex;flex-direction:column;gap:14px;text-align:left">
${points.map((p) => `        <div style="display:flex;gap:12px;font-size:${conf.pointSize || 24}px;line-height:1.7;color:var(--muted)"><span style="color:var(--accent);flex:none">·</span><span>${S(p)}</span></div>`).join('\n')}
      </div>` : ''}
    </div>`;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (side
        ? `    <div class="flex items-center w-full" style="gap:${conf.gap || 64}px;max-width:1620px">
      ${artBox}
      ${copy}
    </div>
`
        : `    <div class="flex flex-col items-center w-full" style="max-width:1400px">
      ${artBox}
      ${copy}
    </div>
`) +
      frameEnd
    );
  },

  // ---------- 24. 左右对照: 两个对象比差异 ----------
  compare(conf, ctx) {
    const S = ctx.text;
    const cols = conf.items || [];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 80}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 26}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:46px;display:grid;grid-template-columns:repeat(${cols.length || 2},minmax(0,1fr));gap:32px;width:100%;max-width:1600px;align-items:stretch">
${cols.map((col, i) => `      <div style="background:var(--panel);border:1px solid var(--panel-border);border-radius:var(--radius);padding:38px 34px;display:flex;flex-direction:column;gap:16px${col.accent ? ';border-color:color-mix(in srgb, var(--accent) 45%, transparent)' : ''}">
        <div style="font-size:${conf.headSize || 30}px;font-weight:800;color:${col.accent ? 'var(--accent)' : 'var(--text)'}">${S(col.title || '')}</div>
        ${col.sub ? `<div style="font-size:19px;color:var(--muted)">${S(col.sub)}</div>` : ''}
        <div style="height:1px;background:var(--border);margin:6px 0"></div>
${(col.points || []).map((p) => `        <div style="display:flex;gap:11px;font-size:${conf.itemSize || 22}px;line-height:1.7;color:var(--text)"><span style="color:var(--accent);flex:none">${i === 0 ? '·' : '·'}</span><span>${S(p)}</span></div>`).join('\n')}
      </div>`).join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 25. 流程 / 分层: 有序步骤 ----------
  steps(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const vertical = conf.layout === 'vertical';
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 80}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 26}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:${vertical ? 40 : 56}px;display:flex;${vertical ? 'flex-direction:column;' : 'align-items:flex-start;'}gap:${conf.gap || 26}px;width:100%;max-width:1600px">
${items.map((it, i) => `      <div style="flex:1;display:flex;${vertical ? 'align-items:flex-start;' : 'flex-direction:column;'}gap:16px;min-width:0">
        <div style="flex:none;display:flex;align-items:center;gap:12px">
          <span style="display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--accent);color:var(--cta-text);font-weight:900;font-size:19px">${i + 1}</span>
          ${vertical ? '' : '<span style="flex:1;height:2px;background:var(--border)"></span>'}
        </div>
        <div style="min-width:0">
          <div style="font-size:${conf.headSize || 26}px;font-weight:750;color:var(--text);line-height:1.35">${S(it.title || '')}</div>
          ${it.sub ? `<div style="margin-top:8px;font-size:${conf.itemSize || 20}px;line-height:1.65;color:var(--muted)">${S(it.sub)}</div>` : ''}
        </div>
      </div>`).join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 26. 原理 / 公式: 大字关系式 + 解释 ----------
  formula(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex flex-col items-center" style="width:100%;max-width:1500px;text-align:center">
      ${conf.eyebrow ? `<div class="anim eyebrow">${S(conf.eyebrow)}</div>` : ''}
      <div class="anim" style="margin:${conf.formula ? '10px 0 30px' : '0'};padding:26px 44px;border-radius:var(--radius);background:var(--panel);border:1px solid var(--panel-border);font-size:${conf.formulaSize || 62}px;font-weight:800;letter-spacing:.02em;color:var(--text);line-height:1.3">${S(conf.formula || '')}</div>
      <h1 class="anim title" style="font-size:${conf.titleSize || 76}px">${S(conf.title || '')}</h1>
      ${conf.sub ? `<p class="anim sub mt-5" style="font-size:${conf.subSize || 27}px;max-width:1100px">${S(conf.sub)}</p>` : ''}
      ${(conf.notes || []).length ? `<div class="anim" style="margin-top:34px;display:flex;gap:34px;flex-wrap:wrap;justify-content:center">
${(conf.notes || []).map((nt) => `        <div style="font-size:${conf.noteSize || 20}px;color:var(--muted)"><span style="color:var(--accent);margin-right:8px">·</span>${S(nt)}</div>`).join('\n')}
      </div>` : ''}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 27. 时间轴: 横向进度 + 节点 ----------
  timeline(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const n = items.length || 1;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 78}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 25}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="position:relative;margin-top:${conf.mt || 90}px;width:100%;max-width:1640px">
      <div style="position:absolute;left:0;right:0;top:${conf.railTop || 13}px;height:2px;background:var(--border)"></div>
${items.map((it, i) => `      <div style="position:absolute;left:${((i + 0.5) / n * 100).toFixed(2)}%;top:0;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;text-align:center;width:${Math.round(100 / n)}%">
        <span style="width:16px;height:16px;border-radius:50%;background:var(--accent);border:3px solid var(--bg);box-shadow:0 0 0 2px var(--accent)"></span>
        ${it.time ? `<div style="margin-top:12px;font-size:${conf.timeSize || 24}px;font-weight:800;color:var(--accent)">${S(it.time)}</div>` : ''}
        <div style="margin-top:6px;font-size:${conf.headSize || 21}px;font-weight:700;color:var(--text);line-height:1.35">${S(it.title || '')}</div>
        ${it.sub ? `<div style="margin-top:5px;font-size:${conf.itemSize || 16}px;color:var(--muted);line-height:1.5">${S(it.sub)}</div>` : ''}
      </div>`).join('\n')}
      <div style="height:${conf.height || 190}px"></div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 28. 标注: 图示 + 热区标注点 ----------
  callout(conf, ctx) {
    const S = ctx.text;
    const points = conf.points || [];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex items-center w-full" style="gap:${conf.gap || 56}px;max-width:1640px">
      <div class="anim" style="position:relative;flex:none;width:${conf.artW || 760}px;height:${conf.artH || 560}px;border-radius:var(--radius);overflow:hidden;background:${conf.image ? 'transparent' : 'var(--panel)'};border:1px solid var(--panel-border)">
        ${conf.image
          ? `<img src="${conf.image}" alt="" style="width:100%;height:100%;object-fit:cover;display:block"/>`
          : `<svg viewBox="0 0 760 560" style="width:100%;height:100%"><circle cx="380" cy="280" r="180" fill="var(--accent)" opacity=".12"/><circle cx="380" cy="280" r="180" fill="none" stroke="var(--accent)" stroke-width="2"/></svg>`}
${points.map((pt, i) => `        <div style="position:absolute;left:${pt.x || 50}%;top:${pt.y || 50}%;transform:translate(-50%,-50%);display:flex;align-items:center;gap:8px">
          <span style="display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--accent);color:var(--cta-text);font-weight:900;font-size:13px;flex:none">${i + 1}</span>
          ${pt.label ? `<span style="font-size:16px;font-weight:700;color:var(--text);background:var(--bg);padding:3px 9px;border-radius:6px;border:1px solid var(--border);white-space:nowrap">${S(pt.label)}</span>` : ''}
        </div>`).join('\n')}
      </div>
      <div class="flex-1" style="min-width:0">
        <h1 class="anim title" style="text-align:left;font-size:${conf.titleSize || 72}px">${S(conf.title || '')}</h1>
        ${conf.sub ? `<p class="anim sub mt-4" style="text-align:left;font-size:${conf.subSize || 24}px">${S(conf.sub)}</p>` : ''}
        <div style="margin-top:22px;display:flex;flex-direction:column;gap:14px">
${points.map((pt, i) => `          <div class="anim" style="display:flex;gap:12px;font-size:${conf.itemSize || 20}px;line-height:1.6;color:var(--muted)"><span style="flex:none;color:var(--accent);font-weight:800">${i + 1}</span><span>${S(pt.title || pt.label || '')}</span></div>`).join('\n')}
        </div>
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 29. 流程: 节点 + 连线箭头 ----------
  'process-flow'(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    const vertical = conf.layout === 'vertical';
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 78}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 25}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:${conf.mt || 60}px;display:flex;${vertical ? 'flex-direction:column;' : 'align-items:center;'}gap:0;width:100%;max-width:1640px">
${items.map((it, i) => `      <div style="display:flex;${vertical ? 'flex-direction:row;' : 'flex-direction:column;'}align-items:center;${vertical ? 'width:100%;' : 'flex:1;'}gap:${vertical ? 18 : 10}px;min-width:0">
        <div style="flex:none;display:flex;${vertical ? '' : 'flex-direction:column;'}align-items:center;gap:6px">
          <div style="display:flex;align-items:center;justify-content:center;min-width:${conf.nodeW || 150}px;height:${conf.nodeH || 74}px;padding:0 16px;border-radius:12px;background:var(--panel);border:1px solid ${i === (conf.highlight ?? -1) ? 'var(--accent)' : 'var(--panel-border)'};font-size:${conf.nodeSize || 21}px;font-weight:750;color:var(--text);white-space:nowrap">${S(it.title || '')}</div>
          ${it.sub ? `<div style="font-size:${conf.itemSize || 15}px;color:var(--muted);text-align:center;max-width:${vertical ? 'none' : '190px'}">${S(it.sub)}</div>` : ''}
        </div>
        ${i < items.length - 1 ? `<span style="flex:none;color:var(--accent);font-size:26px;opacity:.7">${vertical ? '↓' : '→'}</span>` : ''}
      </div>`).join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 30. 数据对比: 两组指标 + 增长动画 ----------
  'stat-compare'(conf, ctx) {
    const S = ctx.text;
    const items = conf.items || [];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <h1 class="anim title" style="font-size:${conf.titleSize || 80}px">${S(conf.title || '')}</h1>
    ${conf.sub ? `<p class="anim sub mt-4" style="font-size:${conf.subSize || 25}px">${S(conf.sub)}</p>` : ''}
    <div class="anim" style="margin-top:${conf.mt || 54}px;display:flex;align-items:flex-end;justify-content:center;gap:${conf.gap || 60}px;width:100%;max-width:1400px;min-height:${conf.minH || 380}px">
${items.map((it, i) => {
  const pct = it.pct != null ? it.pct : (it.max ? (Number(it.value) / Number(it.max)) * 100 : 60);
  return `      <div style="display:flex;flex-direction:column;align-items:center;gap:12px;flex:1;max-width:${conf.barW || 260}px">
        <div style="font-size:${conf.valueSize || 62}px;font-weight:900;color:${i === 0 ? 'var(--muted)' : 'var(--accent)'};line-height:1">${S(String(it.value ?? ''))}${it.unit ? `<span style="font-size:22px;margin-left:4px;color:var(--muted)">${S(it.unit)}</span>` : ''}</div>
        <div style="width:100%;display:flex;align-items:flex-end;justify-content:center;height:${conf.barH || 220}px">
          <div class="anim" style="width:${conf.barInnerW || 120}px;height:${Math.max(8, Math.min(100, pct))}%;border-radius:8px 8px 0 0;background:${i === 0 ? 'var(--panel-border)' : 'linear-gradient(var(--accent),var(--accent-deep))'}"></div>
        </div>
        <div style="font-size:${conf.labelSize || 21}px;font-weight:700;color:var(--text);text-align:center">${S(it.label || '')}</div>
        ${it.sub ? `<div style="font-size:${conf.itemSize || 15}px;color:var(--muted);text-align:center">${S(it.sub)}</div>` : ''}
      </div>`;
}).join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 逃生舱: 原始 HTML 直贴 ----------
  custom(conf, ctx) {
    return frameTag(ctx.n, ctx.dur, ctx.trans) + `    ${conf.html}` + frameEnd;
  },
};

// Celestial (sun/moon) components are opt-in: a project that sets
// `celestial: true` (or `theme.celestial: true`) gets them merged in, so an
// astronomy piece keeps hero-sun/orbit-moon, while a park or data topic cannot
// accidentally produce a wall of suns.
export function componentsFor(options = {}) {
  return options.celestial ? { ...COMPONENTS, ...CELESTIAL_COMPONENTS } : COMPONENTS;
}

export const COMPONENT_TYPES = Object.keys(COMPONENTS);
export const CELESTIAL_COMPONENT_TYPES = Object.keys(CELESTIAL_COMPONENTS);
export { COMPONENTS, CELESTIAL_COMPONENTS };