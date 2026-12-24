/**
 * 渲染性能基准（P0）：固定离线测试作品 + 冷启动 / 预热 / 三次中位数 + JSON 报告与基线对照。
 *
 *   npm run bench:render                          # inspect + export 全部场景
 *   npm run bench:render -- --suite inspect       # 连续自检 standard × 5
 *   npm run bench:render -- --suite export        # 六个导出场景
 *   npm run bench:render -- --compare .ff-bench/reports/baseline.json
 *
 * 产物只写 `.ff-bench/`（已忽略），不碰用户作品目录。脚本只依赖 `exportVideo` / `previewSheet`
 * 两个稳定入口，旧版本（没有 diagnostics / BrowserManager 的提交）也能直接跑出基线。
 *
 * 可选参数：--label <name>、--report <file>、--workspace-root <dir>、--filter <substr>、
 * --runs <n>（默认 3）、--warmups <n>（默认 1）。正式对照请用默认次数。
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, freemem, loadavg, platform, arch, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { previewSheet } from "../src/render/sheet.ts";
import { exportVideo, type ExportResult } from "../src/render/export.ts";

/* ───────── 场景定义 ───────── */

type FixtureKind = "css" | "svg" | "canvas" | "scenes" | "audio" | "vertical";

interface ExportScenario {
  id: string;
  label: string;
  kind: FixtureKind;
  width: number;
  height: number;
  durationMs: number;
  audio?: boolean;
}

const EXPORT_SCENARIOS: ExportScenario[] = [
  { id: "css-3s", label: "简单 CSS 动画", kind: "css", width: 1920, height: 1080, durationMs: 3000 },
  { id: "svg-15s", label: "SVG 数据动画", kind: "svg", width: 1920, height: 1080, durationMs: 15000 },
  { id: "canvas-15s", label: "Canvas 动画", kind: "canvas", width: 1920, height: 1080, durationMs: 15000 },
  { id: "scenes-30s", label: "多幕 MG 动画", kind: "scenes", width: 1920, height: 1080, durationMs: 30000 },
  { id: "audio-60s", label: "带音轨多幕视频", kind: "audio", width: 1920, height: 1080, durationMs: 60000, audio: true },
  { id: "vertical-15s", label: "竖屏动画", kind: "vertical", width: 1080, height: 1920, durationMs: 15000 },
];

const INSPECT_SCENARIO = { id: "inspect-standard-x5", label: "连续自检 standard × 5", projectId: "scenes-30s", iterations: 5 };

/* ───────── 固定测试作品 ───────── */

const FONT = `-apple-system,"PingFang SC","Helvetica Neue",sans-serif`;

const cssFixture = (): string => `<!doctype html><html lang="zh-CN" data-duration-ms="3000"><meta charset="utf-8"><title>CSS 动画 3s</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1020;color:#f8fafc;font-family:${FONT}}
.stage{position:relative;width:1920px;height:1080px;overflow:hidden;background:radial-gradient(circle at 20% 20%,#1e293b 0,#0b1020 55%,#020617 100%)}
.head{position:absolute;left:140px;top:120px}
.head h1{margin:0;font-size:96px;letter-spacing:-2px;line-height:1.05}
.head p{margin:26px 0 0;font-size:34px;color:#93c5fd}
.orb{position:absolute;width:260px;height:260px;border-radius:50%;background:linear-gradient(135deg,#38bdf8,#818cf8);top:560px;left:160px;animation:slide 3s cubic-bezier(.2,.7,.2,1) both}
.card{position:absolute;width:420px;height:220px;border-radius:28px;background:rgba(148,163,184,.16);border:2px solid rgba(191,219,254,.35);padding:34px;box-sizing:border-box;top:200px;animation:pop 3s cubic-bezier(.2,.8,.2,1) both}
.card h2{margin:0 0 14px;font-size:46px}.card p{margin:0;font-size:26px;color:#cbd5e1}
.c1{right:160px;animation-delay:.1s}.c2{right:640px;top:640px;animation-delay:.35s}
.bar{position:absolute;left:160px;bottom:120px;width:1600px;height:18px;border-radius:9px;background:rgba(148,163,184,.25);overflow:hidden}
.bar i{display:block;height:100%;background:linear-gradient(90deg,#22d3ee,#6366f1);transform-origin:left;animation:grow 3s linear both}
@keyframes slide{from{transform:translateX(0) rotate(0deg)}to{transform:translateX(1180px) rotate(180deg)}}
@keyframes pop{0%{transform:translateY(70px) scale(.92);opacity:.2}45%{transform:translateY(0) scale(1);opacity:1}100%{transform:translateY(-18px) scale(1);opacity:1}}
@keyframes grow{from{transform:scaleX(.04)}to{transform:scaleX(1)}}
</style></head><body><div class="stage"><div class="head"><h1>季度增长一览</h1><p>用三个数字讲清这一季</p></div><div class="orb"></div><div class="card c1"><h2>+38%</h2><p>活跃用户同比增长</p></div><div class="card c2"><h2>2.4 亿</h2><p>累计完成订单</p></div><div class="bar"><i></i></div></div></body></html>`;

