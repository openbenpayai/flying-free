import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { PageInfo } from "./chrome.ts";
import {
  cropClipOf,
  frameTimes,
  issuesOf,
  presetGroups,
  previewSheet,
  SHEET_MAX_FRAMES,
  sheetHtml,
  sheetLayout,
  type SheetOpen,
  type SheetOptions,
} from "./sheet.ts";

const pageInfo = (over: Partial<PageInfo> = {}): PageInfo => ({ animationEndMs: 0, ...over });

/** 每次 open 给一个假页面：第 1 个是被检查的页面，第 2 个是拼图页（重开画幅时中间会多一个）。 */
const makeOpen = (
  configs: { info?: PageInfo; blocked?: string[]; errors?: string[]; layout?: unknown; auditError?: string }[] = [],
) => {
  const calls: { url: string; viewport: { width: number; height: number } }[] = [];
  const advances: number[] = [];
  const seeks: number[] = [];
  const opened: string[] = [];
  const open: SheetOpen = async (url, viewport) => {
    const index = calls.length;
    calls.push({ url, viewport });
    opened.push(url);
    const config = configs[Math.min(index, configs.length - 1)] ?? {};
    return {
      blockedRequests: config.blocked ?? [],
      pageErrors: config.errors ?? [],
      info: async () => config.info ?? pageInfo(),
      ...(config.layout === undefined && config.auditError === undefined
        ? {}
        : {
            evaluate: async <T>() => {
              if (config.auditError !== undefined) throw new Error(config.auditError);
              return config.layout as T;
            },
          }),
      seek: async (ms: number) => void seeks.push(ms),
      advance: async (ms: number) => void advances.push(ms),
      screenshot: async () => Buffer.from(`shot-${index}`),
      close: async () => undefined,
    };
  };
  return { open, calls, advances, seeks, opened };
};

const project = async (files: Record<string, string> = { "page.html": "<!doctype html>" }): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-"));
  for (const [name, content] of Object.entries(files)) {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return dir;
};

/* ───────── 纯函数 ───────── */

test("frameTimes：含首帧与末帧；只截 1 帧就是 t=0", () => {
  assert.deepEqual(frameTimes(1, 30_000), [0]);
  assert.deepEqual(frameTimes(3, 30_000), [0, 15_000, 30_000]);
  assert.deepEqual(frameTimes(6, 10_000), [0, 2000, 4000, 6000, 8000, 10_000]);
});

test("sheetLayout：列数取 √N 向上取整，每格保持页面画幅比例", () => {
  const six = sheetLayout(6, { width: 1920, height: 1080 });
  assert.equal(six.cols, 3);
  assert.equal(six.rows, 2);
  assert.equal(six.width, 1600);
  assert.equal(six.imageHeight, Math.round((six.cellWidth * 1080) / 1920));
  assert.equal(six.height, 12 * 2 + 2 * (six.imageHeight + 22) + 8);

  const one = sheetLayout(1, { width: 1080, height: 1920 });
  assert.equal(one.cols, 1);
  assert.equal(one.rows, 1);
  assert.ok(one.imageHeight > one.cellWidth, "竖屏页的格子应该是竖的");

  const twelve = sheetLayout(12, { width: 1920, height: 1080 });
  assert.equal(twelve.cols, 4);
  assert.equal(twelve.rows, 3);
});

test("sheetHtml：每格一张截图 + 时刻标签；标题与文件名都转义", () => {
  const html = sheetHtml(
    [
      { file: "shot-0.jpg", label: "t=0.0s" },
      { file: "shot-1.jpg", label: "t=1.5s" },
    ],
    sheetLayout(2, { width: 1920, height: 1080 }),
    'a"b<c>.html',
  );
  assert.match(html, /src="shot-0\.jpg"/);
  assert.match(html, /src="shot-1\.jpg"/);
  assert.match(html, /t=1\.5s/);
  assert.ok(!html.includes('a"b<c>.html'), "标题没有转义");
  assert.match(html, /&quot;/);
});

/* ───────── previewSheet ───────── */

