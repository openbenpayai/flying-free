#!/usr/bin/env node
// ============================================================
// merge-partials.mjs — 把 config.json 里引用的 partials 内联进 frames[].html
//
// 用法: node merge-partials.mjs config.json [-o config.resolved.json]
//
// 约定: 某个 frame 写了 "htmlFile": "partials/fNN-xxx.html"（相对 config 所在目录
//       或绝对路径），就把该文件内容读进 frame.html（并把 type 缺省为 custom）。
//       便于「多个子代理各写一帧 partial」再由父代理一次性合并，父代理不必手抄大段 HTML。
// 输出: 默认就地覆盖 config.json；-o 指定另存。
// ============================================================

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const cfgArg = process.argv[2] || 'config.json';
const oIdx = process.argv.indexOf('-o');
const cfgPath = resolve(process.cwd(), cfgArg);
const outPath = oIdx >= 0 && process.argv[oIdx + 1]
  ? resolve(process.cwd(), process.argv[oIdx + 1])
  : cfgPath;
const baseDir = dirname(cfgPath);

const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const frames = Array.isArray(cfg.frames) ? cfg.frames : [];
let merged = 0;
const missing = [];

for (const f of frames) {
  const rel = f && (f.htmlFile || f.partial);
  if (typeof rel !== 'string' || !rel) continue;
  const p = rel.startsWith('/') ? rel : resolve(baseDir, rel);
  try {
    f.html = readFileSync(p, 'utf8');
    if (!f.type) f.type = 'custom';
    merged++;
  } catch {
    missing.push(rel);
  }
}

if (missing.length) {
  console.error(`✗ 缺少 partial 文件: ${missing.join(', ')}`);
  process.exit(1);
}
if (!merged) {
  console.log('（config 里没有 htmlFile/partial 引用，无需合并）');
  process.exit(0);
}
writeFileSync(outPath, JSON.stringify(cfg, null, 2));
console.log(`✓ 内联 ${merged} 个 partial → ${outPath}`);