const svgFixture = (): string => {
  const values = [42, 58, 36, 72, 64, 88, 54, 78, 92, 68];
  const baseY = 900;
  const maxH = 540;
  const bars = values
    .map((value, index) => {
      const x = 150 + index * 164;
      const height = Math.round((value / 100) * maxH);
      const y = baseY - height;
      return `<rect class="bar" x="${x}" y="${y}" width="96" height="${height}" rx="14" fill="url(#barGrad)" style="animation-delay:-${(index * 0.35).toFixed(2)}s"></rect>`
        + `<text x="${x + 48}" y="${baseY + 44}" text-anchor="middle" font-size="24" fill="#94a3b8">Q${(index % 4) + 1}</text>`;
    })
    .join("");
  const linePoints = values
    .map((value, index) => `${150 + index * 164 + 48},${Math.round(300 + (100 - value) * 2.6)}`)
    .join(" ");
  return `<!doctype html><html lang="zh-CN" data-duration-ms="15000"><meta charset="utf-8"><title>SVG 数据动画 15s</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#08111f;font-family:${FONT}}
svg{display:block}
.title{font-size:68px;font-weight:700;fill:#f8fafc}
.sub{font-size:28px;fill:#94a3b8}
.axis{stroke:#334155;stroke-width:2}
.grid{stroke:#1e293b;stroke-width:1}
.bar{transform-box:fill-box;transform-origin:50% 100%;animation:grow 15s cubic-bezier(.2,.8,.2,1) both}
@keyframes grow{from{transform:scaleY(.05)}to{transform:scaleY(1)}}
.line{fill:none;stroke:#38bdf8;stroke-width:8;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:2600;stroke-dashoffset:2600;animation:draw 15s linear both}
@keyframes draw{to{stroke-dashoffset:0}}
.dot{fill:#f472b6;animation:pulse 3s ease-in-out infinite alternate}
@keyframes pulse{from{opacity:.45;r:10px}to{opacity:1;r:20px}}
</style></head><body><svg width="1920" height="1080" viewBox="0 0 1920 1080" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#6366f1"/></linearGradient></defs>
<rect x="0" y="0" width="1920" height="1080" fill="#08111f"/>
<text class="title" x="110" y="128">季度指标趋势</text>
<text class="sub" x="110" y="184">固定离线样例 · SVG 柱状与折线动画</text>
${[240, 380, 520, 660, 800, 900].map((y) => `<line class="grid" x1="110" y1="${y}" x2="1810" y2="${y}"></line>`).join("")}
<line class="axis" x1="110" y1="900" x2="1810" y2="900"></line>
${bars}
<polyline class="line" points="${linePoints}"></polyline>
${linePoints
      .split(" ")
      .map((point, index) => {
        const [x, y] = point.split(",");
        return `<circle class="dot" cx="${x}" cy="${y}" r="12" style="animation-delay:-${(index * 0.3).toFixed(1)}s"></circle>`;
      })
      .join("")}
</svg></body></html>`;
};

const canvasFixture = (): string => `<!doctype html><html lang="zh-CN" data-duration-ms="15000"><meta charset="utf-8"><title>Canvas 动画 15s</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#060b16}
canvas{display:block;width:1920px;height:1080px}
</style></head><body><canvas id="cv" width="1920" height="1080"></canvas><script>
(() => {
  const cv = document.getElementById("cv");
  const ctx = cv.getContext("2d");
  function draw(ms) {
    const t = ms / 1000;
    const W = 1920, H = 1080;
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#071426"); bg.addColorStop(1, "#0f172a");
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(148,163,184,.16)"; ctx.lineWidth = 2;
    for (let gx = 80; gx <= W - 80; gx += 110) { ctx.beginPath(); ctx.moveTo(gx, 150); ctx.lineTo(gx, H - 90); ctx.stroke(); }
    for (let gy = 150; gy <= H - 90; gy += 100) { ctx.beginPath(); ctx.moveTo(80, gy); ctx.lineTo(W - 80, gy); ctx.stroke(); }
    ctx.fillStyle = "#f8fafc"; ctx.font = "700 78px ${FONT}";
    ctx.fillText("实时脉冲 · Canvas 动画", 100, 118);
    ctx.save(); ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 120; i += 1) {
      const phase = (i * 0.618 + t * (0.35 + (i % 7) * 0.06)) % 1;
      const x = 110 + ((i * 137) % 1700) + Math.sin(t * 1.4 + i) * 48;
      const y = 240 + ((i * 83) % 700) + Math.cos(t * 1.1 + i * 0.7) * 34;
      const r = 6 + (i % 5) * 2.4 + phase * 12;
      const hue = 190 + (i % 6) * 22;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "hsla(" + hue + ", 85%, 62%, " + (0.16 + phase * 0.42).toFixed(3) + ")";
      ctx.fill();
    }
    ctx.restore();
    ctx.beginPath();
    for (let i = 0; i <= 60; i += 1) {
      const u = i / 60; const x = 130 + u * 1660;
      const y = 760 - Math.sin(u * Math.PI * 2.4 + t * 1.8) * 150 - Math.sin(u * 9 + t * 0.8) * 42;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 8; ctx.lineJoin = "round"; ctx.stroke();
    const bx = 130 + ((t % 5) / 5) * 1660;
    ctx.fillStyle = "rgba(244,114,182,.28)"; ctx.fillRect(bx, 200, 4, 760);
    ctx.fillStyle = "#f472b6"; ctx.beginPath(); ctx.arc(bx, 760, 14, 0, Math.PI * 2); ctx.fill();
    const value = (48 + Math.sin(t * 0.9) * 12 + Math.cos(t * 2.2) * 4).toFixed(1);
    ctx.fillStyle = "#e2e8f0"; ctx.font = "600 52px ${FONT}";
    ctx.fillText("吞吐 " + value + " 万次 / 秒", 130, 990);
  }
  window.__ff = { meta: { width: 1920, height: 1080, durationMs: 15000 }, seek(ms) { draw(ms); } };
  draw(0);
})();
</script></body></html>`;