test("previewSheet：按成片时长等间隔截帧 → 拼图页截一张；只读，不往项目里写东西", async () => {
  const dir = await project();
  const { open, calls, advances } = makeOpen([{ info: pageInfo({ explicitDurationMs: 30_000 }) }]);

  const result = await previewSheet({ projectDir: dir, frames: 3, open });

  assert.deepEqual(result.timesMs, [0, 15_000, 30_000]);
  assert.deepEqual(advances, [15_000, 15_000], "只在两帧之间推进虚拟时间");
  assert.equal(result.durationMs, 30_000);
  assert.equal(result.durationSource, "data-duration");
  assert.equal(result.width, 1920);
  assert.equal(result.height, 1080);
  assert.equal(result.frames, 3);
  assert.equal(result.entry, "page.html");
  assert.deepEqual(result.image, Buffer.from("shot-1"), "返回的是拼图页的截图");
  assert.deepEqual(result.cover, Buffer.from("shot-0"), "封面取代表性一帧（与拼图分开）");

  assert.equal(calls.length, 2);
  assert.ok(calls[0]?.url.endsWith("/page.html"));
  assert.ok(calls[1]?.url.endsWith("/sheet.html"));
  const layout = sheetLayout(3, { width: 1920, height: 1080 });
  assert.deepEqual(calls[1]?.viewport, { width: layout.width, height: layout.height });

  assert.deepEqual((await readdir(dir)).sort(), ["page.html"], "项目目录里没有多出任何文件");
});

test("previewSheet：默认 6 帧；外网拦截与页面报错原样带出", async () => {
  const dir = await project();
  const { open } = makeOpen([
    { info: pageInfo(), blocked: ["https://cdn.example.com/x.css"], errors: ["ReferenceError: foo is not defined"] },
  ]);

  const result = await previewSheet({ projectDir: dir, open });

  assert.equal(result.frames, 6);
  assert.equal(result.durationSource, "default");
  assert.equal(result.durationMs, 5000);
  assert.deepEqual(result.blockedRequests, ["https://cdn.example.com/x.css"]);
  assert.deepEqual(result.pageErrors, ["ReferenceError: foo is not defined"]);
});

test("previewSheet：定点截图排序去重，只推进相邻间隔，不额外截封面", async () => {
  const dir = await project();
  const { open, advances, seeks } = makeOpen([{ info: pageInfo({ explicitDurationMs: 30_000 }) }]);

  const result = await previewSheet({
    projectDir: dir,
    timesMs: [4400, 4200, 4400],
    includeCover: false,
    open,
  });

  assert.deepEqual(result.timesMs, [4200, 4400]);
  assert.equal(result.frames, 2);
  assert.deepEqual(advances, [4200, 200]);
  assert.deepEqual(seeks.slice(0, 2), [4200, 4400]);
  assert.equal(result.cover, undefined);
});

test("previewSheet：定点截图校验参数与成片时长", async () => {
  const dir = await project();
  const open = makeOpen([{ info: pageInfo({ explicitDurationMs: 5000 }) }]).open;
  const invalid: Array<{ frames?: number; timesMs?: number[] }> = [
    { frames: 2, timesMs: [100] },
    { timesMs: [] },
    { timesMs: Array.from({ length: SHEET_MAX_FRAMES + 1 }, (_, index) => index) },
    { timesMs: [-1] },
    { timesMs: [1.5] },
    { timesMs: [5001] },
  ];
  for (const options of invalid) {
    await assert.rejects(() => previewSheet({ projectDir: dir, ...options, open }));
  }
});

test("previewSheet：页面用 window.__ff.meta 声明画幅且没指定画幅 → 按页面的来（与导出一致）", async () => {
  const dir = await project({ "page.html": "<!doctype html>" });
  const declared = pageInfo({ ffMeta: { width: 1080, height: 1920, durationMs: 8000 } });
  const { open, calls } = makeOpen([{ info: declared }, { info: declared }]);

  const result = await previewSheet({ projectDir: dir, entry: "page.html", open });

  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.durationSource, "ff");
  assert.equal(calls.length, 3, "页面重开一次 + 拼图页");
  assert.deepEqual(calls[1]?.viewport, { width: 1080, height: 1920 });

  // 显式给了画幅就不看页面声明
  const fixed = makeOpen([{ info: declared }, { info: declared }]);
  const again = await previewSheet({ projectDir: dir, entry: "page.html", canvas: "16:9", open: fixed.open });
  assert.equal(again.width, 1920);
  assert.equal(fixed.calls.length, 2);
});

