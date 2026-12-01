// ============================================================
// components-celestial.mjs — 天体/天文主题专用组件(含太阳/月亮光球)
// 由 components.mjs 在主题声明 wantsCelestial 时合并进 COMPONENTS,
// 避免非天文主题误用而满屏"太阳"。
// 每个组件: (conf, ctx) => { html }，依赖 components.mjs 的 frameTag/frameEnd
// 与 shell 里的 .sun/.glowHalo 等样式。
// ============================================================

import { frameTag, frameEnd } from './frame-parts.mjs';

export const CELESTIAL_COMPONENTS = {
  // ---------- 1. Hook: 底部升起的大星体 + 提问 ----------
  'hero-sun'(conf, ctx) {
    const S = ctx.text;
    const size = conf.sun || 780;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      `    <div class="absolute inset-0 overflow-hidden">
      <div class="absolute -bottom-[500px] left-1/2 -translate-x-1/2" style="width:${size}px;height:${size}px">
        <div class="a-glow glowHalo absolute" style="inset:-150px"></div>
        <div class="a-pulse sun absolute inset-0"></div>
      </div>
      <div class="absolute bottom-0 left-0 right-0 h-[52px]" style="background:linear-gradient(var(--ground),var(--bg))"></div>
    </div>
    ${conf.eyebrow ? `<div class="anim a-floaty eyebrow">${S(conf.eyebrow)}</div>` : ''}
    <h1 class="title anim" style="font-size:${conf.titleSize || 128}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-7">${S(conf.sub)}</p>` : ''}
` +
      frameEnd
    );
  },

  // ---------- 2. 事实分栏: 左星体+被吸走的小天体, 右文案 ----------
  'facts-split'(conf, ctx) {
    const S = ctx.text;
    const planets = (conf.planets || [])
      .map(
        (p) => `          <div class="a-attract absolute" style="--dx:${p.dx}px;--dy:${p.dy}px; width:${p.size}px;height:${p.size}px; left:${p.x}px;top:${p.y}px; margin:${-(p.size / 2)}px 0 0 ${-(p.size / 2)}px; border-radius:50%; background:${p.color}; box-shadow:0 0 14px rgba(255,255,255,.4); animation-delay:${p.delay}s"></div>`
      )
      .join('\n');
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex items-center w-full h-full" style="gap:60px">
      <!-- 左: 星体 + 被吸走的天体 -->
      <div class="relative flex-none" style="width:640px;height:640px;margin-left:30px">
        <div class="anim absolute inset-0">
          <div class="a-glow glowHalo absolute" style="inset:-120px"></div>
          <div class="a-pulse sun absolute" style="width:${conf.sun || 420}px;height:${conf.sun || 420}px;left:110px;top:110px"></div>
        </div>
        <div class="anim" style="position:absolute; left:60px; top:60px; width:520px; height:520px;">
          <svg width="520" height="520" viewBox="0 0 520 520" fill="none" class="absolute inset-0">
            <line x1="260" y1="260" x2="480" y2="300" stroke="rgba(var(--accent-rgb),.28)" stroke-width="2" stroke-dasharray="5 10"/>
            <line x1="260" y1="260" x2="420" y2="80"  stroke="rgba(var(--accent-rgb),.28)" stroke-width="2" stroke-dasharray="5 10"/>
            <line x1="260" y1="260" x2="110" y2="400" stroke="rgba(var(--accent-rgb),.28)" stroke-width="2" stroke-dasharray="5 10"/>
            <line x1="260" y1="260" x2="60"  y2="180" stroke="rgba(var(--accent-rgb),.28)" stroke-width="2" stroke-dasharray="5 10"/>
          </svg>
${planets}
        </div>
      </div>
      <!-- 右: 文案 -->
      <div class="flex-1" style="max-width:920px">
        <div class="title anim" style="text-align:left; font-size:${conf.titleSize || 68}px">${S(conf.title)}</div>
        ${conf.sub ? `<p class="sub anim mt-8" style="text-align:left; font-size:29px; color:var(--muted)">${S(conf.sub)}</p>` : ''}
        ${conf.points
          ? `<div class="mt-10 flex flex-col anim" style="gap:16px">
${conf.points
            .map(
              (p, pi) => `          <div class="flex items-center" style="gap:16px">
            <div class="flex-none flex items-center justify-center rounded-full font-black" style="width:38px;height:38px;background:var(--accent);color:var(--cta-text);font-size:18px;box-shadow:0 0 18px rgba(var(--accent-rgb),.5)">${pi + 1}</div>
            <div class="text-[25px] font-bold" style="color:var(--text);line-height:1.45">${S(p)}</div>
          </div>`
            )
            .join('\n')}</div>`
          : ''}
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 3. 八向箭头: 左文案, 右箭头场 ----------
  arrows(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex items-center w-full h-full" style="gap:50px">
      <div class="flex-none" style="width:730px">
        ${conf.eyebrow ? `<div class="eyebrow anim" style="text-align:left">${S(conf.eyebrow)}</div>` : ''}
        <h1 class="title anim" style="text-align:left; font-size:${conf.titleSize || 112}px">${S(conf.title)}</h1>
        ${conf.sub ? `<p class="sub anim mt-6" style="text-align:left">${S(conf.sub)}</p>` : ''}
      </div>
      <div class="relative flex-1" style="height:100%">
        <div id="arrows" class="absolute inset-0"></div>
        <div class="absolute" style="left:50%; top:50%; width:${conf.sun || 230}px; height:${conf.sun || 230}px; margin:${-(conf.sun || 230) / 2}px 0 0 ${-(conf.sun || 230) / 2}px">
          <div class="a-glow glowHalo absolute" style="inset:-90px"></div>
          <div class="a-pulse sun absolute inset-0"></div>
        </div>
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 4. 同心环坍缩 → 中心成球 ----------
  rings(conf, ctx) {
    const S = ctx.text;
    const rings = (conf.rings || [
      { size: 880, delay: 0, op: 0.5 },
      { size: 620, delay: 0.5, op: 0.38 },
      { size: 360, delay: 1, op: 0.5 },
    ]);
    const core = conf.core || 170;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 104}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-5">${S(conf.sub)}</p>` : ''}

    <div class="anim absolute" style="left:50%; top:50%; width:${core}px; height:${core}px; margin:${-core / 2}px 0 0 ${-core / 2}px">
      <div class="a-glow glowHalo absolute" style="inset:-80px"></div>
      <div class="a-core sun absolute inset-0"></div>
    </div>
    <div class="anim" style="position:absolute; left:50%; top:50%">
