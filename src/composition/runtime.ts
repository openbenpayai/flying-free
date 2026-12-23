/**
 * 轻量动画原语（`window.ff`）：只做确定性、纯函数的时间 / 插值 / 缓动 / 元素 / SVG / 数据 / 随机工具，
 * 不替代 `__ffSeek` 时间轴，也不强制使用。组装器把它注入在场景脚本之前，页面可按需解构。
 */
export const FF_RUNTIME_SCRIPT = String.raw`(function () {
  "use strict";
  function clamp(value, min, max) {
    if (min === undefined) min = 0;
    if (max === undefined) max = 1;
    return Math.max(min, Math.min(max, value));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function progress(timeMs, startMs, endMs) {
    if (endMs <= startMs) return timeMs >= endMs ? 1 : 0;
    return clamp((timeMs - startMs) / (endMs - startMs), 0, 1);
  }
  function range(timeMs, startMs, endMs, from, to) {
    if (from === undefined) from = 0;
    if (to === undefined) to = 1;
    return lerp(from, to, progress(timeMs, startMs, endMs));
  }
  function mapRange(value, inMin, inMax, outMin, outMax, doNotClamp) {
    var t = inMax === inMin ? (value >= inMax ? 1 : 0) : (value - inMin) / (inMax - inMin);
    if (!doNotClamp) t = clamp(t, 0, 1);
    return lerp(outMin, outMax, t);
  }
  function stagger(index, stepMs, startMs) {
    if (stepMs === undefined) stepMs = 80;
    if (startMs === undefined) startMs = 0;
    return startMs + index * stepMs;
  }
  function easeOut(t) {
    var x = clamp(t, 0, 1);
    return 1 - Math.pow(1 - x, 3);
  }
  function easeIn(t) {
    var x = clamp(t, 0, 1);
    return x * x * x;
  }
  function easeInOut(t) {
    var x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
  function spring(t, damping, frequency) {
    var x = clamp(t, 0, 1);
    if (damping === undefined) damping = 6;
    if (frequency === undefined) frequency = 12;
    if (x <= 0) return 0;
    return 1 - Math.exp(-damping * x) * Math.cos(frequency * x);
  }
  function transform(el, options) {
    if (!el || !el.style) return;
    options = options || {};
    var parts = [];
    var x = options.x || 0;
    var y = options.y || 0;
    if (x !== 0 || y !== 0) parts.push("translate(" + x + "px," + y + "px)");
    if (options.rotate) parts.push("rotate(" + options.rotate + "deg)");
    if (options.skewX) parts.push("skewX(" + options.skewX + "deg)");
    if (options.scale !== undefined || options.scaleX !== undefined || options.scaleY !== undefined) {
      var sx = options.scaleX !== undefined ? options.scaleX : (options.scale !== undefined ? options.scale : 1);
      var sy = options.scaleY !== undefined ? options.scaleY : (options.scale !== undefined ? options.scale : 1);
      parts.push("scale(" + sx + "," + sy + ")");
    }
    if (options.origin) el.style.transformOrigin = options.origin;
    el.style.transform = parts.join(" ");
  }
  function opacity(el, value) {
    if (!el || !el.style) return;
    el.style.opacity = String(clamp(value, 0, 1));
  }
  function reveal(el, t, options) {
    if (!el || !el.style) return;
    options = options || {};
    var p = easeOut(clamp(t, 0, 1));
    var x = (options.x || 0) * (1 - p);
    var y = (options.y === undefined ? 24 : options.y) * (1 - p);
    var scaleFrom = options.scaleFrom === undefined ? 1 : options.scaleFrom;
    opacity(el, p);
    transform(el, { x: x, y: y, scale: lerp(scaleFrom, 1, p) });
  }
  function drawPath(el, t) {
    if (!el || typeof el.getTotalLength !== "function") return 0;
    var length = el.getTotalLength();
    var p = clamp(t, 0, 1);
    el.style.strokeDasharray = length + " " + length;
    el.style.strokeDashoffset = String(length * (1 - p));
    return length;
  }
  function followPath(el, t, target, offsetX, offsetY) {
    if (!el || typeof el.getPointAtLength !== "function") return { x: 0, y: 0 };
    var length = el.getTotalLength();
    var point = el.getPointAtLength(clamp(t, 0, 1) * length);
    if (target && target.style) {
      target.style.transform = "translate(" + (point.x + (offsetX || 0)) + "px," + (point.y + (offsetY || 0)) + "px)";
    }
    return { x: point.x, y: point.y };
  }
  function formatNumber(value, options) {
    options = options || {};
    var decimals = options.decimals || 0;
    var num = Number(value);
    if (!isFinite(num)) num = 0;
    var parts = num.toFixed(decimals).split(".");
    var sign = "";
    var intPart = parts[0];
    if (intPart.charAt(0) === "-") {
      sign = "-";
      intPart = intPart.slice(1);
    }
    if (options.thousands !== false) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (options.prefix || "") + sign + intPart + (parts[1] ? "." + parts[1] : "") + (options.suffix || "");
  }
  function counter(t, from, to, options) {
    return formatNumber(lerp(from, to, clamp(t, 0, 1)), options);
  }
  function seededRandom(seed) {
    var s = seed;
    if (typeof s === "string") {
      var h = 2166136261;
      for (var i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      s = h;
    }
    var state = (Number(s) >>> 0) || 1;
    return function () {
      state |= 0;
      state = (state + 0x6d2b79f5) | 0;
      var t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  window.ff = {
    clamp: clamp,
    lerp: lerp,
    progress: progress,
    range: range,
    mapRange: mapRange,
    stagger: stagger,
    easeOut: easeOut,
    easeIn: easeIn,
    easeInOut: easeInOut,
    spring: spring,
    transform: transform,
    opacity: opacity,
    reveal: reveal,
    drawPath: drawPath,
    followPath: followPath,
    formatNumber: formatNumber,
    counter: counter,
    seededRandom: seededRandom
  };
})();`;