const VERTICAL_HTML = `<!doctype html><html lang="zh-CN" data-duration-ms="15000"><meta charset="utf-8"><title>竖屏动画 15s</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#020617;color:#f8fafc;font-family:${FONT}}
.stage{position:relative;width:1080px;height:1920px;overflow:hidden;background:linear-gradient(160deg,#111827 0,#020617 62%,#0f172a 100%)}
.brand{position:absolute;left:84px;top:150px;font-size:40px;color:#93c5fd;font-weight:700;letter-spacing:2px}
h1{position:absolute;left:84px;top:250px;width:912px;margin:0;font-size:112px;line-height:1.12;animation:rise 15s cubic-bezier(.2,.75,.2,1) both}
.sub{position:absolute;left:84px;top:530px;width:860px;margin:0;font-size:38px;color:#cbd5e1;line-height:1.5;animation:rise 15s cubic-bezier(.2,.75,.2,1) both;animation-delay:-.2s}
.card{position:absolute;left:84px;width:912px;height:260px;border-radius:30px;box-sizing:border-box;padding:38px 44px;background:rgba(148,163,184,.14);border:2px solid rgba(191,219,254,.25);animation:rise 15s cubic-bezier(.2,.75,.2,1) both}
.card h2{margin:0 0 16px;font-size:56px;color:#7dd3fc}.card p{margin:0;font-size:32px;color:#cbd5e1}
.v1{top:700px;animation-delay:-.4s}.v2{top:1010px;animation-delay:-.6s}.v3{top:1320px;animation-delay:-.8s}
.strip{position:absolute;left:84px;top:1720px;width:912px;height:40px;border-radius:20px;background:rgba(148,163,184,.2);overflow:hidden}
.strip i{display:block;height:100%;background:linear-gradient(90deg,#22d3ee,#818cf8);transform-origin:left;animation:grow 15s linear both}
@keyframes rise{from{transform:translateY(60px);opacity:.25}to{transform:translateY(0);opacity:1}}
@keyframes grow{from{transform:scaleX(.04)}to{transform:scaleX(1)}}
</style></head><body><div class="stage"><div class="brand">FLYING FREE · VERTICAL</div><h1>竖屏也能讲清一个数字</h1><p class="sub">1080 × 1920 · 同一套时间轴与导出链路</p><div class="card v1"><h2>+54%</h2><p>移动端完播率提升</p></div><div class="card v2"><h2>3.1 倍</h2><p>收藏与转发增长</p></div><div class="card v3"><h2>18 秒</h2><p>平均停留时长</p></div><div class="strip"><i></i></div></div><script>window.__ff = { meta: { width: 1080, height: 1920, durationMs: 15000 } };</script></body></html>`;

const SCENE_DEFS = [
  { id: "s1", name: "增长", accent: "#38bdf8", kicker: "01 / 增长", title: "复购带动结构性增长", lead: "高价值用户贡献了本季主要增量", caption: "增长来自复购", stats: [["+38%", "复购率"], ["1.9x", "客单价"], ["72%", "留存"]], bars: [78, 62, 88] },
  { id: "s2", name: "效率", accent: "#a78bfa", kicker: "02 / 效率", title: "交付周期缩短四成", lead: "自动化把重复工作交给系统", caption: "交付周期缩短四成", stats: [["-41%", "交付周期"], ["3.2x", "人均产出"], ["96%", "准时率"]], bars: [66, 84, 58] },
  { id: "s3", name: "留存", accent: "#34d399", kicker: "03 / 留存", title: "老用户留存持续抬升", lead: "关键功能成为日常入口", caption: "留存靠日常入口", stats: [["+21%", "次日留存"], ["68%", "周活跃"], ["4.6", "月均打开"]], bars: [72, 80, 92] },
  { id: "s4", name: "结构", accent: "#fbbf24", kicker: "04 / 结构", title: "新客结构更加健康", lead: "自然流量占比超过一半", caption: "自然流量占一半", stats: [["54%", "自然流量"], ["-18%", "获客成本"], ["2.7x", "内容转化"]], bars: [58, 74, 49] },
  { id: "s5", name: "展望", accent: "#fb7185", kicker: "05 / 展望", title: "下一季聚焦体验提升", lead: "把稳定性做成竞争力", caption: "下一季聚焦体验", stats: [["99.95%", "可用性"], ["< 80ms", "首屏延迟"], ["6 周", "迭代节奏"]], bars: [86, 70, 64] },
];

