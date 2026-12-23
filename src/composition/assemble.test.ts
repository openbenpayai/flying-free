import assert from "node:assert/strict";
import { test } from "node:test";
import { assemblePageHtml, parseSceneHtml } from "./assemble.ts";
import type { Composition } from "./composition.ts";
import type { Timeline } from "./timeline.ts";

test("parseSceneHtml：完整 HTML 只返回 body 内容，并收集 head / body 的内联样式与脚本", () => {
  const raw = `<!doctype html>
<html>
  <head>
    <style>.page { color: red; }</style>
    <script>const literal = "<style>.fake { color: blue; }";</script>
    <script src="assets/head.js"></script>
  </head>
  <body class="page">
    <main><h1>标题</h1></main>
    <style>.scene { display: grid; }</style>
    <script>const nested = "<script>not-a-tag()";</script>
  </body>
</html>`;
  const parsed = parseSceneHtml(raw);

  assert.match(parsed.body, /^[\s\S]*<main><h1>标题<\/h1><\/main>[\s\S]*$/);
  assert.doesNotMatch(parsed.body, /<html|<head|<body/i);
  assert.doesNotMatch(parsed.body, /<style>|<\/style>|<script>|<\/script>/i);
  assert.equal(parsed.styles.length, 2);
  assert.match(parsed.styles[0] ?? "", /\.page/);
  assert.match(parsed.styles[1] ?? "", /\.scene/);
  assert.equal(parsed.scripts.length, 2);
  assert.match(parsed.scripts[0] ?? "", /<style>\.fake/);
  assert.match(parsed.scripts[1] ?? "", /<script>not-a-tag/);
});

test("parseSceneHtml：片段保留模板和 SVG，外链脚本与空内联标签按原语义处理", () => {
  const raw = `<div id="root"><span>内容</span></div>
<template><style>.in-template {}</style><script>templateScript()</script></template>
<svg><style>.in-svg { fill: red; }</style><script>svgScript()</script></svg>
<style></style><script></script><script src="assets/extra.js"></script><script>run()</script>`;
  const parsed = parseSceneHtml(raw);

  assert.match(parsed.body, /id="root"/);
  assert.match(parsed.body, /<template>[\s\S]*\.in-template[\s\S]*templateScript\(\)/);
  assert.match(parsed.body, /<svg>[\s\S]*\.in-svg[\s\S]*svgScript\(\)/);
  assert.match(parsed.body, /<script src="assets\/extra\.js"><\/script>/);
  assert.doesNotMatch(parsed.body, /<script>run\(\)<\/script>/);
  assert.doesNotMatch(parsed.body, /<style><\/style>|<script><\/script>/);
  assert.deepEqual(parsed.styles, [""]);
  assert.deepEqual(parsed.scripts, ["", "run()"]);
});

test("parseSceneHtml：显式 body 外的脚本字符串和 HTML 注释不会破坏提取", () => {
  const raw = `<body>
  <div data-value="1">正文</div>
  <!-- <style>.comment {}</style> -->
  <script>const html = "<!-- not a comment --><style>.inside {}</style>";</script>
</body>`;
  const parsed = parseSceneHtml(raw);

  assert.match(parsed.body, /正文/);
  assert.match(parsed.body, /<!-- <style>\.comment/);
  assert.doesNotMatch(parsed.body, /<script>const html/);
  assert.deepEqual(parsed.styles, []);
  assert.equal(parsed.scripts.length, 1);
  assert.match(parsed.scripts[0] ?? "", /<!-- not a comment -->/);
});

test("作品级公共资源：theme.css 不作用域化、motion.js 在场景脚本前、symbols.svg 去壳放进隐藏 SVG", () => {
  const composition: Composition = { version: 1, durationMode: "extend", scenes: [], sounds: [] };
  const timeline: Timeline = {
    durationMode: "extend",
    durationMs: 2000,
    scenes: [
      {
        id: "hook",
        name: "开场",
        source: "scenes/hook.html",
        startMs: 0,
        endMs: 2000,
        localDurationMs: 2000,
        plannedDurationMs: 2000,
        requiredDurationMs: 0,
        narration: [],
        previewAtMs: 500,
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
    new Map([
      [
        "hook",
        '<div class="headline"><svg><use href="#shared-product" /></svg></div><script>window.__ffSceneRoot.__ffSeek = function () {};</script>',
      ],
    ]),
    {
      shared: {
        themeCss: ":root { --ink: #080d14; }\n.headline { color: var(--ink); }",
        motionJs: "window.__ffTestMotion = true;",
        symbolsSvg:
          '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="shared-product" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></symbol></svg>',
      },
    },
  );

  assert.match(html, /:root \{ --ink: #080d14; \}/, "主题 CSS 保持全局，不按场景加前缀");
  assert.doesNotMatch(html, /#ff-scene-hook :root/);
  const motionAt = html.indexOf("window.__ffTestMotion");
  const sceneScriptAt = html.indexOf("window.__ffSceneRoot=root");
  assert.ok(motionAt > 0 && sceneScriptAt > 0 && motionAt < sceneScriptAt, "公共脚本先于场景脚本执行");
  assert.match(html, /aria-hidden="true" focusable="false" width="0" height="0"/);
  assert.match(html, /<symbol id="shared-product"/);
  assert.doesNotMatch(html, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"><symbol/);
  assert.match(html, /<use href="#shared-product" \/>/);
});

test("字幕默认样式：宽度按内容收缩、居中不靠负向位移，长句不会被挤成两行", () => {
  const composition: Composition = { version: 1, durationMode: "extend", scenes: [], sounds: [] };
  const timeline: Timeline = {
    durationMode: "extend",
    durationMs: 2000,
    scenes: [],
    voice: [],
    sounds: [],
    captions: [{ id: "cue-01", text: "传统弹道导弹像被抛出的球，轨迹容易预测；", startMs: 0, endMs: 2000 }],
    gapMs: 0,
    conflicts: [],
  };
  const html = assemblePageHtml(composition, timeline, new Map());

  const block = /#ff-captions \{([\s\S]*?)\}/.exec(html)?.[1] ?? "";
  // 绝对定位元素若同时用 left:50% 与 translateX(-50%)，收缩宽度上限只剩包含块的 50%，
  // max-width 会被静默压掉，长句就在只剩两个字的地方换行。
  assert.match(block, /left: 0;/);
  assert.match(block, /right: 0;/);
  assert.match(block, /margin-inline: auto;/);
  assert.match(block, /width: max-content;/);
  assert.match(block, /box-sizing: border-box;/);
  assert.match(block, /text-wrap: balance;/);
  assert.doesNotMatch(block, /translateX\(-50%\)/);
});