test("previewSheet：帧数越界 / 页面不存在 / 已取消 → 报错且不起 Chrome", async () => {
  const dir = await project();
  const { open, calls } = makeOpen();

  await assert.rejects(previewSheet({ projectDir: dir, frames: 25, open }), /帧数要在 1–24 之间/);
  await assert.rejects(previewSheet({ projectDir: dir, frames: 0, open }), /帧数要在 1–24 之间/);
  await assert.rejects(previewSheet({ projectDir: dir, entry: "missing.html", open }), /项目里还没有 missing\.html/);
  await assert.rejects(previewSheet({ projectDir: dir, entry: "../outside.html", open }), /越出项目目录|相对路径/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(previewSheet({ projectDir: dir, signal: controller.signal, open }), /已取消/);

  assert.equal(calls.length, 0);
});

test("previewSheet：单次最多 24 帧；帧数与 timesMs 都在边界内可用", async () => {
  const dir = await project();
  const framed = makeOpen([{ info: pageInfo({ explicitDurationMs: 24_000 }) }]);
  const frames = await previewSheet({ projectDir: dir, frames: 24, includeCover: false, open: framed.open });
  assert.equal(frames.frames, 24);
  assert.equal(frames.timesMs.length, 24);

  const targeted = makeOpen([{ info: pageInfo({ explicitDurationMs: 30_000 }) }]);
  const timesMs = Array.from({ length: 24 }, (_, index) => index * 1000);
  const times = await previewSheet({ projectDir: dir, timesMs, includeCover: false, open: targeted.open });
  assert.equal(times.frames, 24);
  assert.deepEqual(times.timesMs, timesMs);
});

test("previewSheet：scenes 按每幕 previewAt 取样，并返回覆盖、布局与音频诊断", async () => {
  const dir = await project({
    "page.html": "<!doctype html>",
    "assets/voice.mp3": "voice",
    "assets/hit.mp3": "hit",
  });
  const info = pageInfo({
    explicitDurationMs: 6000,
    scenes: [
      { id: "a", name: "开场", startMs: 0, endMs: 2000, previewAtMs: 600 },
      { id: "b", name: "过程", startMs: 2000, endMs: 4000 },
      { id: "c", name: "结论", startMs: 4000, endMs: 6000, previewAtMs: 5200 },
    ],
    ffMeta: {
      audio: {
        voice: [{ id: "v1", sceneId: "a", path: "assets/voice.mp3", startMs: 0, durationMs: 1200 }],
        sounds: [
          { id: "s1", sceneId: "c", path: "assets/hit.mp3", startMs: 5000, durationMs: 300 },
          { id: "s2", path: "assets/missing.mp3", startMs: 5500 },
        ],
      },
    },
  });
  const layout = {
    code: "clipped_text",
    selector: "main h1",
    text: "标题",
    rect: { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 },
  };
  const { open } = makeOpen([{ info, layout: [layout] }]);

  const result = await previewSheet({ projectDir: dir, sampling: "scenes", open });

  assert.deepEqual(result.timesMs, [600, 2600, 5200]);
  assert.equal(result.frames, 3);
  assert.equal(result.coverage.sampling, "scenes");
  assert.equal(result.coverage.totalScenes, 3);
  assert.deepEqual(result.coverage.coveredScenes, ["a", "b", "c"]);
  assert.deepEqual(result.coverage.omittedScenes, []);
  assert.equal(result.audioTracks.length, 3);
  assert.equal(result.audioTracks[0]?.exists, true);
  assert.equal(result.audioTracks[2]?.exists, false);
  assert.deepEqual(result.missingAudio, ["assets/missing.mp3"]);
  assert.equal(result.layoutIssues.length, 3);
  assert.equal(result.layoutIssues[0]?.sceneId, undefined);
  assert.equal(result.layoutIssues[0]?.timeMs, 600);
  assert.equal(result.layoutIssues[0]?.selector, "main h1");
});

test("previewSheet：transitions 在每个边界前后取样，并计算场景与边界覆盖", async () => {
  const dir = await project();
  const info = pageInfo({
    explicitDurationMs: 3000,
    scenes: [
      { id: "a", startMs: 0, endMs: 1000 },
      { id: "b", startMs: 1000, endMs: 2000 },
      { id: "c", startMs: 2000, endMs: 3000 },
    ],
  });
  const { open, seeks } = makeOpen([{ info }]);

  const result = await previewSheet({
    projectDir: dir,
    sampling: "transitions",
    includeCover: false,
    open,
  });

  assert.deepEqual(result.timesMs, [999, 1000, 1999, 2000]);
  assert.deepEqual(seeks.slice(0, 4), [999, 1000, 1999, 2000]);
  assert.deepEqual(result.coverage.transitionBoundariesMs, [1000, 2000]);
  assert.deepEqual(result.coverage.coveredTransitionBoundariesMs, [1000, 2000]);
  assert.deepEqual(result.coverage.omittedTransitionBoundariesMs, []);
  assert.deepEqual(result.coverage.coveredScenes, ["a", "b", "c"]);
});

test("previewSheet：采样模式互斥；缺少场景声明或超过 24 帧时明确报错", async () => {
  const dir = await project();
  const noScenes = makeOpen([{ info: pageInfo({ explicitDurationMs: 5000 }) }]);
  await assert.rejects(
    previewSheet({ projectDir: dir, sampling: "scenes", open: noScenes.open }),
    /没有声明可用的 window\.__ff\.scenes/,
  );
  await assert.rejects(
    previewSheet({ projectDir: dir, sampling: "scenes", frames: 3, open: noScenes.open }),
    /不能同时传 frames/,
  );
  await assert.rejects(
    previewSheet({ projectDir: dir, sampling: "scenes", timesMs: [0], open: noScenes.open }),
    /不能同时使用/,
  );

  const scenes = Array.from({ length: 14 }, (_, index) => ({
    id: `s${index}`,
    startMs: index * 1000,
    endMs: (index + 1) * 1000,
  }));
  const crowded = makeOpen([
    {
      info: pageInfo({
        explicitDurationMs: scenes.length * 1000,
        scenes,
      }),
    },
  ]);
  await assert.rejects(
    previewSheet({ projectDir: dir, sampling: "transitions", open: crowded.open }),
    /需要 26 帧，超过单次 24 帧上限/,
  );
});

test("previewSheet：布局审计脚本失败时记录原因，不丢失拼图和运行时结果", async () => {
  const dir = await project();
  const { open } = makeOpen([
    {
      info: pageInfo({ explicitDurationMs: 5000 }),
      layout: [],
      auditError: "evaluate unavailable",
      errors: ["TypeError: page failed"],
    },
  ]);

  const result = await previewSheet({ projectDir: dir, frames: 1, includeCover: false, open });

  assert.equal(result.layoutAuditError, "evaluate unavailable");
  assert.deepEqual(result.layoutIssues, []);
  assert.deepEqual(result.pageErrors, ["TypeError: page failed"]);
  assert.deepEqual(result.image, Buffer.from("shot-1"));
});

test("previewSheet：多组只打开作品一次，合并时间去重截图，并分别返回拼图", async () => {
  const dir = await project();
  const { open, calls, advances, seeks } = makeOpen([
    {
      info: pageInfo({
        explicitDurationMs: 3000,
        scenes: [
          { id: "a", startMs: 0, endMs: 1500 },
          { id: "b", startMs: 1500, endMs: 3000 },
        ],
      }),
    },
  ]);

  const result = await previewSheet({
    projectDir: dir,
    includeCover: false,
    groups: [
      { name: "整体", frames: 3 },
      { name: "转场", timesMs: [2000, 1000, 1500] },
    ],
    open,
  });

  assert.equal(calls.filter((call) => call.url.endsWith("/page.html")).length, 1, "作品页只打开一次");
  assert.equal(calls.filter((call) => call.url.endsWith(".html") && /sheet(?:-\d+)?\.html/.test(call.url)).length, 2);
  assert.deepEqual(result.timesMs, [0, 1500, 3000], "顶层字段兼容第一组");
  assert.deepEqual(result.groups?.map((group) => group.timesMs), [
    [0, 1500, 3000],
    [1000, 1500, 2000],
  ]);
  assert.deepEqual(seeks, [0, 1000, 1500, 2000, 3000], "所有组共享一次页面采样");
  assert.deepEqual(advances, [1000, 500, 500, 1000], "按合并时间去重推进");
  assert.equal(result.frames, 3);
  assert.deepEqual(result.image, Buffer.from("shot-1"));
  assert.deepEqual(result.groups?.[1]?.image, Buffer.from("shot-2"));
  assert.equal(result.coverage.sampling, "uniform");
  assert.equal(result.groups?.[0]?.coverage.sampling, "uniform");
  assert.equal(result.groups?.[1]?.coverage.sampling, "uniform");
  assert.equal(result.cover, undefined);
});

test("previewSheet：多组参数互斥与上限校验在打开页面前完成", async () => {
  const dir = await project();
  const probe = makeOpen();
  const invalid: Array<Partial<SheetOptions>> = [
    { groups: [] },
    { groups: Array.from({ length: 9 }, () => ({ frames: 1 })) },
    { frames: 2, groups: [{ frames: 2 }] },
    { sampling: "scenes", groups: [{ frames: 2 }] },
  ];
  for (const options of invalid) {
    await assert.rejects(() => previewSheet({ projectDir: dir, ...options, open: probe.open }));
  }
  assert.equal(probe.calls.length, 0);
});

test("previewSheet：只有定点组时不额外截封面，整体组仍可生成封面", async () => {
  const dir = await project();
  const detail = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }) }]);
  const noCover = await previewSheet({
    projectDir: dir,
    groups: [{ name: "局部", timesMs: [1000] }],
    open: detail.open,
  });
  assert.equal(noCover.cover, undefined);
  assert.deepEqual(detail.seeks, [1000]);

  const overall = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }) }]);
  const withCover = await previewSheet({
    projectDir: dir,
    groups: [{ name: "局部", timesMs: [1000] }, { name: "整体", frames: 3 }],
    open: overall.open,
  });
  assert.deepEqual(withCover.cover, Buffer.from("shot-0"));
  assert.ok(overall.seeks.includes(Math.round(3000 * 0.4)), "整体组存在时会截作品封面");
});

