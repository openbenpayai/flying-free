import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSceneHtml } from "./assemble.ts";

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