const multiSceneFixture = (durationMs: number, withAudio: boolean): string => {
  const slice = Math.round(durationMs / SCENE_DEFS.length);
  const scenes = SCENE_DEFS.map((def, index) => ({
    id: def.id,
    name: def.name,
    startMs: index * slice,
    endMs: index === SCENE_DEFS.length - 1 ? durationMs : (index + 1) * slice,
    previewAtMs: index * slice + Math.round(slice * 0.55),
  }));
  const sections = SCENE_DEFS.map(
    (def) =>
      `<section class="scene" id="${def.id}" data-scene-id="${def.id}" style="display:none;--accent:${def.accent}">`
      + `<div class="copy"><p class="kicker" data-rise>${def.kicker}</p><h1 data-rise>${def.title}</h1><p class="lead" data-rise>${def.lead}</p></div>`
      + `<div class="panel">${def.stats
        .map(([value, name]) => `<div class="stat" data-rise><b>${value}</b><span>${name}</span></div>`)
        .join("")}`
      + `<div class="bars">${def.bars
        .map((width) => `<i data-bar style="width:${width}%"></i>`)
        .join("")}</div></div>`
      + `<div class="orb" data-orb></div></section>`,
  ).join("");
  const captions = SCENE_DEFS.map((def, index) => ({
    id: `c${index + 1}`,
    text: def.caption,
    startMs: index * slice,
    endMs: index === SCENE_DEFS.length - 1 ? durationMs : (index + 1) * slice,
    sceneId: def.id,
  }));
  const audio = withAudio
    ? `, audio: { voice: [{ id: "v1", sceneId: "s1", path: "assets/voice.wav", startMs: 0 }], music: { path: "assets/music.wav", gainDb: -18 } }`
    : "";
  return `<!doctype html><html lang="zh-CN" data-duration-ms="${durationMs}"><meta charset="utf-8"><title>多幕动画 ${durationMs / 1000}s</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#070b16;color:#f8fafc;font-family:${FONT}}
.stage{position:relative;width:1920px;height:1080px;overflow:hidden;background:radial-gradient(circle at 15% 15%,#172554 0,#070b16 58%,#020617 100%)}
.scene{position:absolute;inset:0;display:flex;align-items:center;justify-content:space-between;padding:110px 140px;box-sizing:border-box}
.copy{width:880px}
.kicker{margin:0 0 30px;font-size:32px;color:var(--accent);font-weight:700;letter-spacing:1px}
h1{margin:0 0 34px;font-size:92px;line-height:1.12;letter-spacing:-2px}
.lead{margin:0;font-size:36px;line-height:1.5;color:#cbd5e1;max-width:820px}
.panel{width:560px;display:flex;flex-direction:column;gap:26px}
.stat{display:flex;align-items:baseline;justify-content:space-between;padding:26px 32px;border-radius:24px;background:rgba(148,163,184,.14);border:2px solid rgba(191,219,254,.22)}
.stat b{font-size:54px;color:var(--accent)}.stat span{font-size:26px;color:#cbd5e1}
.bars{display:flex;flex-direction:column;gap:16px;margin-top:8px}
.bars i{display:block;height:16px;border-radius:8px;background:linear-gradient(90deg,var(--accent),rgba(148,163,184,.35));transform-origin:left}
.orb{position:absolute;left:1400px;top:640px;width:300px;height:300px;border-radius:50%;background:radial-gradient(circle at 32% 30%,#fff 0,var(--accent) 26%,#0f172a 78%);box-shadow:0 0 70px var(--accent);opacity:.85}
#ff-captions{position:absolute;left:0;right:0;bottom:64px;display:flex;justify-content:center;pointer-events:none}
#ff-captions-text{display:inline-block;padding:16px 34px;border-radius:16px;background:rgba(2,6,23,.72);font-size:32px;color:#f8fafc}
</style></head><body><div class="stage">${sections}<div id="ff-captions"><span id="ff-captions-text"></span></div></div><script>
(() => {
  const SCENES = ${JSON.stringify(scenes)};
  const CAPTIONS = ${JSON.stringify(captions)};
  const TEXTS = ${JSON.stringify(SCENE_DEFS.map((def) => def.caption))};
  window.__ff = {
    meta: { width: 1920, height: 1080, durationMs: ${durationMs}${audio} },
    scenes: SCENES,
    captions: CAPTIONS,
    seek(ms) {
      let active = SCENES.findIndex((scene, index) => ms >= scene.startMs && (ms < scene.endMs || (index === SCENES.length - 1 && ms <= scene.endMs)));
      if (active < 0) active = 0;
      SCENES.forEach((scene, index) => {
        const el = document.getElementById(scene.id);
        if (!el) return;
        if (index !== active) { el.style.display = "none"; return; }
        el.style.display = "flex";
        const span = Math.max(1, scene.endMs - scene.startMs);
        const p = Math.max(0, Math.min(1, (ms - scene.startMs) / span));
        el.querySelectorAll("[data-rise]").forEach((node, order) => {
          const k = Math.max(0, Math.min(1, (p - order * 0.07) / 0.36));
          node.style.opacity = String(0.25 + k * 0.75);
          node.style.transform = "translateY(" + ((1 - k) * 42).toFixed(1) + "px)";
        });
        el.querySelectorAll("[data-bar]").forEach((node, order) => {
          const k = Math.max(0, Math.min(1, (p - 0.1 - order * 0.06) / 0.55));
          node.style.transform = "scaleX(" + Math.max(0.04, k).toFixed(3) + ")";
        });
        const orb = el.querySelector("[data-orb]");
        if (orb) {
          const tx = Math.sin(p * Math.PI * 2) * 70;
          const ty = Math.cos(p * Math.PI * 2) * 40;
          orb.style.transform = "translate(" + tx.toFixed(1) + "px," + ty.toFixed(1) + "px) scale(" + (0.85 + p * 0.3).toFixed(3) + ")";
        }
      });
      const caption = document.getElementById("ff-captions-text");
      if (caption) caption.textContent = TEXTS[active] || "";
    }
  };
})();
</script></body></html>`;
};

/** 固定 WAV 音轨：22050Hz / 16-bit / 单声道，正弦波（离线、确定、无外部素材）。 */
const makeWav = (seconds: number, frequency: number, amplitude = 0.08, sampleRate = 22050): Buffer => {
  const samples = Math.round(seconds * sampleRate);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVEfmt ", 8, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples; index += 1) {
    const value = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * amplitude * 32767;
    buffer.writeInt16LE(Math.round(value), 44 + index * 2);
  }
  return buffer;
};

const fixtureHtml = (scenario: ExportScenario): string => {
  switch (scenario.kind) {
    case "css":
      return cssFixture();
    case "svg":
      return svgFixture();
    case "canvas":
      return canvasFixture();
    case "vertical":
      return VERTICAL_HTML;
    case "scenes":
      return multiSceneFixture(scenario.durationMs, false);
    case "audio":
      return multiSceneFixture(scenario.durationMs, true);
  }
};

const writeIfChanged = (path: string, content: string | Buffer): void => {
  if (existsSync(path)) {
    const current = readFileSync(path);
    if (Buffer.isBuffer(content) ? current.equals(content) : current.toString("utf8") === content) return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const ensureFixtures = (workspaceRoot: string): void => {
  for (const scenario of EXPORT_SCENARIOS) {
    const dir = join(workspaceRoot, scenario.id);
    writeIfChanged(join(dir, "page.html"), fixtureHtml(scenario));
    if (scenario.audio) {
      writeIfChanged(join(dir, "assets/voice.wav"), makeWav(60, 220, 0.07));
      writeIfChanged(join(dir, "assets/music.wav"), makeWav(60, 330, 0.035));
    }
  }
};

/* ───────── Chrome 进程资源采样（独立子进程，尽量不干扰被测渲染） ───────── */

const SAMPLE_SCRIPT = `
const { execFileSync } = require("node:child_process");
const parent = Number(process.argv[1]);
const collect = () => {
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,pcpu=,comm="], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    const rows = [];
    for (const line of out.split("\\n")) {
      const match = /^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+([\\d.]+)\\s+(.*)$/.exec(line);
      if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpuPct: Number(match[4]), comm: match[5] });
    }
    const children = new Map();
    for (const row of rows) {
      const list = children.get(row.ppid) || [];
      list.push(row);
      children.set(row.ppid, list);
    }
    const queue = [parent];
    const seen = new Set(queue);
    const descendants = [];
    while (queue.length > 0) {
      const pid = queue.shift();
      for (const child of children.get(pid) || []) {
        if (seen.has(child.pid)) continue;
        seen.add(child.pid);
        descendants.push(child);
        queue.push(child.pid);
      }
    }
    const chrome = descendants.filter((row) => /chrome|chromium/i.test(row.comm));
    return {
      count: chrome.length,
      rssMb: Math.round((chrome.reduce((sum, row) => sum + row.rssKb, 0) / 1024) * 10) / 10,
      cpuPct: Math.round(chrome.reduce((sum, row) => sum + row.cpuPct, 0) * 10) / 10,
    };
  } catch {
    return { count: 0, rssMb: 0, cpuPct: 0 };
  }
};
const send = () => {
  process.stdout.write(JSON.stringify(collect()) + "\\n");
  if (process.ppid !== parent) process.exit(0);
};
send();
setInterval(send, 400);
`;

interface ChromeStats {
  samples: number;
  maxCount: number;
  peakRssMb: number;
  maxCpuPct: number;
}

interface ChromeSampler {
  stop: () => Promise<ChromeStats>;
}

const startChromeSampler = (): ChromeSampler => {
  const child: ChildProcess = spawn(process.execPath, ["-e", SAMPLE_SCRIPT, String(process.pid)], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const samples: Array<{ count: number; rssMb: number; cpuPct: number }> = [];
  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { count?: number; rssMb?: number; cpuPct?: number };
        samples.push({
          count: Number(parsed.count ?? 0),
          rssMb: Number(parsed.rssMb ?? 0),
          cpuPct: Number(parsed.cpuPct ?? 0),
        });
      } catch {
        // 忽略不完整行
      }
    }
  });
  let stopping: Promise<ChromeStats> | undefined;
  const stop = (): Promise<ChromeStats> => {
    if (stopping) return stopping;
    stopping = new Promise<ChromeStats>((resolveStop) => {
      const finish = (): void => {
        const last = samples.at(-1);
        const maxOf = (pick: (sample: { count: number; rssMb: number; cpuPct: number }) => number): number =>
          samples.reduce((max, sample) => Math.max(max, pick(sample)), 0);
        resolveStop({
          samples: samples.length,
          maxCount: Math.round(maxOf((sample) => sample.count)),
          peakRssMb: round1(Math.max(maxOf((sample) => sample.rssMb), last?.rssMb ?? 0)),
          maxCpuPct: round1(maxOf((sample) => sample.cpuPct)),
        });
      };
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        finish();
      }, 1500);
      child.once("close", () => {
        clearTimeout(timeout);
        finish();
      });
      try {
        child.kill("SIGTERM");
      } catch {
        // 已退出
      }
    });
    return stopping;
  };
  return { stop };
};