/* ───────── 验收预设与结构化问题 ───────── */

test("presetGroups：quick 只出整体，standard 加首尾与转场，refine 帧数更多", () => {
  assert.deepEqual(
    presetGroups("quick").map((group) => group.name),
    ["整体", "首尾"],
  );
  assert.deepEqual(
    presetGroups("standard").map((group) => group.name),
    ["整体", "首尾", "转场"],
  );
  const refine = presetGroups("refine");
  assert.deepEqual(refine.map((group) => group.name), ["整体", "首尾", "转场"]);
  assert.equal(refine[0]?.frames, 12);
  assert.equal(presetGroups("standard")[0]?.frames, 9);
  assert.equal(presetGroups("quick")[0]?.frames, 6);
});

test("presetGroups：include 能关掉单项；全关时明确报错", () => {
  assert.deepEqual(
    presetGroups("standard", { transitions: false }).map((group) => group.name),
    ["整体", "首尾"],
  );
  assert.deepEqual(
    presetGroups("standard", { firstLast: false }).map((group) => group.name),
    ["整体", "转场"],
  );
  assert.deepEqual(presetGroups("standard", { overview: false }).map((group) => group.name), ["首尾", "转场"]);
  assert.throws(() => presetGroups("standard", { overview: false, firstLast: false, transitions: false }), /至少留一组/);
});

