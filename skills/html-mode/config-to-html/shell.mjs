// ============================================================
// shell.mjs — 播放器壳 (head / 公共 CSS / 播放器 JS)
// 产出页面骨架, 帧内容与 META/seed 由生成器通过占位符注入。
// ============================================================

export function renderShell({ title, tokens, fontUrl, seed = 0, lang = 'zh-CN', audio = {}, stageW = 1920, stageH = 1080 }) {
  // seed 由 build 通过 __SEED__ 占位替换写入页面；audio 通过 __AUDIO__ 占位替换。
  void seed; void audio;
  const cssVars = Object.entries(tokens)
    .map(([k, v]) => `    ${k}:${v};`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<script src="https://cdn.tailwindcss.com"></script>
<link href="${fontUrl}" rel="stylesheet">
<style>
  :root {
${cssVars}
  }
  * { box-sizing:border-box; }
  html,body { margin:0; padding:0; background:#000; overflow:hidden; }
  body {
    font-family:var(--font);
    color:var(--text);
    -webkit-font-smoothing:antialiased;
    display:flex; align-items:flex-start; justify-content:center;
    min-height:100vh;
    background:radial-gradient(1200px 700px at 50% 40%, var(--bg-glow) 0%, var(--bg) 70%);
  }
  #stage { width:${stageW}px; height:${stageH}px; position:relative; flex:none; overflow:hidden; background:var(--bg); transform-origin:top center; }

  /* ---------- 帧 ---------- */
  .frame {
    position:absolute; inset:0;
    display:flex; flex-direction:column; align-items:center; justify-content:center;
    padding:110px 140px;
    opacity:0; visibility:hidden; transition:opacity .55s ease, visibility .55s;
    pointer-events:none;
  }
  .frame.active { opacity:1; visibility:visible; pointer-events:auto; }

  /* 动画仅在所属帧激活时运行 (非激活帧内全部暂停, 避免背景帧空转) */
  .frame * { animation-play-state: paused; }
  .frame.active * { animation-play-state: running; }

  .eyebrow {
    font-family:var(--font-deco);
    font-size:30px; letter-spacing:.35em; color:var(--accent);
    text-shadow:0 0 24px rgba(var(--accent-rgb),.45);
    margin-bottom:34px; text-align:center;
  }
  .title {
    font-weight:900; line-height:1.16; letter-spacing:.01em; text-align:center;
    font-size:112px; margin:0;
    text-shadow:0 6px 60px rgba(0,0,0,.6);
  }
  .hl { color:var(--accent); text-shadow:0 0 50px rgba(var(--accent-rgb),.5); }
  .sub { font-size:27px; color:var(--muted); text-align:center; line-height:1.8; }
  .kicker {
    position:absolute; top:44px; left:52px;
    font-size:13px; letter-spacing:.3em; color:var(--muted);
    font-weight:700;
  }

  /* ---------- 帧内元素进场动画 (stagger) ----------
     帧激活时, 带 .anim 的元素依次上滑淡入, 不再整页硬切;
     延迟由播放器按元素顺序写入 --in-delay。 */
  .frame .anim {
    opacity:0;
    transform:translateY(44px);
    transition:opacity .8s var(--in-delay, 0s) cubic-bezier(.22,.61,.36,1),
               transform .8s var(--in-delay, 0s) cubic-bezier(.22,.61,.36,1);
    will-change:opacity, transform;
  }
  .frame.active .anim { opacity:1; transform:translateY(0); }

  /* ---------- 星体 ---------- */
  .sun {
    border-radius:50%;
    background:var(--sun-face);
    box-shadow:0 0 130px rgba(var(--accent-rgb),.6), inset -46px -34px 130px rgba(180,50,18,.38), inset 26px 18px 70px rgba(255,240,200,.25);
  }
  .glowHalo { border-radius:50%; background:radial-gradient(circle, rgba(var(--accent-rgb),.5) 0%, rgba(var(--accent-rgb),.18) 46%, transparent 72%); filter:blur(26px); }

  /* ---------- 动画关键帧 (全局, 组件直接引用 .a-*) ---------- */
  @keyframes pulse  { 0%,100%{transform:scale(1)} 50%{transform:scale(1.045)} }
  @keyframes glow   { 0%,100%{opacity:.45} 50%{opacity:.95} }
  @keyframes floaty { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-16px)} }
  @keyframes arrowPulse { 0%,100%{transform:translateX(0);opacity:.35} 60%{transform:translateX(30px);opacity:1} }
  @keyframes contra { 0%{transform:scale(1);opacity:.9} 78%{transform:scale(.1);opacity:.15} 100%{transform:scale(.1);opacity:0} }
  @keyframes coregrow { 0%{transform:scale(.3);opacity:0} 22%{transform:scale(.5);opacity:1} 42%,100%{transform:scale(1);opacity:1} }
  @keyframes attract { 0%{transform:translate(0,0) scale(1);opacity:1} 75%{opacity:1} 100%{transform:translate(var(--dx),var(--dy)) scale(.55);opacity:0} }
  @keyframes dashmove { to { stroke-dashoffset:-900; } }
  @keyframes spin360  { to { transform:rotate(360deg); } }
  @keyframes meltA { 0%,40%{opacity:1;transform:scale(1) rotate(0)} 50%,100%{opacity:0;transform:scale(.4) rotate(18deg)} }
  @keyframes meltB { 0%,52%{opacity:0;transform:scale(.2)} 62%,100%{opacity:1;transform:scale(1)} }
  @keyframes ctaPulse { 0%,100%{box-shadow:0 0 0 0 rgba(var(--accent-rgb),.5)} 55%{box-shadow:0 0 0 22px rgba(var(--accent-rgb),0)} }
  @keyframes twinkle { 0%,100%{opacity:.18} 50%{opacity:.95} }
  @keyframes bobdot  { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-7px) scale(1.06)} }

  .a-pulse   { animation:pulse 4.2s ease-in-out infinite; }
  .a-glow    { animation:glow 3.2s ease-in-out infinite; }
  .a-floaty  { animation:floaty 3.8s ease-in-out infinite; }
  .a-arrow   { animation:arrowPulse 1.7s ease-in-out infinite; }
  .a-ring    { animation:contra 2.9s cubic-bezier(.5,0,.72,.38) infinite; }
  .a-core    { animation:coregrow 3s ease-out infinite; }
  .a-attract { animation:attract 2.5s ease-in infinite; }
  .a-flow    { animation:dashmove 3.2s linear infinite; }
  .a-arc     { animation:spin360 9s linear infinite; }
  .a-arc2    { animation:spin360 9s linear infinite reverse; }
  .a-meltA   { animation:meltA 3.1s ease-in-out infinite; }
  .a-meltB   { animation:meltB 3.1s ease-in-out infinite; }
  .a-ctapulse{ animation:ctaPulse 1.9s ease-out infinite; }

  /* ---------- 星空 ---------- */
  .star { position:absolute; border-radius:50%; background:#fff; }

  /* ---------- 控件 ---------- */
  #progress { position:absolute; top:0; left:0; height:4px; background:var(--accent); box-shadow:0 0 12px var(--accent); width:0%; z-index:60; }
  .controls {
    position:absolute; right:34px; bottom:30px; z-index:60;
    display:flex; align-items:center; gap:14px;
    padding:12px 18px; border-radius:999px;
    background:rgba(255,255,255,.055); backdrop-filter:blur(10px);
    border:1px solid rgba(255,255,255,.12);
  }
  .ctl-btn { background:none; border:none; color:var(--text); font-size:17px; cursor:pointer; opacity:.72; padding:0 2px; }
  .ctl-btn:hover { opacity:1; }
  .dot { width:7px; height:7px; border-radius:50%; background:rgba(255,255,255,.26); transition:.3s; }
  .dot.on { background:var(--accent); box-shadow:0 0 9px var(--accent); }
  .counter { font-size:12px; letter-spacing:.14em; color:var(--muted); font-weight:700; }
  .hint {
    position:absolute; left:38px; bottom:36px; z-index:60;
    font-size:13px; letter-spacing:.18em; color:rgba(var(--text-rgb),.4);
  }
</style>
</head>
<body>

<div id="stage">
  <div id="progress"></div>

<!--__FRAMES__-->

  <!-- 控件 -->
  <div class="hint">自动播放中 · 点击画面或 ← → 切换</div>
  <div id="ctrls" class="controls">
    <button class="ctl-btn" id="prev" title="上一帧">◀</button>
    <button class="ctl-btn" id="play" title="播放/暂停">⏸</button>
    <button class="ctl-btn" id="next" title="下一帧">▶</button>
    <button class="ctl-btn" id="fs" title="全屏">⛶</button>
    <div class="flex items-center" style="gap:7px" id="dots"></div>
    <span class="counter" id="counter">01 / 08</span>
  </div>
</div>

<!--__META__-->

<script>
(function () {
  'use strict';

  /* 确定性随机(让星空每次加载都一样) */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var stage = document.getElementById('stage');
  /* 音效: 帧切换点击声 + 可选背景音乐。用 WebAudio 合成音效(无需外部文件),
     背景音乐读 config.audio.music(相对项目路径的音频文件)。 */
  var AUDIO = __AUDIO__;
  var actx = null, musicEl = null, musicOn = false, muted = false;
  function ensureAudio() {
    if (!AUDIO || AUDIO.muted) return null;
    if (!actx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  /* 一次短促的“咔哒/推进”声, 用于换帧 */
  function blip(freq, dur) {
    if (muted) return;
    var ac = ensureAudio();
    if (!ac) return;
    var t = ac.currentTime;
    var osc = ac.createOscillator();
    var gain = ac.createGain();
    osc.type = AUDIO.tone || 'sine';
    osc.frequency.setValueAtTime(freq || 620, t);
    osc.frequency.exponentialRampToValueAtTime((freq || 620) * 0.55, t + (dur || 0.14));
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime((AUDIO.volume == null ? 0.05 : AUDIO.volume), t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.14));
    osc.connect(gain); gain.connect(ac.destination);
    osc.start(t); osc.stop(t + (dur || 0.14) + 0.02);
  }
  var musicTried = false;
  function startMusic() {
    if (!AUDIO || !AUDIO.music || musicOn) return;
    var ac = ensureAudio();
    if (!ac) return;
    if (!musicEl) {
      musicEl = new Audio(AUDIO.music);
      musicEl.loop = AUDIO.musicLoop !== false;
      musicEl.volume = AUDIO.musicVolume == null ? 0.18 : AUDIO.musicVolume;
      musicEl.muted = muted;
    }
    /* 自动播放可能被浏览器拦截: 只有 play() 真的成功才算开始, 否则留待下次手势重试
       (否则 musicOn 一旦置真就再也不会尝试, 页面永远没有声音)。 */
    var play = musicEl.play();
    if (play && play.then) {
      play.then(function () { musicOn = true; }).catch(function () { musicOn = false; });
    } else {
      musicOn = true;
    }
    musicTried = true;
  }
  /* 浏览器要求用户手势后才允许出声: 首次点击/按键时解锁并起背景音乐 */
  function unlockAudio() {
    ensureAudio();
    startMusic();
    if (musicOn) {
      document.removeEventListener('pointerdown', unlockAudio);
      document.removeEventListener('keydown', unlockAudio);
    }
  }
  document.addEventListener('pointerdown', unlockAudio);
  document.addEventListener('keydown', unlockAudio);
  var SEED = __SEED__;

  /* 星空 */
  (function buildStars() {
    var rng = mulberry32(SEED);
    var i, n = 150, s, el, layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:0;';
    for (i = 0; i < n; i++) {
      el = document.createElement('div');
      el.className = 'star';
      s = (0.8 + rng() * 1.9).toFixed(1);
      el.style.cssText =
        'left:' + (rng() * ${stageW}).toFixed(0) + 'px;' +
        'top:' + (rng() * ${stageH}).toFixed(0) + 'px;' +
        'width:' + s + 'px;height:' + s + 'px;' +
        'opacity:' + (0.25 + rng() * 0.6).toFixed(2) + ';' +
        'animation:twinkle ' + (2.2 + rng() * 2.6).toFixed(2) + 's ease-in-out ' + (rng() * 3).toFixed(2) + 's infinite;';
      layer.appendChild(el);
    }
    stage.insertBefore(layer, stage.firstChild);
  })();

  /* 八向引力箭头 (存在于 #arrows 时才构建) */
  (function buildArrows() {
    var c = document.getElementById('arrows');
    if (!c) return;
    var cx = c.offsetWidth / 2, cy = c.offsetHeight / 2;
    var R = Math.max(140, Math.min(cx, cy) - 90);
    var i, ang, wrap, inner;
    var arrowSVG =
      '<svg width="150" height="34" viewBox="0 0 150 34" fill="none">' +
      '<line x1="0" y1="17" x2="115" y2="17" stroke="var(--accent)" stroke-width="5" stroke-linecap="round" opacity=".9"/>' +
      '<path d="M115 17 L86 5 M115 17 L86 29" stroke="var(--accent)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>';
    for (i = 0; i < 8; i++) {
      ang = (i * 45) * Math.PI / 180;
      wrap = document.createElement('div');
      wrap.className = 'arrow-wrap';
      wrap.style.cssText =
        'position:absolute;left:' + (cx + R * Math.cos(ang)).toFixed(0) + 'px;' +
        'top:' + (cy + R * Math.sin(ang)).toFixed(0) + 'px;' +
        'margin:-17px 0 0 -75px;' +
        'transform:rotate(' + (i * 45 + 180) + 'deg);'; /* 箭头尖端指向圆心(本地 +X 朝内) */
      inner = document.createElement('div');
      inner.className = 'a-arrow';
      inner.style.animationDelay = (i * 0.16).toFixed(2) + 's';
      inner.innerHTML = arrowSVG;
      wrap.appendChild(inner);
      c.appendChild(wrap);
    }
  })();

  /* 播放控制 */
  var frames = Array.prototype.slice.call(document.querySelectorAll('.frame'));
  var total = frames.length;
  var counter = document.getElementById('counter');
  var playBtn = document.getElementById('play');
  var progress = document.getElementById('progress');
  var prevBtn = document.getElementById('prev');
  var nextBtn = document.getElementById('next');
  var dotsBox = document.getElementById('dots');
  var i = 0, playing = true, frameStart = 0, timer = null, KEYS = true;

  var dots = [];
  for (var d = 0; d < total; d++) {
    var dot = document.createElement('span');
    dot.className = 'dot';
    dotsBox.appendChild(dot);
    dots.push(dot);
  }

  function dur() { return Number(frames[i].dataset.duration) || 3000; }

  function show(n) {
    i = (n + total) % total;
    frames.forEach(function (f, k) { f.classList.toggle('active', k === i); });
    /* stagger: 按文档序给本帧 .anim 元素依次加深延迟 */
    var inEls = frames[i].querySelectorAll('.anim');
    for (var k = 0; k < inEls.length; k++) inEls[k].style.setProperty('--in-delay', (k * 0.13).toFixed(2) + 's');
    counter.textContent = String(i + 1).padStart(2, '0') + ' / ' + String(total).padStart(2, '0');
    dots.forEach(function (d, k) { d.classList.toggle('on', k === i); });
    /* 数字兜底: 帧激活后若 [data-count] 仍是占位 0(动画被节流/未跑), 直接落最终值;
       页面自己的计数动画正常时早已改写文本, 这里不会覆盖。 */
    var counts = frames[i].querySelectorAll('[data-count]');
    for (var c = 0; c < counts.length; c++) {
      (function (el) {
        var target = parseFloat(el.getAttribute('data-count'));
        if (isNaN(target)) return;
        var dec = parseInt(el.getAttribute('data-dec') || '0', 10);
        var suf = el.getAttribute('data-suffix') || '';
        var finalText = (dec > 0 ? target.toFixed(dec) : String(Math.round(target))) + suf;
        /* rAF 在后台 / 嵌入 iframe 会被节流, 页面自己的计数动画可能停在 0 或
           中间值; 在动画应收尾之后多次落最终值(页面动画已结束时不会再有覆盖)。 */
        setTimeout(function () { el.textContent = finalText; }, 1500);
        setTimeout(function () { el.textContent = finalText; }, 3200);
      })(counts[c]);
    }
    if (AUDIO && !AUDIO.muted && AUDIO.sfx !== false) {
      /* 每帧音高略有区别, 避免机械重复 */
      blip(560 + (i % 5) * 40, 0.12);
    }
    if (AUDIO && !AUDIO.muted && AUDIO.music && !musicOn) startMusic();
    frameStart = performance.now();
    if (playing) schedule();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(function () { show(i + 1); }, dur());
  }

  function tick(now) {
    var pct = Math.min(1, (now - frameStart) / dur()) * 100;
    progress.style.width = pct + '%';
    requestAnimationFrame(tick);
  }

  prevBtn.onclick = function (e) { e.stopPropagation(); show(i - 1); };
  nextBtn.onclick = function (e) { e.stopPropagation(); show(i + 1); };

  /* 全屏: 铺满屏幕, 16:9 等比不裁切 */
  var fsBtn = document.getElementById('fs');
  function inFs() { return document.fullscreenElement || document.webkitFullscreenElement; }
  fsBtn.onclick = function (e) {
    e.stopPropagation();
    var el = document.documentElement;
    if (inFs()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
    else { (el.requestFullscreen || el.webkitRequestFullscreen).call(el); }
  };
  document.addEventListener('fullscreenchange', function () {
    fsBtn.title = inFs() ? '退出全屏' : '全屏';
    fsBtn.textContent = inFs() ? '⤢' : '⛶';
  });
  playBtn.onclick = function (e) {
    e.stopPropagation();
    playing = !playing;
    playBtn.textContent = playing ? '⏸' : '▶';
    if (playing) { frameStart = performance.now(); schedule(); } else { clearTimeout(timer); }
  };

  document.addEventListener('keydown', function (e) {
    if (!KEYS) return;
    var k = e.key;
    if (k === 'ArrowRight') show(i + 1);
    else if (k === 'ArrowLeft') show(i - 1);
    else if (k === ' ') { e.preventDefault(); playBtn.click(); }
  });

  stage.addEventListener('click', function (e) {
    if (e.target.closest('#ctrls')) return;
    show(i + 1);
  });

  /* 适配窗口 */
  function fit() {
    var s = Math.min(window.innerWidth / ${stageW}, window.innerHeight / ${stageH});
    stage.style.transform = 'scale(' + s + ')';
  }
  window.addEventListener('resize', fit);

  /* 可选: ?f=N 直接定格到指定帧并暂停 (供截图/渲染管线使用) */
  var qf = parseInt(new URLSearchParams(location.search).get('f') || '', 10);
  if (!isNaN(qf) && qf >= 1 && qf <= total) {
    playing = false;
    playBtn.textContent = '▶';
    show(qf - 1);
  } else {
    show(0);
  }
  /* 可选: ?clean=1 隐藏播放控件/进度条/提示 (视频渲染用) */
  if (/[?&]clean=1/.test(location.search)) {
    progress.style.display = 'none';
    document.querySelector('.controls').style.display = 'none';
    document.querySelector('.hint').style.display = 'none';
  }
  /* 供宿主(Studio 预览)控制: 通过 postMessage 播放/暂停/跳帧, 并回报当前帧.
     消息形如 { hf: "cmd", type: "play"|"pause"|"toggle"|"goto"|"ready", index?: 1-based } */
  function announce() {
    try {
      parent.postMessage({ hf: "state", index: i + 1, total: total, playing: playing, muted: !!muted }, "*");
    } catch (e) {}
  }
  /* 控制入口: 宿主调用这些函数即可, 不依赖事件桥. flush 后回报状态. */
  window.__hf = {
    goto: function (n) { playing = false; playBtn.textContent = '▶'; clearTimeout(timer); show((n || 1) - 1); announce(); },
    play: function () { if (!playing) { playing = true; playBtn.textContent = '⏸'; frameStart = performance.now(); schedule(); } announce(); },
    pause: function () { if (playing) { playing = false; playBtn.textContent = '▶'; clearTimeout(timer); } announce(); },
    toggle: function () { playBtn.click(); announce(); },
    state: function () { return { index: i + 1, total: total, playing: playing, muted: !!muted }; },
    setMuted: function (m) {
      muted = !!m;
      if (musicEl) musicEl.muted = muted;
      if (actx && actx.state === 'running' && muted) { /* let blips be silenced via gain? keep simple: skip */ }
      announce();
    },
    isMuted: function () { return !!muted; }
  };
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.hf !== "cmd") return;
    if (d.type === 'goto') window.__hf.goto(d.index);
    else if (d.type === 'play') window.__hf.play();
    else if (d.type === 'pause') window.__hf.pause();
    else if (d.type === 'toggle') window.__hf.toggle();
    else if (d.type === 'mute') window.__hf.setMuted(true);
    else if (d.type === 'unmute') window.__hf.setMuted(false);
    announce();
  });

  fit();
  announce();
  requestAnimationFrame(tick);
})();
</script>
</body>
</html>
`;
}