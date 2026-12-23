import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { FF_RUNTIME_SCRIPT } from "./runtime.ts";
import { assemblePageHtml } from "./assemble.ts";
import type { Composition } from "./composition.ts";
import type { Timeline } from "./timeline.ts";

interface FfRuntime {
  clamp: (value: number, min?: number, max?: number) => number;
  lerp: (a: number, b: number, t: number) => number;
  progress: (timeMs: number, startMs: number, endMs: number) => number;
  range: (timeMs: number, startMs: number, endMs: number, from?: number, to?: number) => number;
  mapRange: (value: number, inMin: number, inMax: number, outMin: number, outMax: number, doNotClamp?: boolean) => number;
  stagger: (index: number, stepMs?: number, startMs?: number) => number;
  easeOut: (t: number) => number;
  easeIn: (t: number) => number;
  easeInOut: (t: number) => number;
  spring: (t: number, damping?: number, frequency?: number) => number;
  transform: (el: { style: Record<string, string> }, options: Record<string, unknown>) => void;
  opacity: (el: { style: Record<string, string> }, value: number) => void;
  reveal: (el: { style: Record<string, string> }, t: number, options?: Record<string, unknown>) => void;
  drawPath: (el: unknown, t: number) => number;
  followPath: (el: unknown, t: number, target?: { style: Record<string, string> }, offsetX?: number, offsetY?: number) => { x: number; y: number };
  formatNumber: (value: number, options?: Record<string, unknown>) => string;
  counter: (t: number, from: number, to: number, options?: Record<string, unknown>) => string;
  seededRandom: (seed: number | string) => () => number;
}

const load = (): FfRuntime => {
  const window: { ff?: FfRuntime } = {};
  vm.runInNewContext(FF_RUNTIME_SCRIPT, { window, Math });
  assert.ok(window.ff, "运行时必须挂到 window.ff");
  return window.ff;
};

test("ff 运行时：时间 / 插值 / 缓动 / 数据都是确定性纯函数", () => {
  const ff = load();
  assert.equal(ff.clamp(1.4), 1);
  assert.equal(ff.clamp(-2), 0);
  assert.equal(ff.clamp(5, 0, 10), 5);
  assert.equal(ff.lerp(10, 20, 0.25), 12.5);
  assert.equal(ff.progress(500, 0, 1000), 0.5);
  assert.equal(ff.progress(2000, 0, 1000), 1);
  assert.equal(ff.progress(-5, 0, 1000), 0);
  assert.equal(ff.progress(10, 10, 10), 1);
  assert.equal(ff.range(500, 0, 1000, 20, 40), 30);
  assert.equal(ff.mapRange(1500, 0, 1000, 0, 100), 100);
  assert.equal(ff.mapRange(1500, 0, 1000, 0, 100, true), 150);
  assert.equal(ff.stagger(3, 80, 100), 340);
  assert.equal(ff.stagger(2), 160);

  assert.equal(ff.easeOut(0), 0);
  assert.equal(ff.easeOut(1), 1);
  assert.ok(ff.easeOut(0.5) > 0.5);
  assert.equal(ff.easeIn(0.5), 0.125);
  assert.equal(ff.easeInOut(0), 0);
  assert.equal(ff.easeInOut(1), 1);
  assert.ok(Math.abs(ff.spring(0)) < 1e-9);
  assert.ok(Math.abs(ff.spring(1) - 1) < 0.01);
  assert.equal(ff.spring(0.3), ff.spring(0.3), "spring 不能依赖时钟或随机");

  assert.equal(ff.formatNumber(1234567.891, { decimals: 2 }), "1,234,567.89");
  assert.equal(ff.formatNumber(-12345.4, { decimals: 1, thousands: false }), "-12345.4");
  assert.equal(ff.formatNumber(85, { prefix: "¥", suffix: " 万" }), "¥85 万");
  assert.equal(ff.counter(0.5, 0, 1000, { prefix: "+" }), "+500");

  const a = ff.seededRandom(42);
  const b = ff.seededRandom(42);
  const seqA = [a(), a(), a()];
  const seqB = [b(), b(), b()];
  assert.deepEqual(seqA, seqB, "同一种子序列可复现");
  assert.ok(seqA.every((value) => value >= 0 && value < 1));
  assert.notEqual(ff.seededRandom("a")(), ff.seededRandom("b")());
  assert.equal(ff.seededRandom(7)(), ff.seededRandom(7)());
});

test("ff 运行时：元素与 SVG 原语按帧更新样式，可重复定位", () => {
  const ff = load();
  const el = { style: {} as Record<string, string> };
  ff.transform(el, { x: 10, y: -4, rotate: 15, scale: 0.5, origin: "center" });
  assert.equal(el.style.transform, "translate(10px,-4px) rotate(15deg) scale(0.5,0.5)");
  assert.equal(el.style.transformOrigin, "center");
  ff.opacity(el, 2);
  assert.equal(el.style.opacity, "1");
  ff.reveal(el, 0);
  assert.equal(el.style.opacity, "0");
  assert.equal(el.style.transform, "translate(0px,24px) scale(1,1)");
  ff.reveal(el, 1, { x: 40, y: 0, scaleFrom: 0.9 });
  assert.equal(el.style.opacity, "1");
  assert.equal(el.style.transform, "scale(1,1)");

  const path = {
    style: {} as Record<string, string>,
    getTotalLength: () => 100,
    getPointAtLength: (length: number) => ({ x: length, y: length / 2 }),
  };
  assert.equal(ff.drawPath(path, 0.25), 100);
  assert.equal(path.style.strokeDasharray, "100 100");
  assert.equal(path.style.strokeDashoffset, "75");
  assert.equal(ff.drawPath(path, 1.5), 100);
  const dot = { style: {} as Record<string, string> };
  const point = ff.followPath(path, 0.5, dot, 2, 3);
  assert.deepEqual({ x: point.x, y: point.y }, { x: 50, y: 25 });
  assert.equal(dot.style.transform, "translate(52px,28px)");
});

test("ff 运行时：组装页在场景脚本与 public motion.js 之前注入，且不破坏 __ffSeek", () => {
  const composition: Composition = { version: 1, durationMode: "extend", scenes: [], sounds: [] };
  const timeline: Timeline = {
    durationMode: "extend",
    durationMs: 1000,
    scenes: [
      {
        id: "a",
        name: "A",
        source: "scenes/a.html",
        startMs: 0,
        endMs: 1000,
        localDurationMs: 1000,
        plannedDurationMs: 1000,
        requiredDurationMs: 0,
        narration: [],
        previewAtMs: 300,
        assets: [],
      },
    ],
    voice: [],
    sounds: [],
    captions: [],
    gapMs: 0,
    conflicts: [],
  };
  const html = assemblePageHtml(
    composition,
    timeline,
    new Map([["a", "<div class='x'>A</div><script>root.__ffSeek = function (t) {};</script>"]]),
    { shared: { motionJs: "window.__sharedMotion = true;" } },
  );
  const runtimeAt = html.indexOf("window.ff = {");
  const motionAt = html.indexOf("window.__sharedMotion = true;");
  const sceneAt = html.indexOf("window.__ffSceneRoot=root");
  assert.ok(runtimeAt > 0 && motionAt > 0 && sceneAt > 0);
  assert.ok(runtimeAt < motionAt && motionAt < sceneAt, "运行时 → shared/motion.js → 场景脚本");
  assert.match(html, /window\.__ffSceneRoot\.__ffSeek|__ffSeek = function/);
});