test("previewSheet：preset 一次调用展开成多组，并保留 preset 名", async () => {
  const dir = await project();
  const info = pageInfo({
    explicitDurationMs: 3000,
    scenes: [
      { id: "a", startMs: 0, endMs: 1500 },
      { id: "b", startMs: 1500, endMs: 3000 },
    ],
  });
  const { open, calls } = makeOpen([{ info }]);

  const result = await previewSheet({ projectDir: dir, preset: "standard", open });

  assert.equal(result.preset, "standard");
  assert.deepEqual(result.groups?.map((group) => group.name), ["整体", "首尾", "转场"]);
  assert.equal(calls.length, 1 + 3, "作品页只打开一次，之后每个分组各打开一次拼图页");
  assert.deepEqual(result.issues, []);
});

test("previewSheet：preset 与 groups / sampling 互斥，在打开页面前就报错", async () => {
  const dir = await project();
  const { open, calls } = makeOpen([{ info: pageInfo() }]);

  await assert.rejects(() => previewSheet({ projectDir: dir, preset: "standard", frames: 4, open }), /preset 与顶层/);
  await assert.rejects(
    () => previewSheet({ projectDir: dir, preset: "standard", groups: [{ name: "g" }], open }),
    /groups 与顶层|preset/,
  );
  assert.equal(calls.length, 0, "参数校验失败时不应启动 Chrome");
});