${rings
        .map(
          (r) => `      <div class="a-ring absolute" style="width:${r.size}px;height:${r.size}px;margin:${-r.size / 2}px 0 0 ${-r.size / 2}px;border:2px dashed rgba(var(--accent-rgb),${r.op});border-radius:50%; animation-delay:${r.delay}s"></div>`
        )
        .join('\n')}
    </div>
` +
      frameEnd
    );
  },

  // ---------- 5. 流体/等离子体: 左流线星体, 右文案 ----------
  'plasma-head'(conf, ctx) {
    const S = ctx.text;
    const gid = `flowGrad${ctx.n}`;
    const flows = (conf.flows || [
      { d: 'M-40 150 C 180 260, 300 90, 480 190', w: 20, dash: '90 34', delay: 0 },
      { d: 'M-40 270 C 200 340, 330 210, 500 270', w: 14, dash: '70 40', delay: 0.4 },
      { d: 'M-40 390 C 190 440, 340 330, 500 380', w: 24, dash: '110 44', delay: 0.9 },
      { d: 'M-40 510 C 210 520, 320 470, 490 480', w: 12, dash: '60 36', delay: 1.4 },
    ]);
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="flex items-center w-full h-full" style="gap:40px">
      <div class="relative flex-none anim" style="width:820px;height:640px;margin-left:-30px">
        <svg width="820" height="640" viewBox="0 0 820 640" fill="none" class="absolute inset-0">
          <defs>
            <linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="var(--accent)" stop-opacity="0"/>
              <stop offset=".6" stop-color="var(--accent)" stop-opacity=".9"/>
              <stop offset="1" stop-color="var(--accent-deep)" stop-opacity=".15"/>
            </linearGradient>
          </defs>
${flows
        .map(
          (f) => `          <path d="${f.d}" stroke="url(#${gid})" stroke-width="${f.w}" stroke-linecap="round" class="a-flow" stroke-dasharray="${f.dash}" fill="none" style="animation-delay:${f.delay}s"/>`
        )
        .join('\n')}
        </svg>
        <div class="a-glow glowHalo absolute" style="left:${conf.sunX || 300}px;top:${conf.sunY || 150}px;width:${conf.sun || 420}px;height:${conf.sun || 420}px"></div>
        <div class="a-pulse sun absolute" style="left:${conf.sunX || 300}px;top:${conf.sunY || 150}px;width:${conf.sun || 420}px;height:${conf.sun || 420}px"></div>
      </div>
      <div class="flex-1" style="max-width:860px">
        <div class="title anim" style="text-align:left; font-size:${conf.titleSize || 82}px">${S(conf.title)}</div>
        ${conf.sub ? `<p class="sub anim mt-8" style="text-align:left; font-size:29px; color:var(--muted)">${S(conf.sub)}</p>` : ''}
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 6. 形变星体: 自转压扁 + 弧线 ----------
  'flatten-sun'(conf, ctx) {
    const S = ctx.text;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 92}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-4">${S(conf.sub)}</p>` : ''}
    <div class="relative flex-1 w-full flex items-center justify-center">
      <div class="relative" style="width:640px;height:470px;flex:none">
        <div class="a-glow glowHalo absolute" style="left:60px;top:30px;right:60px;bottom:50px"></div>
        <div class="absolute" style="left:60px;top:30px;width:${conf.sunW || 520}px;height:${conf.sunH || 390}px;transform:scaleY(${conf.flat || 0.925})">
          <div class="a-pulse sun absolute inset-0"></div>
        </div>
        <svg class="absolute inset-0" style="width:640px;height:470px;overflow:visible;opacity:.75">
          <g class="a-arc" style="transform-box:view-box;transform-origin:320px 225px;">
            <path d="M 440 225 A 120 120 0 0 1 320 105" stroke="var(--accent)" stroke-width="9" stroke-linecap="round" fill="none" stroke-dasharray="48 620"/>
          </g>
          <g class="a-arc2" style="transform-box:view-box;transform-origin:320px 225px;">
            <path d="M 200 225 A 120 120 0 0 1 320 345" stroke="var(--accent)" stroke-width="9" stroke-linecap="round" fill="none" stroke-dasharray="48 620"/>
          </g>
        </svg>
        <div class="absolute text-[15px] font-bold opacity-60" style="left:-118px;top:50%; transform:rotate(-90deg); letter-spacing:.3em; color:var(--accent)">${conf.axisLabel || '自转轴'}</div>
        <div class="absolute text-[15px] font-bold opacity-70" style="right:-36px;top:50%; letter-spacing:.12em; color:var(--accent)">${conf.bulgeLabel ? S(conf.bulgeLabel).replace(/<br\/>/g, '<br/>') : '赤道<br/>微微鼓起'}</div>
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 7. 形态变化: 形状 → 圆 ----------
  'morph-tiles'(conf, ctx) {
    const S = ctx.text;
    const tiles = conf.tiles || [
      { symbol: '◇', label: '恒星' },
      { symbol: '★', label: '行星' },
      { symbol: '▲', label: '卫星' },
    ];
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 96}px">${S(conf.title)}</h1>
    <div class="flex items-center justify-center anim" style="gap:64px; margin-top:56px">