/* ───────── 工具函数 ───────── */

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

const medianOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] as number;
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

const delay = (ms: number): Promise<void> => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

/** 老旧一次性 Chrome 偶尔会卡在首帧截图超时（共享复用路径稳定得多）；基准里做有限重试，不把基础设施抖动写成失败。 */
const isTransientBrowserError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return /Chrome 无响应|Page\.captureScreenshot 超过|连不上 Chrome|连 Chrome 调试端点超时|Chrome 启动超时|Chrome 调试连接已断开/.test(
    message,
  );
};

const nodeStatsOf = (cpuBefore: NodeJS.CpuUsage): Record<string, number> => {
  const cpu = process.cpuUsage(cpuBefore);
  const memory = process.memoryUsage();
  return {
    cpuUserMs: round1(cpu.user / 1000),
    cpuSystemMs: round1(cpu.system / 1000),
    rssMb: round1(memory.rss / (1024 * 1024)),
    heapUsedMb: round1(memory.heapUsed / (1024 * 1024)),
  };
};

interface RunRecord {
  ms: number;
  node: Record<string, number>;
  chrome: ChromeStats;
  detail: Record<string, unknown>;
}

const safeWithSampler = async (action: () => Promise<Record<string, unknown>>): Promise<RunRecord> => {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const sampler = startChromeSampler();
    const cpuBefore = process.cpuUsage();
    const startedAt = performance.now();
    try {
      const detail = await action();
      const ms = round1(performance.now() - startedAt);
      const node = nodeStatsOf(cpuBefore);
      const chrome = await sampler.stop();
      if (attempt > 1) detail.benchRetries = attempt - 1;
      return { ms, node, chrome, detail };
    } catch (error) {
      await sampler.stop().catch(() => undefined);
      lastError = error;
      if (attempt < 3 && isTransientBrowserError(error)) {
        console.warn(`[bench] 浏览器瞬时超时，第 ${attempt} 次重试：${error instanceof Error ? error.message : String(error)}`);
        await delay(400);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
};

const summarizeExportTimings = (result: ExportResult): Record<string, unknown> => {
  const timings = result.timings;
  const diagnostics = timings?.diagnostics;
  const frames = diagnostics?.frames;
  const parallel = diagnostics?.parallel;
  const browser = diagnostics?.browser;
  return {
    totalFrames: result.totalFrames,
    width: result.width,
    height: result.height,
    bytes: result.bytes,
    internalElapsedMs: round1(result.elapsedMs),
    timings: timings === undefined
      ? null
      : {
          openMs: timings.openMs,
          renderMs: timings.renderMs,
          encodeMs: timings.encodeMs,
          probeMs: timings.probeMs,
          diagnostics: diagnostics ?? null,
        },
    summary:
      diagnostics === undefined
        ? null
        : {
            browserModel: browser?.model ?? null,
            launchMs: browser?.launchMs ?? null,
            contextMs: browser?.contextMs ?? null,
            prepareMs: browser?.prepareMs ?? null,
            workers: parallel?.workers ?? null,
            wallMs: parallel?.wallMs ?? null,
            pageMs: parallel?.pageMs ?? null,
            serialReason: parallel?.serialReason ?? null,
            fallback: parallel?.fallback ?? null,
            verifiedCheckpoints: parallel?.verifiedCheckpoints ?? null,
            fps: frames?.fps ?? null,
            shotP50Ms: frames?.shotP50Ms ?? null,
            shotP95Ms: frames?.shotP95Ms ?? null,
            shotMaxMs: frames?.shotMaxMs ?? null,
            retries: frames?.retries ?? null,
            shotCdpMs: frames?.shotCdpMs ?? null,
            shotDecodeMs: frames?.shotDecodeMs ?? null,
          },
  };
};

const runExportOnce = async (projectDir: string, scenario: ExportScenario): Promise<Record<string, unknown>> => {
  const output = "bench.mp4";
  rmSync(join(projectDir, output), { force: true });
  const result = await exportVideo({
    projectDir,
    output,
    canvas: { width: scenario.width, height: scenario.height },
    fps: 30,
  });
  return summarizeExportTimings(result);
};

const runInspectSet = async (projectDir: string, iterations: number): Promise<Record<string, unknown>> => {
  const perCheckMs: number[] = [];
  const checks: Array<Record<string, unknown>> = [];
  let reusedShots = 0;
  let retries = 0;
  let shotCount = 0;
  let shotTotalMs = 0;
  let shotP50Ms = 0;
  let shotP95Ms = 0;
  const models: string[] = [];
  let totalOpenMs = 0;
  let totalAuditMs = 0;
  let totalSheetsMs = 0;
  let totalFrames = 0;
  for (let index = 0; index < iterations; index += 1) {
    const startedAt = performance.now();
    let result: Awaited<ReturnType<typeof previewSheet>> | undefined;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        result = await previewSheet({ projectDir, preset: "standard" });
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3 && isTransientBrowserError(error)) {
          await delay(400);
          continue;
        }
        throw error;
      }
    }
    if (result === undefined) throw lastError;
    perCheckMs.push(round1(performance.now() - startedAt));
    totalFrames += result.frames;
    const timings = result.timings;
    const diagnostics = timings?.diagnostics;
    if (timings) {
      totalOpenMs += timings.openMs;
      totalAuditMs += timings.auditMs;
      totalSheetsMs += timings.sheetsMs;
    }
    if (diagnostics) {
      reusedShots += diagnostics.reusedShots ?? 0;
      retries += diagnostics.retries ?? 0;
      const shots = diagnostics.shots;
      if (shots) {
        shotCount += shots.count;
        shotTotalMs += shots.totalMs;
        shotP50Ms = Math.max(shotP50Ms, shots.p50Ms);
        shotP95Ms = Math.max(shotP95Ms, shots.p95Ms);
      }
      const browser = diagnostics.browser;
      if (browser && !models.includes(browser.model)) models.push(browser.model);
    }
    checks.push({
      totalMs: round1(timings?.totalMs ?? 0),
      openMs: round1(timings?.openMs ?? 0),
      shotsMs: round1(timings?.shotsMs ?? 0),
      cropsMs: round1(timings?.cropsMs ?? 0),
      sheetsMs: round1(timings?.sheetsMs ?? 0),
      frames: result.frames,
      layoutIssues: result.layoutIssues.length,
      diagnostics: diagnostics ?? null,
    });
  }
  return {
    checks,
    perCheckMs,
    totalFrames,
    summary: {
      checks: iterations,
      browserModels: models,
      reusedShots,
      retries,
      shotCount,
      shotAvgMs: shotCount > 0 ? round2(shotTotalMs / shotCount) : null,
      shotP50Ms: shotCount > 0 ? round2(shotP50Ms) : null,
      shotP95Ms: shotCount > 0 ? round2(shotP95Ms) : null,
      openMsTotal: round1(totalOpenMs),
      auditMsTotal: round1(totalAuditMs),
      sheetsMsTotal: round1(totalSheetsMs),
      hasDiagnostics: shotCount > 0,
    },
  };
};