test("preset 自动降级：没有声明场景 / 只有一幕时跳过转场组，不报错", async () => {
  // 没有 window.__ff.scenes 的普通 HTML
  const plain = await project();
  const plainOpen = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }) }]);
  const plainResult = await previewSheet({ projectDir: plain, preset: "standard", open: plainOpen.open });
  assert.deepEqual(plainResult.groups?.map((group) => group.name), ["整体", "首尾"]);
  assert.match(plainResult.presetNotes?.join("\n") ?? "", /没有声明 window\.__ff\.scenes/);
  assert.deepEqual(plainResult.issues, [], "降级不应产生新的参数错误");

  // 只有一幕
  const single = await project();
  const singleOpen = makeOpen([
    { info: pageInfo({ explicitDurationMs: 3000, scenes: [{ id: "only", startMs: 0, endMs: 3000 }] }) },
  ]);
  const singleResult = await previewSheet({ projectDir: single, preset: "standard", open: singleOpen.open });
  assert.deepEqual(singleResult.groups?.map((group) => group.name), ["整体", "首尾"]);
  assert.match(singleResult.presetNotes?.join("\n") ?? "", /只有一幕/);
});

test("preset 自动拆组：转场边界过多时分成多组，每组不超过 24 帧", async () => {
  const dir = await project();
  // 20 幕 → 19 个边界 → 38 帧，超过单组 24 帧上限
  const scenes = Array.from({ length: 20 }, (_, index) => ({
    id: `s${index + 1}`,
    startMs: index * 1000,
    endMs: (index + 1) * 1000,
  }));
  const { open } = makeOpen([{ info: pageInfo({ explicitDurationMs: 20_000, scenes }) }]);

  const result = await previewSheet({ projectDir: dir, preset: "standard", open });

  const names = result.groups?.map((group) => group.name) ?? [];
  assert.deepEqual(names.slice(0, 2), ["整体", "首尾"]);
  const transitionGroups = result.groups?.filter((group) => group.sampling === "transitions") ?? [];
  assert.equal(transitionGroups.length, 2, "38 帧要拆成 2 组");
  for (const group of transitionGroups) {
    assert.ok(group.frames <= SHEET_MAX_FRAMES, `每组帧数不能超过上限（实际 ${group.frames}）`);
  }
  assert.match(result.presetNotes?.join("\n") ?? "", /已拆成 2 组/);
});

test("include 按预设合并默认值：只关一项不会把 refine 的局部截图一起丢掉", async () => {
  const dir = await project();
  const { open } = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }) }]);

  const result = await previewSheet({
    projectDir: dir,
    preset: "refine",
    include: { transitions: false },
    open,
  });

  assert.equal(result.include?.transitions, false, "显式关掉的转场生效");
  assert.equal(result.include?.detailCrops, true, "refine 默认的局部截图仍在");
  assert.equal(result.include?.blankFrames, true);
  assert.deepEqual(result.groups?.map((group) => group.name), ["整体", "首尾"]);
});

test("include.blankFrames=false 时不再报疑似空白帧", async () => {
  const dir = await project();
  const blank = { code: "possible_blank_frame", selector: "body", rect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 } };

  const on = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }), layout: [blank] }]);
  const withBlank = await previewSheet({ projectDir: dir, frames: 2, open: on.open });
  assert.ok(withBlank.issues?.some((issue) => issue.type === "possible_blank_frame"), "默认会报");

  const off = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }), layout: [blank] }]);
  const withoutBlank = await previewSheet({ projectDir: dir, frames: 2, include: { blankFrames: false }, open: off.open });
  assert.ok(!withoutBlank.issues?.some((issue) => issue.type === "possible_blank_frame"), "关掉后不再报");
});