${tiles
        .map(
          (t, i) => `      <div class="a-floaty text-center" style="animation-delay:${i * 0.4}s">
        <div class="relative flex items-center justify-center w-[260px] h-[260px] rounded-[${conf.tileRadius || 'var(--radius)'}]" style="background:var(--panel); border:1px solid var(--panel-border)">
          <span class="anim a-meltA absolute text-[96px]" style="color:var(--accent)">${t.symbol}</span>
          <span class="anim a-meltB absolute w-[84px] h-[84px] rounded-full" style="background:var(--sun-face); box-shadow:0 0 34px rgba(var(--accent-rgb),.8)"></span>
        </div>
        <p class="sub mt-4" style="font-size:20px">${S(t.label)}</p>
      </div>`
        )
        .join('\n')}
    </div>
    ${conf.footnote ? `<p class="sub anim mt-7">${S(conf.footnote)}</p>` : ''}
` +
      frameEnd
    );
  },

  // ---------- 8. 结论 + CTA ----------
  endcard(conf, ctx) {
    const S = ctx.text;
    const size = conf.sun || 340;
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      `    <div class="relative anim" style="position:absolute; left:50%; top:88px; width:${size}px; height:${size}px; margin-left:${-size / 2}px">
      <div class="a-glow glowHalo absolute" style="inset:-110px"></div>
      <div class="a-pulse sun absolute inset-0"></div>
    </div>
    <div class="anim eyebrow" style="margin-top:330px">${S(conf.eyebrow)}</div>
    <h1 class="title anim" style="font-size:${conf.titleSize || 102}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-6">${S(conf.sub)}</p>` : ''}
    ${conf.cta ? `<div class="anim a-ctapulse mt-10 px-10 py-5 rounded-full font-bold text-[30px]" style="background:linear-gradient(var(--accent),var(--accent-deep)); color:var(--cta-text); letter-spacing:.06em">${S(conf.cta)}</div>` : ''}
    ${conf.footer ? `<p class="sub anim mt-8" style="font-size:19px; opacity:.42">${S(conf.footer)}</p>` : ''}
` +
      frameEnd
    );
  },

  // ---------- 9. 轨道动画: 天体绕中心公转 ----------
  'orbit-moon'(conf, ctx) {
    const S = ctx.text;
    const W = conf.box || 520;
    const earth = conf.earth || 120;
    const moon = conf.moon || 44;
    const period = conf.period || 10;
    const earthFace =
      conf.earthFace ||
      'radial-gradient(circle at 34% 32%, #bfe6ff 0%, #5fa6e0 34%, #2a6fb8 66%, #134a8a 100%)';
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 92}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-5">${S(conf.sub)}</p>` : ''}
    <div class="flex-1 w-full flex items-center justify-center">
      <div class="anim relative" style="width:${W + 160}px; height:${W + 120}px; flex:none; transform:scaleY(${conf.squash || 0.85})">
        <div class="absolute inset-0 rounded-full border-2" style="border-color:rgba(var(--accent-rgb),.28); border-style:dashed"></div>
        <div class="absolute rounded-full" style="width:${earth}px;height:${earth}px; left:50%; top:50%; margin:${-earth / 2}px 0 0 ${-earth / 2}px; background:${earthFace}; box-shadow:0 0 46px rgba(var(--accent-rgb),.35)"></div>
        <div class="a-arc absolute" style="left:0; top:0; width:100%; height:100%; border-radius:50%; animation-duration:${period}s">
          <div class="glowHalo absolute" style="left:50%; top:${-moon}px; width:${moon * 2.4}px; height:${moon * 2.4}px; margin-left:${-moon * 1.2}px"></div>
          <div class="sun absolute" style="left:50%; top:${-moon}px; width:${moon}px; height:${moon}px; margin-left:${-moon / 2}px"></div>
        </div>
      </div>
    </div>