/* ───────── 报告与对照 ───────── */

interface ScenarioReport {
  id: string;
  label: string;
  suite: "export" | "inspect";
  spec: Record<string, unknown>;
  cold: RunRecord;
  warmup: RunRecord;
  runs: RunRecord[];
  coldMs: number;
  warmupMs: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
}

interface BenchReport {
  version: 1;
  label: string;
  startedAt: string;
  finishedAt: string;
  env: Record<string, unknown>;
  scenarios: Record<string, ScenarioReport>;
  targets?: Record<string, unknown>;
}

const repoRootOf = (): string => resolve(dirname(fileURLToPath(import.meta.url)), "..");

const gitInfo = (root: string): { commit: string; dirty: boolean } => {
  try {
    const commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const status = execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }).trim();
    return { commit, dirty: status.length > 0 };
  } catch {
    return { commit: "unknown", dirty: false };
  }
};

const chromeInfo = (): { path: string | null; version: string | null } => {
  const candidates = [
    process.env.FF_CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) return { path: null, version: null };
  try {
    const version = execFileSync(found, ["--version"], { encoding: "utf8", timeout: 5000 }).trim();
    return { path: found, version };
  } catch {
    return { path: found, version: null };
  }
};

const collectEnv = (root: string, label: string): Record<string, unknown> => {
  const chrome = chromeInfo();
  const git = gitInfo(root);
  const memory = { totalMb: round1(totalmem() / (1024 * 1024)), freeMb: round1(freemem() / (1024 * 1024)) };
  const cpusInfo = cpus();
  return {
    label,
    node: process.version,
    platform: platform(),
    arch: arch(),
    cpuModel: cpusInfo[0]?.model ?? "unknown",
    cpuCount: cpusInfo.length,
    memory,
    loadAvg: loadavg().map((value) => round2(value)),
    chromePath: chrome.path,
    chromeVersion: chrome.version,
    gitCommit: git.commit,
    gitDirty: git.dirty,
    flags: {
      FF_RENDER_WORKERS: process.env.FF_RENDER_WORKERS ?? null,
      FF_BROWSER_REUSE: process.env.FF_BROWSER_REUSE ?? null,
      FF_BROWSER_IDLE_MS: process.env.FF_BROWSER_IDLE_MS ?? null,
      FF_CHROME_GPU: process.env.FF_CHROME_GPU ?? null,
      FF_SHOT_OPTIMIZE: process.env.FF_SHOT_OPTIMIZE ?? null,
      FF_SHOT_NUDGE: process.env.FF_SHOT_NUDGE ?? null,
      FF_SHOT_TIMEOUT_MS: process.env.FF_SHOT_TIMEOUT_MS ?? null,
    },
  };
};

const formatMs = (value: number): string => `${Math.round(value)}`;

const deltaText = (value: number | undefined): string => {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
};

