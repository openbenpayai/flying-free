// ============================================================
// themes.mjs — 主题 token 系统
// 每个主题 = 一组设计 token。生成器会把 hex 颜色自动导出为
// --xxx-rgb 三元组，供组件用 rgba(var(--accent-rgb), .5) 之类的写法。
// ============================================================

export const THEMES = {
  'dark-cinema': {
    label: '深空电影感',
    bg: '#04060d',
    bgGlow: '#0a0f1e',
    accent: '#ffb84d',
    accentDeep: '#ff7a3d',
    text: '#f7f1e4',
    panel: 'rgba(255,255,255,.045)',
    panelBorder: 'rgba(255,255,255,.1)',
    ground: '#241505',
    ctaText: '#3a1f00',
    radius: '36px',
    displayFont: 'Noto Sans SC',
    decoFont: 'ZCOOL KuaiLe',
    sunFace:
      'radial-gradient(circle at 36% 34%, #fffbe6 0%, #ffe28a 22%, #ffb347 44%, #ff8c2e 62%, #f2622a 78%, #c73a1d 100%)',
  },
  'paper-editorial': {
    label: '暖纸编辑风',
    bg: '#f5f1e6',
    bgGlow: '#ede4cf',
    accent: '#1b365d',
    accentDeep: '#0f243f',
    text: '#26241e',
    panel: 'rgba(27,54,93,.05)',
    panelBorder: 'rgba(27,54,93,.16)',
    ground: '#e0d6bd',
    ctaText: '#ffffff',
    radius: '10px',
    displayFont: 'Noto Serif SC',
    decoFont: 'Ma Shan Zheng',
    sunFace:
      'radial-gradient(circle at 36% 34%, #ffffff 0%, #fdf7e3 22%, #f4e3b2 44%, #e5c577 62%, #c79a3b 78%, #8c6a1f 100%)',
  },
  'neon-synth': {
    label: '赛博霓虹',
    bg: '#0c0518',
    bgGlow: '#180b33',
    accent: '#22e6ff',
    accentDeep: '#7a5cff',
    text: '#f4f6ff',
    panel: 'rgba(122,92,255,.08)',
    panelBorder: 'rgba(34,230,255,.28)',
    ground: '#21103f',
    ctaText: '#04121a',
    radius: '20px',
    displayFont: 'Noto Sans SC',
    decoFont: 'ZCOOL KuaiLe',
    sunFace:
      'radial-gradient(circle at 36% 34%, #eafcff 0%, #9ff4ff 22%, #44d9f2 44%, #1f9cd4 62%, #7a5cff 78%, #311b7a 100%)',
  },
  'pastel-kids': {
    label: '粉彩启蒙',
    bg: '#fff7f2',
    bgGlow: '#ffe8dc',
    accent: '#ff7ba9',
    accentDeep: '#ff5c8a',
    text: '#4a3b42',
    panel: 'rgba(255,123,169,.08)',
    panelBorder: 'rgba(255,123,169,.2)',
    ground: '#ffe4d4',
    ctaText: '#ffffff',
    radius: '999px',
    displayFont: 'Noto Sans SC',
    decoFont: 'ZCOOL KuaiLe',
    sunFace:
      'radial-gradient(circle at 36% 34%, #fff6fa 0%, #ffd6e8 22%, #ffa8cc 44%, #ff7ba9 62%, #f0558a 78%, #c23462 100%)',
  },
  'minimal-light': {
    label: '极简米白',
    bg: '#faf9f6',
    bgGlow: '#f0eee8',
    accent: '#ff4d00',
    accentDeep: '#c93a00',
    text: '#191917',
    panel: 'rgba(0,0,0,.035)',
    panelBorder: 'rgba(0,0,0,.1)',
    ground: '#e6e3da',
    ctaText: '#ffffff',
    radius: '4px',
    displayFont: 'Noto Sans SC',
    decoFont: null,
    sunFace:
      'radial-gradient(circle at 36% 34%, #ffffff 0%, #ffe9d6 22%, #ffb380 44%, #ff7a3d 62%, #e34b12 78%, #9c2c04 100%)',
  },
};

export const DEFAULT_THEME = 'dark-cinema';

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

// 主题可以是: 预设名 / { extends, ...覆盖 } / 全量对象
export function resolveTheme(theme) {
  const spec =
    typeof theme === 'string'
      ? { extends: theme }
      : theme && theme.extends
        ? { ...(THEMES[theme.extends] || THEMES[DEFAULT_THEME]), ...theme }
        : theme;
  const base =
    spec && spec.extends ? THEMES[spec.extends] : null;
  const t = { ...(base || THEMES[DEFAULT_THEME]), ...(spec || {}) };

  const tokens = {
    '--bg': t.bg,
    '--bg-glow': t.bgGlow,
    '--accent': t.accent,
    '--accent-deep': t.accentDeep,
    '--text': t.text,
    '--panel': t.panel,
    '--panel-border': t.panelBorder,
    '--ground': t.ground,
    '--cta-text': t.ctaText,
    '--radius': t.radius,
    '--sun-face': t.sunFace,
  };
  for (const k of ['accent', 'accentDeep', 'text']) {
    const c = t[k];
    if (/^#/.test(c)) tokens[`--${k}-rgb`] = hexToRgb(c);
    else tokens[`--${k}-rgb`] = c;
  }
  tokens['--muted'] = `rgba(var(--text-rgb),.55)`;
  tokens['--font'] =
    `'${t.displayFont}',-apple-system,'PingFang SC','Microsoft YaHei',sans-serif`;
  tokens['--font-deco'] = t.decoFont
    ? `'${t.decoFont}','${t.displayFont}',sans-serif`
    : `'${t.displayFont}',sans-serif`;

  // Google Fonts 链接
  let url = `https://fonts.googleapis.com/css2?family=${t.displayFont.replace(/ /g, '+')}:wght@400;700;900&display=swap`;
  if (t.decoFont) url += `&family=${t.decoFont.replace(/ /g, '+')}&display=swap`;

  return { tokens, label: t.label, fontUrl: url };
}

export function explodeThemeValue() {} // (reserved)