` +
      frameEnd
    );
  },

  // ---------- 10. 月相条: 圆缺明暗四卡 ----------
  'phase-strip'(conf, ctx) {
    const S = ctx.text;
    const phases = conf.phases || [
      { name: '新月', note: '初一', mode: 'new' },
      { name: '变亮', note: '上弦', mode: 'wax' },
      { name: '满月', note: '十五', mode: 'full' },
      { name: '变暗', note: '下弦', mode: 'wane' },
    ];
    const faces = {
      // 黑(背光) / 白(受光) 两段模拟明暗分界
      new: 'radial-gradient(circle at 36% 34%, #2a3140 0%, #141821 70%); box-shadow:0 0 0 1px rgba(var(--accent-rgb),.3)',
      wax: 'linear-gradient(90deg, #191e28 0 50%, #f4f7fb 50% 100%)',
      full: 'radial-gradient(circle at 36% 34%, #ffffff 0%, #dfe7ef 70%)',
      wane: 'linear-gradient(90deg, #f4f7fb 0 50%, #191e28 50% 100%)',
    };
    const lightDir = conf.lightDir || '太阳光从左侧来';
    return (
      frameTag(ctx.n, ctx.dur, ctx.trans) +
      (conf.kicker ? `    <div class="kicker">${S(conf.kicker)}</div>\n` : '') +
      (conf.eyebrow ? `    <div class="eyebrow anim">${S(conf.eyebrow)}</div>\n` : '') +
      `    <h1 class="title anim" style="font-size:${conf.titleSize || 88}px">${S(conf.title)}</h1>
    ${conf.sub ? `<p class="sub anim mt-5">${S(conf.sub)}</p>` : ''}
    <div class="flex items-center justify-center anim" style="gap:58px; margin-top:60px">
${phases
        .map(
          (p, i) => `      <div class="a-floaty text-center" style="animation-delay:${i * 0.35}s">
        <div class="relative flex items-center justify-center w-[216px] h-[216px] rounded-[var(--radius)]" style="background:var(--panel); border:1px solid var(--panel-border)">
          <div class="rounded-full" style="width:${conf.size || 118}px;height:${conf.size || 118}px; background:${faces[p.mode]}; box-shadow:0 0 26px var(--panel-border)"></div>
        </div>
        <p class="mt-3 font-bold" style="font-size:29px; color:var(--accent)">${S(p.name)}</p>
        <p class="sub" style="font-size:17px; margin-top:2px">${S(p.note)}</p>
      </div>`
        )
        .join('\n')}
    </div>
    ${conf.footnote ? `<p class="sub anim mt-7" style="font-size:19px; opacity:.5">${conf.lightDir ? '☀ ' + S(lightDir) + ' · ' : ''}${S(conf.footnote)}</p>` : ''}
` +
      frameEnd
    );
  },
};