const diagnosticsText = (record: RunRecord): string => {
  const detail = record.detail as { summary?: Record<string, unknown> | null };
  const summary = detail?.summary;
  if (!summary) return "—";
  if ("workers" in summary) {
    const parts: string[] = [];
    if (summary.workers !== null && summary.workers !== undefined) parts.push(`workers=${summary.workers}`);
    if (summary.fps !== null && summary.fps !== undefined) parts.push(`fps=${summary.fps}`);
    if (summary.shotP50Ms !== null && summary.shotP50Ms !== undefined) parts.push(`shotP50=${summary.shotP50Ms}ms`);
    if (summary.shotP95Ms !== null && summary.shotP95Ms !== undefined) parts.push(`p95=${summary.shotP95Ms}ms`);
    if (summary.retries) parts.push(`retries=${summary.retries}`);
    if (summary.fallback) parts.push(`fallback=${String(summary.fallback).slice(0, 18)}`);
    if (summary.serialReason) parts.push(`serial=${String(summary.serialReason).slice(0, 16)}`);
    return parts.length > 0 ? parts.join(" ") : "—";
  }
  if ("reusedShots" in summary) {
    const parts: string[] = [];
    if (summary.browserModels && Array.isArray(summary.browserModels) && summary.browserModels.length > 0) {
      parts.push(`browser=${summary.browserModels.join("/")}`);
    }
    if (summary.shotCount) parts.push(`shots=${summary.shotCount}`);
    if (summary.shotP50Ms !== null) parts.push(`p50=${summary.shotP50Ms}ms`);
    if (summary.shotP95Ms !== null) parts.push(`p95=${summary.shotP95Ms}ms`);
    if (summary.reusedShots) parts.push(`reused=${summary.reusedShots}`);
    if (summary.retries) parts.push(`retries=${summary.retries}`);
    return parts.length > 0 ? parts.join(" ") : "—";
  }
  return "—";
};

const printTable = (scenarios: ScenarioReport[], baseline: BenchReport | undefined): void => {
  const header = ["场景", "冷启动ms", "中位ms", "最快~最慢", "基线变化", "倍数", "诊断"].join("  ");
  console.log(header);
  console.log("-".repeat(Math.max(80, header.length)));
  for (const scenario of scenarios) {
    const base = baseline?.scenarios[scenario.id];
    const delta = base ? ((scenario.medianMs - base.medianMs) / base.medianMs) * 100 : undefined;
    const speedup = base ? base.medianMs / scenario.medianMs : undefined;
    const row = [
      scenario.id.padEnd(20),
      formatMs(scenario.coldMs).padStart(8),
      formatMs(scenario.medianMs).padStart(7),
      `${formatMs(scenario.minMs)}~${formatMs(scenario.maxMs)}`.padStart(10),
      deltaText(delta).padStart(8),
      (speedup === undefined ? "—" : `${speedup.toFixed(2)}x`).padStart(6),
      diagnosticsText(scenario.runs[0] as RunRecord),
    ].join("  ");
    console.log(row);
  }
};

const compareWithBaseline = (current: BenchReport, baseline: BenchReport): Record<string, unknown> => {
  const rows: Record<string, unknown>[] = [];
  for (const scenario of Object.values(current.scenarios)) {
    const base = baseline.scenarios[scenario.id];
    if (!base) continue;
    rows.push({
      id: scenario.id,
      suite: scenario.suite,
      baselineMs: base.medianMs,
      currentMs: scenario.medianMs,
      deltaPct: round1(((scenario.medianMs - base.medianMs) / base.medianMs) * 100),
      speedup: round2(base.medianMs / scenario.medianMs),
      baselineColdMs: base.coldMs,
      currentColdMs: scenario.coldMs,
      coldDeltaPct: round1(((scenario.coldMs - base.coldMs) / base.coldMs) * 100),
    });
  }
  const find = (id: string): Record<string, unknown> | undefined => rows.find((row) => row.id === id);
  const targets: Record<string, unknown> = {};
  const inspect = find(INSPECT_SCENARIO.id);
  if (inspect) {
    const reduction = -(inspect.deltaPct as number);
    targets["连续自检 total 降低 ≥30%"] = {
      met: reduction >= 30,
      reductionPct: round1(reduction),
      baselineMs: inspect.baselineMs,
      currentMs: inspect.currentMs,
    };
  }
  for (const id of ["scenes-30s", "audio-60s"]) {
    const row = find(id);
    if (!row) continue;
    targets[`${id} 长视频速度 ≥1.5x`] = {
      met: (row.speedup as number) >= 1.5,
      speedup: row.speedup,
      baselineMs: row.baselineMs,
      currentMs: row.currentMs,
      deltaPct: row.deltaPct,
    };
  }
  const short = find("css-3s");
  if (short) {
    targets["短视频 css-3s 中位退化 ≤5%"] = {
      met: (short.deltaPct as number) <= 5,
      deltaPct: short.deltaPct,
      baselineMs: short.baselineMs,
      currentMs: short.currentMs,
    };
  }
  return { rows, targets };
};

/* ───────── 参数解析与主流程 ───────── */

interface CliArgs {
  suite: "inspect" | "export" | "all";
  compare?: string;
  label: string;
  report?: string;
  workspaceRoot?: string;
  filter?: string;
  runs: number;
  warmups: number;
}