test("previewSheet：返回分阶段耗时，总耗时不为负", async () => {
  const dir = await project();
  const { open } = makeOpen([{ info: pageInfo({ explicitDurationMs: 3000 }) }]);
  const result = await previewSheet({ projectDir: dir, frames: 2, open });
  assert.ok(result.timings !== undefined, "要带分阶段耗时");
  assert.ok((result.timings?.totalMs ?? -1) >= 0);
  assert.ok((result.timings?.shotsMs ?? -1) >= 0);
  assert.ok((result.timings?.sheetsMs ?? -1) >= 0);
});

test("previewSheet：同一处静态排版问题逐帧重复时只截一张局部图，问题清单仍逐帧保留", async () => {
  const dir = await project();
  const layout = {
    code: "caption_orphan",
    selector: "div#ff-captions",
    text: "孤字",
    rect: { left: 10, top: 10, right: 210, bottom: 60, width: 200, height: 50 },
  };
  const { open } = makeOpen([{ info: pageInfo({ explicitDurationMs: 4000 }), layout: [layout] }]);

  const result = await previewSheet({ projectDir: dir, frames: 5, preset: undefined, include: { detailCrops: true }, open });

  assert.equal(result.layoutIssues.length, 5, "每一帧都记录受影响情况");
  assert.equal(result.detailCrops?.length, 1, "同一处问题只出一张局部图");
  const orphan = (result.issues ?? []).filter((issue) => issue.type === "caption_orphan");
  assert.equal(orphan.length, 5, "问题清单仍逐帧保留");
  assert.equal(orphan[0]?.cropIndex, 0, "第一个问题指向那张图");
  assert.equal(orphan[4]?.cropIndex, undefined, "后续重复帧不再重复指向同一张图");
});

test("issuesOf：布局问题分级，空白帧只提示，页面报错与外网请求算 P0", () => {
  const issues = issuesOf({
    layoutIssues: [
      {
        code: "caption_orphan",
        timeMs: 1200,
        selector: "div#ff-captions",
        text: "传统弹道导弹像被抛出的球，轨迹容易预测；",
      },
      { code: "possible_blank_frame", timeMs: 2000, selector: "body" },
      { code: "clipped_text", timeMs: 3000, selector: "main h1" },
    ],
    pageErrors: ["boom"],
    blockedRequests: ["https://cdn.example.com/a.js"],
    missingAudio: ["assets/missing.mp3"],
    durationSource: "default",
  });

  const byType = new Map(issues.map((issue) => [issue.type, issue]));
  assert.equal(byType.get("caption_orphan")?.severity, "P1");
  assert.equal(byType.get("possible_blank_frame")?.severity, "warning");
  assert.equal(byType.get("clipped_text")?.severity, "P0");
  assert.equal(byType.get("page_error")?.severity, "P0");
  assert.equal(byType.get("blocked_request")?.severity, "P0");
  assert.equal(byType.get("missing_audio")?.severity, "P0");
  assert.equal(byType.get("duration_default")?.severity, "P1");
  assert.equal(byType.get("caption_orphan")?.timeMs, 1200);
  assert.equal(byType.get("caption_orphan")?.selector, "div#ff-captions");
});

test("cropClipOf：留白后夹在视口内，过小的矩形不出图", () => {
  assert.deepEqual(cropClipOf({ left: 100, top: 200, right: 400, bottom: 260, width: 300, height: 60 }, { width: 1920, height: 1080 }), {
    x: 76,
    y: 176,
    width: 348,
    height: 108,
  });
  // 贴边时不越界
  const edge = cropClipOf({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 }, { width: 1920, height: 1080 });
  assert.equal(edge?.x, 0);
  assert.equal(edge?.y, 0);
  assert.equal(cropClipOf(undefined, { width: 1920, height: 1080 }), undefined);
  assert.equal(cropClipOf({ left: 0, top: 0, right: 4, bottom: 4, width: 4, height: 4 }, { width: 1920, height: 1080 }), undefined);
});
