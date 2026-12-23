/**
 * 作品播放运行时（注入到作品 HTML：Viewer iframe 预览、下载的独立 HTML）。
 *
 * 作用：
 * - 把页面的 `window.__ff` 播放协议（mode / durationMs / scenes / seek / goToScene / reset / capabilities）
 *   整理成统一结构，通过受控的 postMessage 上报给 Viewer（作品页的 iframe 是 sandbox，父页面无法直接读）；
 * - 接收 Viewer 的 seek / goToScene / reset 消息，用页面的 seek 或 Web Animations API 定位画面
 *   （与导出渲染器 `src/render/chrome.ts` 同一套定位规则）；
 * - 独立打开（下载后的 HTML，不在 iframe、也不在导出渲染环境）时，注入一条轻量的播放 / 翻页控制栏，
 *   让作品离开 Viewer 也能播放、翻页与重置。
 *
 * 视频导出 / 自检的 Chrome 渲染环境由渲染器注入 `window.__FF_RENDER__ = true`（见 chrome.ts），
 * 此时运行时不挂任何 DOM、不启动播放，保证成片画面干净、确定性不受影响。
 */

export const PLAYER_RUNTIME_FLAG = "data-ff-player";

export const PLAYER_RUNTIME = `(function () {
  "use strict";
  if (window.__FF_RENDER__ || navigator.webdriver === true) return;
  if (window.__ffPlayerLoaded) return;
  window.__ffPlayerLoaded = true;

  var EMBEDDED = !!(window.parent && window.parent !== window);
  var ff = window.__ff || (window.__ff = {});
  var state = {
    mode: "timeline",
    durationMs: 0,
    scenes: [],
    capabilities: { timeline: false, pages: false, interactive: false, reset: false },
    hasAudio: false,
    time: 0,
    playing: false,
    rate: 1,
    loop: false,
    volume: 1,
    muted: false,
    sceneIndex: 0
  };
  var audioState = { key: "", tracks: [] };

  function pickNum() {
    for (var i = 0; i < arguments.length; i += 1) {
      var value = arguments[i];
      if (typeof value === "number" && isFinite(value)) return value;
    }
    return NaN;
  }

  function readScenes() {
    var meta = ff.meta || {};
    var raw = Array.isArray(ff.scenes) ? ff.scenes : (Array.isArray(meta.scenes) ? meta.scenes : null);
    if (!raw) return [];
    var out = [];
    for (var i = 0; i < raw.length; i += 1) {
      var item = raw[i];
      if (!item || typeof item !== "object") continue;
      var start = pickNum(item.startMs, item.start, item.from);
      var end = pickNum(item.endMs, item.end, item.to);
      // 分页演示的 scenes 可以只写 { id, name }：没有时间的用序号占位
      if (isNaN(start)) start = i;
      if (isNaN(end)) end = start;
      if (end < start) end = start;
      var name = "";
      if (typeof item.name === "string" && item.name) name = item.name;
      else if (typeof item.title === "string" && item.title) name = item.title;
      else name = "第 " + (i + 1) + " 幕";
      var id = item.id !== undefined && item.id !== null ? String(item.id) : "scene-" + (i + 1);
      var preview = pickNum(item.previewAtMs, item.previewMs, item.previewAt);
      if (isNaN(preview)) preview = start + Math.min(500, Math.max(0, end - start) * 0.3);
      if (preview < start) preview = start;
      if (preview > end) preview = end;
      out.push({ id: id, name: name, startMs: start, endMs: end, previewAtMs: preview });
    }
    out.sort(function (a, b) { return a.startMs - b.startMs; });
    return out;
  }

  function animationEnd() {
    var end = 0;
    var list = document.getAnimations ? document.getAnimations() : [];
    for (var i = 0; i < list.length; i += 1) {
      try {
        var timing = list[i].effect && list[i].effect.getComputedTiming();
        if (timing && isFinite(timing.endTime) && timing.endTime > end) end = timing.endTime;
      } catch (error) {}
    }
    return end;
  }

  function readDuration(scenes) {
    var meta = ff.meta || {};
    var declared = pickNum(meta.durationMs, ff.durationMs);
    if (!isNaN(declared) && declared > 0) return declared;
    var attr = 0;
    try {
      attr = Number(
        (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.durationMs) ||
        (document.body && document.body.dataset && document.body.dataset.durationMs) ||
        0
      );
    } catch (error) { attr = 0; }
    if (isFinite(attr) && attr > 0) return attr;
    var last = 0;
    for (var i = 0; i < scenes.length; i += 1) if (scenes[i].endMs > last) last = scenes[i].endMs;
    if (last > 0) return last;
    return animationEnd();
  }

  function refresh() {
    var scenes = readScenes();
    var meta = ff.meta || {};
    var capsRaw = ff.capabilities && typeof ff.capabilities === "object" ? ff.capabilities : {};
    var duration = readDuration(scenes);
    var hasSeek = typeof ff.seek === "function" || typeof ff.renderAt === "function";
    var animEnd = animationEnd();
    var hasTimeline = hasSeek || duration > 0 || animEnd > 0;
    var rawMode = typeof ff.mode === "string" ? ff.mode : (typeof meta.mode === "string" ? meta.mode : "");
    var mode;
    if (rawMode === "timeline" || rawMode === "pages" || rawMode === "interactive") mode = rawMode;
    else if (hasTimeline) mode = "timeline";
    else if (scenes.length > 0 && typeof ff.goToScene === "function") mode = "pages";
    else mode = "interactive";
    var pages = mode === "pages";
    var interactive = capsRaw.interactive === true || mode === "interactive";
    var timeline = !pages && (hasSeek || duration > 0 || animEnd > 0);
    var audio = meta.audio && typeof meta.audio === "object" ? meta.audio : null;
    state.mode = mode;
    state.scenes = scenes;
    state.durationMs = pages ? 0 : (duration > 0 ? duration : 0);
    state.capabilities = {
      timeline: timeline,
      pages: pages,
      interactive: interactive,
      reset: typeof ff.reset === "function"
    };
    state.hasAudio = !!(
      audio &&
      (
        (Array.isArray(audio.voice) && audio.voice.length > 0) ||
        !!audio.music ||
        (Array.isArray(audio.sounds) && audio.sounds.length > 0)
      )
    );
    if (mode === "timeline" && state.durationMs === 0 && animEnd > 0) state.durationMs = animEnd;
    syncAudioLibrary(audio);
  }

  function protocol() {
    return {
      version: 2,
      mode: state.mode,
      durationMs: state.durationMs,
      scenes: state.scenes,
      capabilities: state.capabilities,
      hasAudio: state.hasAudio
    };
  }

  /** 与导出渲染器相同的定位规则：自定义 seek 优先，否则用 Web Animations API 拨播放头。 */
  function seekAnimations(ms) {
    var list = document.getAnimations ? document.getAnimations() : [];
    for (var i = 0; i < list.length; i += 1) {
      try {
        var animation = list[i];
        if (typeof animation.__ffBase !== "number") {
          animation.pause();
          animation.__ffBase = typeof animation.currentTime === "number" ? animation.currentTime : 0;
          animation.__ffSeenAt = ms;
        }
        animation.pause();
        animation.currentTime = animation.__ffBase + (ms - animation.__ffSeenAt);
      } catch (error) {}
    }
    try { void document.documentElement.offsetHeight; } catch (error) {}
  }

  function applyTime(ms, options) {
    var clamped = Math.max(0, ms);
    if (state.durationMs > 0 && clamped > state.durationMs) clamped = state.durationMs;
    state.time = clamped;
    var forceAudio = !!(options && options.forceAudio);
    var custom = ff.seek || ff.renderAt;
    if (typeof custom === "function") {
      try {
        custom(clamped);
        syncAudio(clamped, forceAudio);
        return;
      } catch (error) {}
    }
    seekAnimations(clamped);
    syncAudio(clamped, forceAudio);
  }

  /* ───────── 音频：旁白 / 配乐 / 音效跟随同一条页面时间轴 ───────── */

  function finite(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function dbGain(db, fallback) {
    return Math.pow(10, finite(db, fallback) / 20);
  }

  function audioSpecs(audio) {
    if (!audio || typeof audio !== "object") return [];
    var list = [];
    var voices = Array.isArray(audio.voice) ? audio.voice : [];
    for (var i = 0; i < voices.length; i += 1) {
      var voice = voices[i];
      if (!voice || typeof voice.path !== "string" || !voice.path) continue;
      list.push({
        kind: "voice",
        path: voice.path,
        startMs: Math.max(0, finite(voice.startMs, 0)),
        durationMs: finite(voice.durationMs, NaN),
        gainDb: finite(voice.gainDb, 0),
        fadeInMs: Math.max(0, finite(voice.fadeInMs, 0)),
        fadeOutMs: Math.max(0, finite(voice.fadeOutMs, 0))
      });
    }
    if (audio.music && typeof audio.music.path === "string" && audio.music.path) {
      list.push({
        kind: "music",
        path: audio.music.path,
        startMs: 0,
        durationMs: state.durationMs,
        gainDb: finite(audio.music.gainDb, -18),
        duckDb: finite(audio.music.duckDb, NaN),
        fadeInMs: Math.max(0, finite(audio.music.fadeInMs, 0)),
        fadeOutMs: Math.max(0, finite(audio.music.fadeOutMs, 0))
      });
    }
    var sounds = Array.isArray(audio.sounds) ? audio.sounds : [];
    for (var j = 0; j < sounds.length; j += 1) {
      var sound = sounds[j];
      if (!sound || typeof sound.path !== "string" || !sound.path) continue;
      list.push({
        kind: "sound",
        path: sound.path,
        startMs: Math.max(0, finite(sound.startMs, 0)),
        durationMs: finite(sound.durationMs, NaN),
        gainDb: finite(sound.gainDb, 0),
        fadeInMs: Math.max(0, finite(sound.fadeInMs, 0)),
        fadeOutMs: Math.max(0, finite(sound.fadeOutMs, 0))
      });
    }
    return list;
  }

  function pauseAudio() {
    for (var i = 0; i < audioState.tracks.length; i += 1) {
      try {
        if (!audioState.tracks[i].element.paused) audioState.tracks[i].element.pause();
      } catch (error) {}
    }
  }

  function syncAudioLibrary(audio) {
    if (typeof window.Audio !== "function") return;
    var key = "";
    try { key = JSON.stringify(audio || null); } catch (error) { key = ""; }
    if (key === audioState.key) return;
    pauseAudio();
    audioState.key = key;
    audioState.tracks = [];
    var specs = audioSpecs(audio);
    for (var i = 0; i < specs.length; i += 1) {
      var spec = specs[i];
      var element = new window.Audio();
      element.preload = "auto";
      element.src = spec.path;
      element.playbackRate = state.rate;
      element.muted = state.muted;
      element.volume = 0;
      (function (track) {
        var onReady = function () {
          if (!state.playing) return;
          syncOneAudio(track, state.time, true);
          playOneAudio(track);
        };
        track.element.addEventListener("loadedmetadata", onReady);
        track.element.addEventListener("canplay", onReady);
      })({ spec: spec, element: element });
      audioState.tracks.push({ spec: spec, element: element });
    }
  }

  function trackDurationMs(track) {
    if (track.spec.kind === "music") return Math.max(0, state.durationMs);
    var declared = track.spec.durationMs;
    if (typeof declared === "number" && isFinite(declared) && declared > 0) return declared;
    try {
      if (isFinite(track.element.duration) && track.element.duration > 0) return track.element.duration * 1000;
    } catch (error) {}
    return Math.max(0, state.durationMs - track.spec.startMs);
  }

  function envelopeAt(track, localMs, totalMs) {
    if (localMs < 0 || (totalMs > 0 && localMs >= totalMs)) return 0;
    var gain = 1;
    if (track.spec.fadeInMs > 0 && localMs < track.spec.fadeInMs) gain *= localMs / track.spec.fadeInMs;
    if (track.spec.fadeOutMs > 0 && totalMs > track.spec.fadeOutMs) {
      var fadeStartsAt = totalMs - track.spec.fadeOutMs;
      if (localMs > fadeStartsAt) gain *= Math.max(0, (totalMs - localMs) / track.spec.fadeOutMs);
    }
    return gain;
  }

  function voiceIsActive(ms) {
    for (var i = 0; i < audioState.tracks.length; i += 1) {
      var track = audioState.tracks[i];
      if (track.spec.kind !== "voice") continue;
      var duration = trackDurationMs(track);
      if (ms >= track.spec.startMs && ms < track.spec.startMs + duration) return true;
    }
    return false;
  }

  function updateTrackVolume(track) {
    var localMs = track.spec.kind === "music" ? state.time : state.time - track.spec.startMs;
    var totalMs = trackDurationMs(track);
    var gain = dbGain(track.spec.gainDb, 0) * envelopeAt(track, localMs, totalMs);
    if (
      track.spec.kind === "music" &&
      typeof track.spec.duckDb === "number" &&
      isFinite(track.spec.duckDb) &&
      track.spec.duckDb < 0 &&
      voiceIsActive(state.time)
    ) {
      gain *= dbGain(track.spec.duckDb, 0);
    }
    try {
      track.element.volume = clamp(gain * state.volume, 0, 1);
      track.element.muted = state.muted || state.volume <= 0;
      track.element.playbackRate = state.rate;
    } catch (error) {}
  }

  function playOneAudio(track) {
    if (!state.playing) return;
    try {
      if (track.element.paused) {
        var result = track.element.play();
        if (result && typeof result.catch === "function") result.catch(function () {});
      }
    } catch (error) {}
  }

  function syncOneAudio(track, ms, force) {
    var element = track.element;
    var localMs = ms - track.spec.startMs;
    var totalMs = trackDurationMs(track);
    var inRange = localMs >= 0 && (totalMs <= 0 || localMs < totalMs);
    if (!inRange) {
      try {
        if (!element.paused) element.pause();
        if (localMs < 0 && Math.abs(element.currentTime || 0) > 0.05) element.currentTime = 0;
      } catch (error) {}
      return;
    }
    try {
      var target = clamp(localMs / 1000, 0, totalMs > 0 ? Math.max(0, totalMs / 1000 - 0.001) : localMs / 1000);
      if (force || !isFinite(element.currentTime) || Math.abs((element.currentTime || 0) * 1000 - localMs) > 90) {
        element.currentTime = target;
      }
    } catch (error) {}
    updateTrackVolume(track);
    if (state.playing) playOneAudio(track);
    else {
      try { if (!element.paused) element.pause(); } catch (error) {}
    }
  }

  function syncAudio(ms, force) {
    for (var i = 0; i < audioState.tracks.length; i += 1) {
      syncOneAudio(audioState.tracks[i], ms, force);
    }
  }

  function setRate(value) {
    var next = clamp(finite(value, 1), 0.25, 4);
    state.rate = next;
    for (var i = 0; i < audioState.tracks.length; i += 1) {
      try { audioState.tracks[i].element.playbackRate = next; } catch (error) {}
    }
  }

  function setVolume(value) {
    state.volume = clamp(finite(value, 1), 0, 1);
    syncAudio(state.time, false);
  }

  function setMuted(value) {
    state.muted = !!value;
    syncAudio(state.time, false);
  }

  function sceneIndexAt(ms) {
    for (var i = 0; i < state.scenes.length; i += 1) {
      var scene = state.scenes[i];
      if (ms >= scene.startMs && ms < scene.endMs) return i;
    }
    return state.scenes.length > 0 && ms >= state.scenes[state.scenes.length - 1].startMs ? state.scenes.length - 1 : -1;
  }

  function goToScene(index) {
    var i = typeof index === "number" ? index : -1;
    if (i < 0 && typeof index === "string") {
      for (var j = 0; j < state.scenes.length; j += 1) {
        if (state.scenes[j].id === index || state.scenes[j].name === index) { i = j; break; }
      }
    }
    if (i < 0 || i >= state.scenes.length) return;
    var scene = state.scenes[i];
    state.sceneIndex = i;
    if (typeof ff.goToScene === "function") {
      try {
        ff.goToScene(scene.id, i);
        state.time = scene.previewAtMs;
        syncAudio(scene.previewAtMs, true);
        return;
      } catch (error) {}
    }
    if (state.mode !== "pages") applyTime(scene.previewAtMs, { forceAudio: true });
  }

  function reset() {
    if (typeof ff.reset === "function") {
      try { ff.reset(); } catch (error) {}
    }
    if (state.mode !== "pages" && state.durationMs > 0) applyTime(0, { forceAudio: true });
    state.sceneIndex = 0;
  }

  /* ───────── 嵌入 Viewer：postMessage 握手与命令 ───────── */

  function post(type, extra) {
    if (!EMBEDDED) return;
    try {
      var message = { source: "ff-player", type: type };
      if (extra) for (var key in extra) message[key] = extra[key];
      window.parent.postMessage(message, "*");
    } catch (error) {}
  }

  function announce() {
    refresh();
    post("ready", { protocol: protocol() });
  }

  function onMessage(event) {
    if (!EMBEDDED || event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== "ff-viewer") return;
    if (data.type === "hello" || data.type === "ping") {
      announce();
      return;
    }
    if (data.type === "seek") {
      if (typeof data.ms === "number" && isFinite(data.ms)) {
        applyTime(data.ms, { forceAudio: data.clock !== true });
      }
      return;
    }
    if (data.type === "goToScene") {
      goToScene(data.index);
      return;
    }
    if (data.type === "reset") {
      reset();
      return;
    }
    if (data.type === "play") {
      play();
      return;
    }
    if (data.type === "pause") {
      pause();
      return;
    }
    if (data.type === "rate") {
      setRate(data.value);
      return;
    }
    if (data.type === "volume") {
      setVolume(data.value);
      return;
    }
    if (data.type === "mute") {
      setMuted(data.muted);
    }
  }

  /* ───────── 独立打开：轻量播放 / 翻页控制栏 ───────── */

  var barNodes = null;
  var rafId = 0;
  var lastTs = 0;

  function pad2(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function formatTime(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var minutes = Math.floor(total / 60);
    var seconds = total % 60;
    return pad2(minutes) + ":" + pad2(seconds);
  }

  function makeEl(tag, css, text) {
    var node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function buttonStyle() {
    return "appearance:none;background:rgba(255,255,255,0.12);color:#fff;border:0;border-radius:999px;" +
      "padding:0 11px;height:28px;font:600 12px/28px system-ui,-apple-system,'PingFang SC',sans-serif;" +
      "cursor:pointer;white-space:nowrap;";
  }

  function updateBar() {
    if (!barNodes) return;
    var b = barNodes;
    if (b.play) b.play.textContent = state.playing ? "暂停" : "播放";
    if (b.seek) b.seek.value = String(Math.round(state.time));
    if (b.time) {
      b.time.textContent = state.mode === "pages"
        ? (state.sceneIndex + 1) + " / " + state.scenes.length
        : formatTime(state.time) + " / " + formatTime(state.durationMs);
    }
    if (b.sceneName && state.mode === "timeline") {
      var idx = sceneIndexAt(state.time);
      b.sceneName.textContent = idx >= 0 ? state.scenes[idx].name : "";
    }
    if (b.prev) b.prev.disabled = state.sceneIndex <= 0;
    if (b.next) b.next.disabled = state.sceneIndex >= state.scenes.length - 1;
  }

  function tick(ts) {
    if (!state.playing) { rafId = 0; return; }
    var delta = lastTs ? (ts - lastTs) * state.rate : 0;
    lastTs = ts;
    var next = state.time + delta;
    var duration = state.durationMs;
    if (duration > 0 && next >= duration) {
      if (state.loop) {
        next = duration > 0 ? next % duration : 0;
      } else {
        applyTime(duration);
        state.playing = false;
        rafId = 0;
        updateBar();
        return;
      }
    }
    applyTime(next);
    updateBar();
    rafId = requestAnimationFrame(tick);
  }

  function play() {
    if (state.mode === "pages" || !state.capabilities.timeline) return;
    if (state.durationMs > 0 && state.time >= state.durationMs) applyTime(0);
    state.playing = true;
    lastTs = 0;
    syncAudio(state.time, false);
    if (!rafId) rafId = requestAnimationFrame(tick);
    updateBar();
  }

  function pause() {
    state.playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    pauseAudio();
    updateBar();
  }

  function stepScene(direction) {
    var list = state.scenes;
    if (list.length === 0) return;
    var next = Math.max(0, Math.min(list.length - 1, state.sceneIndex + direction));
    if (state.mode === "pages") {
      state.sceneIndex = next;
      goToScene(next);
      updateBar();
      return;
    }
    var scene = list[next];
    state.sceneIndex = next;
    applyTime(scene.previewAtMs, { forceAudio: true });
    updateBar();
  }

  function mountBar() {
    if (!document.body || document.querySelector("[data-ff-player-bar]")) return;
    refresh();
    var showTimeline = state.mode !== "pages" && state.capabilities.timeline && state.durationMs > 0;
    var showPages = state.mode === "pages" && state.scenes.length > 0;
    var showReset = state.capabilities.reset;
    if (!showTimeline && !showPages && !showReset) return;

    var bar = makeEl("div", "position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483000;" +
      "display:flex;align-items:center;gap:8px;max-width:calc(100vw - 24px);padding:6px 12px;" +
      "background:rgba(17,19,24,0.82);color:#fff;border-radius:999px;" +
      "box-shadow:0 8px 28px rgba(0,0,0,0.28);backdrop-filter:blur(10px);" +
      "font:12px/1.4 system-ui,-apple-system,'PingFang SC',sans-serif;box-sizing:border-box;");
    bar.setAttribute("data-ff-player-bar", "1");
    bar.style.pointerEvents = "auto";
    barNodes = {};

    var hasScenes = state.scenes.length > 0;
    var prevText = state.mode === "pages" ? "上一页" : "上一幕";
    var nextText = state.mode === "pages" ? "下一页" : "下一幕";
    if (hasScenes) {
      var prev = makeEl("button", buttonStyle(), prevText);
      prev.setAttribute("aria-label", prevText);
      prev.type = "button";
      prev.onclick = function () { pause(); stepScene(-1); };
      barNodes.prev = prev;
      bar.appendChild(prev);
    }
    if (showTimeline) {
      var playBtn = makeEl("button", buttonStyle(), "播放");
      playBtn.setAttribute("aria-label", "播放或暂停");
      playBtn.type = "button";
      playBtn.onclick = function () { if (state.playing) pause(); else play(); };
      barNodes.play = playBtn;
      bar.appendChild(playBtn);
    }
    if (hasScenes) {
      var next = makeEl("button", buttonStyle(), nextText);
      next.setAttribute("aria-label", nextText);
      next.type = "button";
      next.onclick = function () { pause(); stepScene(1); };
      barNodes.next = next;
      bar.appendChild(next);
    }
    if (showTimeline) {
      var seek = document.createElement("input");
      seek.type = "range";
      seek.setAttribute("aria-label", "播放进度");
      seek.min = "0";
      seek.max = String(Math.max(1, Math.round(state.durationMs)));
      seek.step = "50";
      seek.value = "0";
      seek.style.cssText = "width:180px;flex:1 1 180px;min-width:80px;accent-color:#7aa2ff;cursor:pointer;";
      seek.oninput = function () { state.time = Number(seek.value) || 0; applyTime(state.time); };
      barNodes.seek = seek;
      bar.appendChild(seek);
    }
    if (showTimeline && state.scenes.length > 0) {
      var sceneName = makeEl("span", "min-width:0;max-width:16ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,0.78);", "");
      barNodes.sceneName = sceneName;
      bar.appendChild(sceneName);
    }
    var timeLabel = makeEl("span", "font-variant-numeric:tabular-nums;white-space:nowrap;color:rgba(255,255,255,0.9);", "");
    barNodes.time = timeLabel;
    bar.appendChild(timeLabel);
    if (showReset) {
      var resetBtn = makeEl("button", buttonStyle(), "重置");
      resetBtn.setAttribute("aria-label", "重置");
      resetBtn.type = "button";
      resetBtn.onclick = function () {
        pause();
        state.time = 0;
        reset();
        updateBar();
      };
      barNodes.reset = resetBtn;
      bar.appendChild(resetBtn);
    }
    document.body.appendChild(bar);
    state.sceneIndex = state.scenes.length > 0 ? 0 : -1;
    updateBar();
    if (showTimeline) play();
  }

  function boot() {
    refresh();
    if (EMBEDDED) {
      window.addEventListener("message", onMessage);
      announce();
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", announce);
      }
      window.addEventListener("load", announce);
      return;
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", mountBar);
    } else {
      mountBar();
    }
    window.addEventListener("load", function () {
      refresh();
      updateBar();
    });
    window.addEventListener("keydown", function (event) {
      if (!barNodes) return;
      var target = event.target;
      var tag = target && target.tagName ? String(target.tagName).toUpperCase() : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable)) return;
      if (event.code === "Space") {
        if (state.mode === "pages" || !state.capabilities.timeline) return;
        event.preventDefault();
        if (state.playing) pause(); else play();
      } else if (event.code === "ArrowLeft") {
        stepScene(-1);
      } else if (event.code === "ArrowRight") {
        stepScene(1);
      }
    });
  }

  window.__ffPlayer = {
    protocol: protocol,
    refresh: refresh,
    seek: function (ms) { applyTime(ms, { forceAudio: true }); },
    goToScene: goToScene,
    reset: reset,
    play: play,
    pause: pause,
    setRate: setRate,
    setVolume: setVolume,
    setMuted: setMuted
  };

  boot();
})();`;

/** 把播放运行时注入作品 HTML（已有标记则不重复注入）；导出渲染环境由运行时自己跳过。 */
export const injectPlayerRuntime = (html: string): string => {
  if (html.includes(PLAYER_RUNTIME_FLAG)) return html;
  const tag = `<script ${PLAYER_RUNTIME_FLAG}="1">${PLAYER_RUNTIME}</script>`;
  const index = html.toLowerCase().lastIndexOf("</body>");
  if (index >= 0) return `${html.slice(0, index)}${tag}${html.slice(index)}`;
  return `${html}${tag}`;
};