const parseArgs = (argv: readonly string[]): CliArgs => {
  const parsed: CliArgs = { suite: "all", label: "bench", runs: 3, warmups: 1 };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] as string;
    const [flag, inline] = raw.includes("=") ? raw.split("=", 2) : [raw, undefined];
    const next = (): string => {
      if (inline !== undefined) return inline;
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${flag} 缺少参数`);
      index += 1;
      return value;
    };
    switch (flag) {
      case "--suite": {
        const value = next();
        if (value !== "inspect" && value !== "export" && value !== "all") {
          throw new Error(`--suite 只能是 inspect / export / all（收到 ${value}）`);
        }
        parsed.suite = value;
        break;
      }
      case "--compare":
        parsed.compare = resolve(next());
        break;
      case "--label":
        parsed.label = next();
        break;
      case "--report":
        parsed.report = resolve(next());
        break;
      case "--workspace-root":
        parsed.workspaceRoot = resolve(next());
        break;
      case "--filter":
        parsed.filter = next();
        break;
      case "--runs":
        parsed.runs = Math.max(1, Number(next()));
        break;
      case "--warmups":
        parsed.warmups = Math.max(0, Number(next()));
        break;
      case "--help":
      case "-h":
        console.log("用法：npm run bench:render -- [--suite inspect|export|all] [--compare baseline.json] [--label name] [--report file] [--workspace-root dir] [--filter substr]");
        process.exit(0);
        break;
      default:
        throw new Error(`不认识的参数：${raw}`);
    }
  }
  return parsed;
};

const withEnv = async <T>(overrides: Record<string, string | undefined>, action: () => Promise<T>): Promise<T> => {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await action();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const closeBrowsersIfAvailable = async (): Promise<void> => {
  try {
    const mod = (await import("../src/render/chrome.ts")) as { closeAllBrowsers?: () => Promise<void> };
    await mod.closeAllBrowsers?.();
  } catch {
    // 基线版本没有 BrowserManager：一次性实例在各自任务结束时已经关掉
  }
};

const measureScenario = async (
  meta: { id: string; label: string; suite: "export" | "inspect"; spec: Record<string, unknown> },
  action: () => Promise<Record<string, unknown>>,
  args: CliArgs,
): Promise<ScenarioReport> => {
  // 冷启动：禁用复用（旧版本本来就没有复用），只跑一次，不进中位数
  const cold = await withEnv({ FF_BROWSER_REUSE: "0" }, () => safeWithSampler(action));
  await delay(120);

  const warmupRecords: RunRecord[] = [];
  for (let index = 0; index < args.warmups; index += 1) {
    warmupRecords.push(await safeWithSampler(action));
    await delay(120);
  }

  const runs: RunRecord[] = [];
  for (let index = 0; index < args.runs; index += 1) {
    runs.push(await safeWithSampler(action));
    await delay(120);
  }
  const times = runs.map((run) => run.ms);
  return {
    id: meta.id,
    label: meta.label,
    suite: meta.suite,
    spec: meta.spec,
    cold,
    warmup: warmupRecords.at(-1) ?? cold,
    runs,
    coldMs: cold.ms,
    warmupMs: warmupRecords.at(-1)?.ms ?? cold.ms,
    medianMs: round1(medianOf(times)),
    minMs: Math.min(...times),
    maxMs: Math.max(...times),
  };
};

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2));
  const root = repoRootOf();
  const benchRoot = resolve(root, ".ff-bench");
  const workspaceRoot = args.workspaceRoot ?? join(benchRoot, "workspaces");
  ensureFixtures(workspaceRoot);
  const baseline = args.compare
    ? (JSON.parse(readFileSync(args.compare, "utf8")) as BenchReport)
    : undefined;
  const startedAt = new Date().toISOString();
  const scenarios: Record<string, ScenarioReport> = {};
  const order: ScenarioReport[] = [];
  const formatFilter = args.filter;
  const include = (id: string): boolean => formatFilter === undefined || id.includes(formatFilter);

  const wantInspect = (args.suite === "inspect" || args.suite === "all") && include(INSPECT_SCENARIO.id);
  const wantExport = args.suite === "export" || args.suite === "all";

  if (wantInspect) {
    const projectDir = join(workspaceRoot, INSPECT_SCENARIO.projectId);
    console.log(`[bench] ${INSPECT_SCENARIO.id}（${INSPECT_SCENARIO.label}）：冷启动 1 组 + 预热 ${args.warmups} + 测量 ${args.runs}…`);
    const report = await measureScenario(
      {
        id: INSPECT_SCENARIO.id,
        label: INSPECT_SCENARIO.label,
        suite: "inspect",
        spec: {
          project: INSPECT_SCENARIO.projectId,
          iterations: INSPECT_SCENARIO.iterations,
          preset: "standard",
          viewport: { width: 1920, height: 1080 },
        },
      },
      () => runInspectSet(projectDir, INSPECT_SCENARIO.iterations),
      args,
    );
    scenarios[report.id] = report;
    order.push(report);
  }

  if (wantExport) {
    for (const scenario of EXPORT_SCENARIOS) {
      if (!include(scenario.id)) continue;
      const projectDir = join(workspaceRoot, scenario.id);
      console.log(`[bench] ${scenario.id}（${scenario.label} ${scenario.width}×${scenario.height} ${scenario.durationMs / 1000}s）：冷启动 1 + 预热 ${args.warmups} + 测量 ${args.runs}…`);
      const report = await measureScenario(
        {
          id: scenario.id,
          label: scenario.label,
          suite: "export",
          spec: {
            width: scenario.width,
            height: scenario.height,
            durationMs: scenario.durationMs,
            fps: 30,
            expectedFrames: Math.ceil((scenario.durationMs * 30) / 1000),
            audio: scenario.audio === true,
          },
        },
        () => runExportOnce(projectDir, scenario),
        args,
      );
      scenarios[report.id] = report;
      order.push(report);
    }
  }

  await closeBrowsersIfAvailable();

  const report: BenchReport = {
    version: 1,
    label: args.label,
    startedAt,
    finishedAt: new Date().toISOString(),
    env: collectEnv(root, args.label),
    scenarios,
  };
  if (baseline !== undefined) {
    const comparison = compareWithBaseline(report, baseline);
    report.targets = comparison.targets as Record<string, unknown>;
    console.log("");
    printTable(order, baseline);
    console.log("");
    console.log(`[bench] 对照基线：${args.compare}（${baseline.label} ${String(baseline.env.gitCommit ?? "?")}）`);
    for (const [name, raw] of Object.entries(comparison.targets)) {
      const target = raw as { met?: boolean } & Record<string, unknown>;
      const detail = Object.entries(target)
        .filter(([key]) => key !== "met")
        .map(([key, value]) => `${key}=${typeof value === "number" ? round2(value) : String(value)}`)
        .join(" ");
      console.log(`  ${target.met === true ? "✓" : "✗"} ${name}${detail ? `（${detail}）` : ""}`);
    }
  } else {
    console.log("");
    printTable(order, undefined);
  }

  const timestamp = startedAt.replace(/[:.]/g, "-");
  const reportPath = args.report ?? join(benchRoot, "reports", `${args.label}-${timestamp}.json`);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log("");
  console.log(`[bench] 报告已写入：${reportPath}`);
};

try {
  await main();
  await closeBrowsersIfAvailable();
  process.exit(0);
} catch (error) {
  console.error(`[bench] 失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  await closeBrowsersIfAvailable().catch(() => undefined);
  process.exit(1);
}
