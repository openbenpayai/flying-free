/**
 * 作品展示服务（Viewer）与 open_viewer：
 * - 作品空间布局（左侧项目列表 / 右侧作品预览、方向、简介、资料、文件），不再展示工作流阶段；
 * - 根页面与项目页 / 状态快照 / 文件路由；
 * - 只读边界（越界、隐藏文件 .project.json / .ff、除 export 外非 GET/HEAD）；
 * - 自动刷新依赖的 revision 随产出物变化；视频 Range 与多项目侧栏卡片；
 * - 导出进度（busy）从 render_video 上报到展示页。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packageRootOf, renderCommand } from "../cli/commands.ts";
import type { ExportOptions, ExportResult, TechnicalCheck } from "../render/export.ts";
import { createViewerService, type ViewerOptions } from "./server.ts";
import { createMcpServer, type JsonRpcResponse, type ToolResult } from "../mcp/server.ts";
import { projectIdOf, recordExport } from "../mcp/state.ts";
import { ExportBusyError, acquireExportLease } from "../project/export-coordinator.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const passTechnicalCheck = (
  width = 1920,
  height = 1080,
  fps = 30,
  durationMs = 5000,
): TechnicalCheck => ({
  status: "pass",
  video: { width, height, fps, durationMs, codec: "h264" },
  audio: { present: false },
  checks: [
    { id: "video-resolution", status: "pass", message: `分辨率 ${width}×${height}（h264）` },
    { id: "video-fps", status: "pass", message: `帧率 ${fps} fps` },
    { id: "video-duration", status: "pass", message: `时长 ${(durationMs / 1000).toFixed(2)}s` },
    { id: "audio-track", status: "pass", message: "页面未声明音频，成片无音轨" },
  ],
});

/** 测试用展示服务：临时端口 + 不读写 ~/.flying-free/viewer.json（避免并行测试抢端口 / 污染真实配置）。 */
const ephemeralViewer = (cwd: string, extra: Partial<ViewerOptions> = {}) =>
  createViewerService({ cwd, port: 0, stateFile: null, ...extra });

const rpc = async (
  server: ReturnType<typeof createMcpServer>,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> => {
  const response = await server.handleMessage({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) });
  assert.ok(response !== null && !Array.isArray(response));
  return response as JsonRpcResponse;
};

const callTool = async (
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> => {
  const response = await rpc(server, "tools/call", { name, arguments: args });
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  return response.result as ToolResult;
};

const textOf = (result: ToolResult): string => {
  const block = result.content.find((item) => item.type === "text");
  assert.ok(block && block.type === "text");
  return block.text;
};

const okJson = <T = Record<string, unknown>>(result: ToolResult): T => {
  assert.notEqual(result.isError, true, `工具调用失败：${textOf(result)}`);
  return JSON.parse(textOf(result)) as T;
};

/** 建项目并保存简报与两个真实草稿（意图驱动：不需要逐项确认）。 */
const reachDirections = async (server: ReturnType<typeof createMcpServer>, project: string, title: string): Promise<void> => {
  okJson(await callTool(server, "create_project", { dir: project, title }));
  okJson(
    await callTool(server, "save_brief", {
      project,
      title,
      summary: "太阳系科普互动演示",
      audience: "小学高年级",
      format: "科普视频",
      canvas: "16:9",
      durationSec: 20,
    }),
  );
  okJson(
    await callTool(server, "save_drafts", {
      project,
      drafts: [
        { id: "A", name: "深空探索", description: "写实星空", recommended: true, html: "<!doctype html><h1>深空探索</h1>" },
        { id: "B", name: "趣味科学", description: "卡通插画", html: "<!doctype html><h1>趣味科学</h1>" },
      ],
    }),
  );
};

interface StateShape {
  projectId: string;
  title: string;
  stage?: unknown;
  status?: unknown;
  brief: { audience?: string; format?: string; summary?: string } | null;
  drafts: { id: string; name: string; file: string; selected?: boolean }[];
  selectedDraft: string | null;
  page: string | null;
  pageVersion: string | null;
  video: string | null;
  videoVersion: string | null;
  videoStale: boolean;
  cover: string | null;
  canvas: string;
  width: number;
  height: number;
  durationSec: number | null;
  busy: { kind: string; progress: number; text?: string } | null;
  files: { path: string; bytes: number }[];
  revision: string;
}

test("open_viewer：启动作品空间，项目页与侧栏索引以作品为中心且不展示工作流", async () => {
  const cwd = await tempDir("ff-viewer-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, viewer: ephemeralViewer(cwd) });
  await reachDirections(server, "solar", "太阳系教学动画");

  const opened = okJson<{
    success: boolean;
    projectId: string;
    url: string;
    port: number;
    reused: boolean;
    previewUrl: string;
  }>(await callTool(server, "open_viewer", { project: "solar" }));
  assert.equal(opened.success, true);
  assert.equal(opened.projectId, "solar");
  assert.equal(opened.previewUrl, opened.url);
  assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/view\/[^/]+\/solar\/$/);

  // 项目页 HTML：React 作品空间壳（同一份前端包按地址解析项目），并在 <head> 注入 key 作用域的 <base>
  const page = await fetch(opened.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  const html = await page.text();
  assert.match(html, /<div id="root"><\/div>/);
  assert.match(html, /<base href="\/view\/[^/]+\/">/);
  const pageBase = /<base href="([^"]+)"/.exec(html)?.[1];
  assert.equal(pageBase, new URL(opened.url).pathname.replace(/solar\/$/, ""));
  // 旧的内联页面脚本已移除：不再出现工作流阶段 / 聊天输入 / 模型密钥配置
  assert.ok(!/需求确认|renderStages|<textarea|contenteditable|apiKey/i.test(html));

  // 状态快照（页面轮询用）：只给展示需要的数据，不暴露阶段 / 选项 / 绝对路径
  const stateResponse = await fetch(`${opened.url}state`);
  assert.equal(stateResponse.status, 200);
  const state = (await stateResponse.json()) as StateShape;
  assert.equal(state.projectId, "solar");
  assert.equal(state.title, "太阳系教学动画");
  assert.equal(state.canvas, "16:9");
  assert.equal(state.width, 1920);
  assert.equal(state.height, 1080);
  assert.equal(state.durationSec, 20);
  assert.equal(state.brief?.audience, "小学高年级");
  assert.equal(state.brief?.format, "科普视频");
  assert.deepEqual(state.drafts.map((draft) => draft.file), ["drafts/A.html", "drafts/B.html"]);
  assert.equal(state.page, null);
  assert.equal(state.video, null);
  assert.equal(state.videoStale, false);
  assert.equal(state.cover, null);
  assert.equal(state.busy, null);
  assert.ok(state.revision.length > 0);
  assert.ok(state.files.some((file) => file.path === "drafts/A.html"));
  assert.ok(!state.files.some((file) => file.path.startsWith(".")), "隐藏文件不进展示列表");
  for (const legacyKey of ["stage", "status", "decision", "hint", "nextInstruction"] as const) {
    assert.equal((state as unknown as Record<string, unknown>)[legacyKey], undefined, `展示状态不应包含 ${legacyKey}`);
  }
  const stateText = JSON.stringify(state);
  assert.ok(!stateText.includes("regenerate"), "只读展示不暴露用户选择卡片 / 选项");
  assert.ok(!stateText.includes(cwd), "不暴露本机绝对路径");

  // 草稿文件可直接在 iframe 中加载
  const draft = await fetch(`${opened.url}file/drafts/A.html`);
  assert.equal(draft.status, 200);
  assert.match(draft.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await draft.text(), /深空探索/);

  // 根页面（作品空间首页）：同一个前端壳，自动进入最近项目；projects.json 提供侧栏卡片与应用信息
  const indexUrl = opened.url.replace(/solar\/$/, "");
  const indexPage = await fetch(indexUrl);
  assert.equal(indexPage.status, 200);
  const indexHtml = await indexPage.text();
  assert.match(indexHtml, /<div id="root"><\/div>/);
  assert.equal(/<base href="([^"]+)"/.exec(indexHtml)?.[1], new URL(indexUrl).pathname);
  const projectsJson = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
    app?: { version?: string; workCwd?: string; workDirLabel?: string };
    projects: {
      projectId: string;
      title: string;
      hasPage: boolean;
      hasVideo: boolean;
      draftCount: number;
      format: string | null;
      durationSec: number | null;
      canvas: string | null;
      thumbnail: string | null;
      busy: unknown;
      stage?: unknown;
    }[];
  };
  assert.equal(projectsJson.projects.length, 1);
  assert.equal(projectsJson.projects[0]?.projectId, "solar");
  assert.equal(projectsJson.projects[0]?.title, "太阳系教学动画");
  assert.equal(projectsJson.projects[0]?.hasPage, false);
  assert.equal(projectsJson.projects[0]?.hasVideo, false);
  assert.equal(projectsJson.projects[0]?.draftCount, 2);
  assert.equal(projectsJson.projects[0]?.format, "科普视频");
  assert.equal(projectsJson.projects[0]?.durationSec, 20);
  assert.equal(projectsJson.projects[0]?.canvas, "16:9");
  assert.equal(projectsJson.projects[0]?.thumbnail, null);
  assert.equal(projectsJson.projects[0]?.busy, null);
  assert.equal(projectsJson.projects[0]?.stage, undefined);
  // 工作目录轻量入口与「关于」需要的信息随 projects.json 一起下发
  assert.equal(projectsJson.app?.workCwd, cwd);
  assert.ok(projectsJson.app?.workDirLabel && projectsJson.app.workDirLabel.length > 0);
  assert.match(projectsJson.app?.version ?? "", /^\d+\.\d+\.\d+/);

  // 复用同一个展示服务（端口不变）
  const second = okJson<{ url: string; port: number; reused: boolean }>(
    await callTool(server, "open_viewer", { project: "solar" }),
  );
  assert.equal(second.port, opened.port);
  assert.equal(second.url, opened.url);
  assert.equal(second.reused, true);

  // 后续工具结果自动带上 previewUrl，宿主 Agent 不用每次重新 open
  const afterOpen = okJson<{ previewUrl?: string; stage?: unknown }>(await callTool(server, "get_project_state", { project: "solar" }));
  assert.equal(afterOpen.previewUrl, opened.url);
  assert.equal(afterOpen.stage, undefined);

  // 多项目：目录里第二个项目也会出现在侧栏索引里（按最近更新时间排序）
  await reachDirections(server, "lunar", "月球运动演示");
  const cards2 = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
    projects: { projectId: string; title: string }[];
  };
  assert.deepEqual(cards2.projects.map((card) => card.projectId).sort(), ["lunar", "solar"]);
});

test("展示服务只读边界：隐藏文件与越界拒绝、非 GET/HEAD 405、下载与视频 Range", async () => {
  const cwd = await tempDir("ff-viewer-sec-");
  const projectDir = join(cwd, "demo");
  await mkdir(join(projectDir, "assets"), { recursive: true });
  await mkdir(join(projectDir, ".ff", "state"), { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "演示", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>Demo</h1>");
  await writeFile(join(projectDir, "assets", "style.css"), "body{color:red}");
  await writeFile(join(projectDir, "result.mp4"), Buffer.from("0123456789abcdef"));
  await writeFile(join(projectDir, ".ff", "state", "workflow-state.json"), JSON.stringify({ version: 1, stage: "revise", enteredAt: 0, runsInStage: 0, draftsReady: false, recent: [], revision: 0 }));

  const viewer = ephemeralViewer(cwd);
  try {
    const opened = await viewer.open(projectDir);
    assert.match(opened.url, /\/demo\/$/);
    assert.equal(viewer.urlOf("demo"), opened.url);

    // 页面与相对资源
    assert.equal((await fetch(`${opened.url}file/page.html`)).status, 200);
    const css = await fetch(`${opened.url}file/assets/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
    const cssText = await css.text();

    // 隐藏文件 / 状态目录一律拒绝
    for (const path of [".project.json", ".ff/state/workflow-state.json", "assets/%2e%2e/%2e%2e/etc/passwd"]) {
      const response = await fetch(`${opened.url}file/${path}`);
      assert.ok([400, 403, 404].includes(response.status), `${path} 不应被开放：${response.status}`);
    }
    // 越出项目目录
    const escape = await fetch(`${opened.url}file/%2e%2e%2foutside.txt`);
    assert.ok([400, 403].includes(escape.status));

    // 只读：POST / PUT 一律 405
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await fetch(`${opened.url}state`, { method });
      assert.equal(response.status, 405);
    }

    // 下载头
    const download = await fetch(`${opened.url}file/page.html?download=1`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);
    // 作品 HTML（预览与下载）注入播放运行时：iframe 可被 Viewer 驱动，独立 HTML 也能播放 / 翻页
    const downloadHtml = await download.text();
    assert.match(downloadHtml, /data-ff-player="1"/);
    assert.equal(downloadHtml.split('data-ff-player="1"').length - 1, 1, "只注入一次");
    const servedHtml = await (await fetch(`${opened.url}file/page.html`)).text();
    assert.match(servedHtml, /data-ff-player="1"/);
    assert.equal(servedHtml.split('data-ff-player="1"').length - 1, 1);
    assert.ok(!cssText.includes("data-ff-player"), "非 HTML 资源不注入");

    // 视频 Range：浏览器播放器拖动进度需要 206
    const range = await fetch(`${opened.url}file/result.mp4`, { headers: { range: "bytes=2-5" } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), "bytes 2-5/16");
    assert.equal(range.headers.get("accept-ranges"), "bytes");
    assert.equal(await range.text(), "2345");

    // 历史版本接口已移除：/version/<n> 404；key 错误 404
    assert.equal((await fetch(`${opened.url}version/99`)).status, 404);
    const wrong = `${opened.url.replace(/\/view\/[^/]+/, "/view/wrong-key")}state`;
    assert.equal((await fetch(wrong)).status, 404);

    // 状态快照：页 / 成片版本戳都有，画幅尺寸来自画幅预设，不带工作流阶段
    const state = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
    assert.equal(state.page, "page.html");
    assert.ok(state.pageVersion);
    assert.equal(state.video, "result.mp4");
    assert.ok(state.videoVersion);
    assert.equal(state.canvas, "16:9");
    assert.equal(state.width, 1920);
    assert.equal(state.height, 1080);
    assert.equal(state.busy, null);
    assert.equal(state.stage, undefined);

    // busy 进度只存在内存：上报后 state 与 projects.json 都能看到，清除后恢复
    viewer.setBusy("demo", { kind: "export", progress: 68, text: "渲染 68 帧" });
    const busyState = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
    assert.deepEqual(busyState.busy, { kind: "export", progress: 68, text: "渲染 68 帧" });
    const indexUrl = opened.url.replace(/demo\/$/, "");
    const busyCards = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
      projects: { projectId: string; busy: { progress: number } | null }[];
    };
    assert.equal(busyCards.projects[0]?.busy?.progress, 68);
    viewer.setBusy("demo", null);
    const calmState = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
    assert.equal(calmState.busy, null);
  } finally {
    await viewer.close();
  }
});

test("共享 Viewer：viewer.json 让第二个进程复用同一地址，宿主退出后自动接管同一端口", async () => {
  const cwd = await tempDir("ff-viewer-shared-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "共享演示", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>shared</h1>");
  const stateDir = await tempDir("ff-viewer-state-");
  const stateFile = join(stateDir, "viewer.json");

  // A 用 0 端口起（测试不抢 31415），实际端口写回 viewer.json
  const a = createViewerService({ cwd, port: 0, stateFile });
  const openedA = await a.open(projectDir, "demo");
  assert.equal(openedA.reused, false);
  assert.ok(openedA.port > 0);
  const saved = JSON.parse(await readFile(stateFile, "utf8")) as { port: number; key: string };
  assert.equal(saved.port, openedA.port);
  assert.ok(saved.key.length >= 16);
  if (process.platform !== "win32") assert.equal((await stat(stateFile)).mode & 0o777, 0o600);

  // B 用 viewer.json 里的端口 + 同一个 key：命中 EADDRINUSE 后探活复用同一地址
  const b = createViewerService({ cwd, port: saved.port, stateFile });
  const openedB = await b.open(projectDir, "demo");
  assert.equal(openedB.url, openedA.url);
  assert.equal(openedB.port, openedA.port);
  assert.equal(openedB.reused, true);
  const sharedState = await fetch(`${openedB.url}state`);
  assert.equal(sharedState.status, 200);
  await sharedState.arrayBuffer();

  // 宿主退出：B 再 open 时能自己接管同一端口 / 同一地址
  await a.close();
  const reopened = await b.open(projectDir, "demo");
  assert.equal(reopened.url, openedA.url);
  assert.equal(reopened.reused, false);
  const state = (await (await fetch(`${reopened.url}state`)).json()) as StateShape;
  assert.equal(state.title, "共享演示");
  await b.close();
});

test("展示自动刷新：页面修改 / 导出成片后 revision 与内容随之变化，不再生成历史版本", async () => {
  const cwd = await tempDir("ff-viewer-refresh-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, viewer: ephemeralViewer(cwd) });

  // 从草稿开始：建项目 → 保存草稿（无需选稿确认）→ 打开展示页
  await reachDirections(server, "solar", "太阳系教学动画");
  const opened = okJson<{ url: string }>(await callTool(server, "open_viewer", { project: "solar" }));

  const before = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.equal(before.page, null);
  assert.equal((before as unknown as { versions?: unknown }).versions, undefined, "状态快照不再暴露历史版本列表");
  assert.equal(before.drafts.length, 2);

  // 写第一版 page.html → revision 变化，不返回历史版本号
  const written = okJson<{ version?: unknown }>(
    await callTool(server, "write_page", { project: "solar", content: "<!doctype html><h1>V1</h1>" }),
  );
  assert.equal(written.version, undefined);
  const afterV1 = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.notEqual(afterV1.revision, before.revision);
  assert.equal(afterV1.page, "page.html");
  assert.ok(afterV1.pageVersion, "页面修改时间戳仍用于预览缓存刷新");

  // 改第二版 → revision 与 pageVersion 变化，页面内容更新
  const edited = okJson<{ version?: unknown }>(
    await callTool(server, "edit_page", { project: "solar", old_text: "V1", new_text: "V2" }),
  );
  assert.equal(edited.version, undefined);
  const afterV2 = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.notEqual(afterV2.revision, afterV1.revision);
  assert.notEqual(afterV2.pageVersion, afterV1.pageVersion);
  assert.match(await (await fetch(`${opened.url}file/page.html`)).text(), /V2/);
  // 历史版本独立预览路由已删除
  assert.equal((await fetch(`${opened.url}version/1`)).status, 404);
  assert.equal((await fetch(`${opened.url}version/2`)).status, 404);

  // 导出成片（写入 mp4 文件模拟完成）→ video 出现在状态与文件列表
  await writeFile(join(cwd, "solar", "太阳系教学动画.mp4"), Buffer.from("fake-mp4"));
  const afterVideo = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.notEqual(afterVideo.revision, afterV2.revision);
  assert.equal(afterVideo.video, "太阳系教学动画.mp4");
  assert.ok(afterVideo.videoVersion);
  assert.equal(afterVideo.videoStale, false, "页面未再改动，成片不算过期");
  assert.ok(afterVideo.files.some((file) => file.path === "太阳系教学动画.mp4"));

  // 断开后 fetch 失败不崩（页面侧显示连接中断重试，这里只验证服务仍能响应）
  assert.equal((await fetch(`${opened.url}state`)).status, 200);
});

test("成片与页面版本关联：改稿后 videoStale=true；cover.jpg 作为侧栏缩略图与视频封面", async () => {
  const cwd = await tempDir("ff-viewer-stale-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, viewer: ephemeralViewer(cwd) });
  await reachDirections(server, "earth", "地球有多重？");
  const projectDir = join(cwd, "earth");

  okJson(await callTool(server, "write_page", { project: "earth", content: "<!doctype html><h1>V1</h1>" }));
  await writeFile(join(projectDir, "cover.jpg"), Buffer.from("cover-bytes"));
  await writeFile(join(projectDir, "preview.jpg"), Buffer.from("sheet-bytes"));
  await writeFile(join(projectDir, "earth.mp4"), Buffer.from("mp4-bytes"));
  await recordExport(projectDir, { mp4: "earth.mp4", durationMs: 20000 });

  const opened = okJson<{ url: string }>(await callTool(server, "open_viewer", { project: "earth" }));
  const fresh = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.equal(fresh.video, "earth.mp4");
  assert.equal(fresh.videoStale, false);
  assert.equal(fresh.cover, "cover.jpg");

  // 侧栏缩略图优先用 cover.jpg（自检拼图 preview.jpg 只是备选）
  const indexUrl = opened.url.replace(/earth\/$/, "");
  const cards = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
    projects: { projectId: string; thumbnail: string | null }[];
  };
  assert.equal(cards.projects[0]?.thumbnail, "cover.jpg");

  // 页面在导出后又改过：成片标为旧版本
  okJson(await callTool(server, "edit_page", { project: "earth", old_text: "V1", new_text: "V2" }));
  const stale = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.equal(stale.video, "earth.mp4");
  assert.equal(stale.videoStale, true);

  // 过期提示与「最新预览 / 上次成片」切换由前端根据 state.videoStale 渲染（见 web/src/viewer/ViewerApp.test.tsx）；
  // 服务端这里只保证项目页仍返回同一份作品空间壳
  const staleHtml = await (await fetch(opened.url)).text();
  assert.match(staleHtml, /<div id="root"><\/div>/);

  // 重新导出（记录当前页面摘要）→ 成片不再过期
  await recordExport(projectDir, { mp4: "earth.mp4", durationMs: 20000 });
  const reexported = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.equal(reexported.videoStale, false);
  const freshCards = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
    projects: { projectId: string; thumbnail: string | null }[];
  };
  assert.equal(freshCards.projects[0]?.thumbnail, "cover.jpg");
});

test("导出进度：render_video 期间展示页 state.busy 有百分比与文案，结束后清空", async () => {
  const cwd = await tempDir("ff-viewer-busy-");
  let viewerUrl = "";
  let indexUrl = "";
  const during: ({ kind: string; progress: number; text?: string } | null)[] = [];
  const cardProbe: { busy: { progress: number } | null } = { busy: null };

  const fakeExport = async (options: ExportOptions): Promise<ExportResult> => {
    options.onProgress?.({ phase: "render", done: 1, total: 4, text: "渲染 1 / 4 帧" });
    const liveState = (await (await fetch(`${viewerUrl}state`)).json()) as StateShape;
    during.push(liveState.busy);
    const cards = (await (await fetch(`${indexUrl}projects.json`)).json()) as {
      projects: { busy: { progress: number } | null }[];
    };
    cardProbe.busy = cards.projects[0]?.busy ?? null;
    options.onProgress?.({ phase: "encode", done: 4, total: 4, text: "编码中…" });
    return {
      mp4: options.output ?? "mass.mp4",
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 20000,
      totalFrames: 600,
      bytes: 54321,
      durationSource: "data-duration",
      warnings: [],
      elapsedMs: 50,
      fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
      technicalCheck: passTechnicalCheck(1920, 1080, 30, 20000),
    };
  };
  const probeRender: typeof renderCommand = (options) => renderCommand({ ...options, runExport: fakeExport });
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, viewer: ephemeralViewer(cwd), commands: { render: probeRender } });

  await callTool(server, "create_project", { dir: "earth", title: "地球有多重？" });
  await callTool(server, "write_page", { project: "earth", content: "<!doctype html><h1>地球有多重？</h1>" });
  const opened = okJson<{ url: string }>(await callTool(server, "open_viewer", { project: "earth" }));
  viewerUrl = opened.url;
  indexUrl = opened.url.replace(/earth\/$/, "");

  const rendered = okJson<{ output: string; width: number; fps: number; previewUrl?: string }>(
    await callTool(server, "render_video", { project: "earth", output: "mass.mp4", fps: 30 }),
  );
  assert.equal(rendered.output, "mass.mp4");
  assert.equal(rendered.width, 1920);
  assert.equal(rendered.fps, 30);
  assert.equal(rendered.previewUrl, opened.url);

  assert.equal(during.length, 1);
  const busy = during[0];
  assert.ok(busy !== null && busy !== undefined, "导出期间应上报 busy");
  assert.equal(busy.kind, "export");
  assert.ok(busy.progress > 0 && busy.progress < 100, `导出中进度应在 0–100 之间：${busy.progress}`);
  assert.equal(busy.text, "渲染 1 / 4 帧");
  assert.ok(cardProbe.busy !== null && cardProbe.busy.progress === busy.progress, "侧栏卡片也应带上导出进度");

  const after = (await (await fetch(`${opened.url}state`)).json()) as StateShape;
  assert.equal(after.busy, null, "导出结束后清空 busy");
});

test("展示服务：cwd 下没有登记的项目目录不允许访问，项目 id 校验挡住穿越", async () => {
  const cwd = await tempDir("ff-viewer-cwd-");
  await mkdir(join(cwd, "not-a-project"), { recursive: true });
  const viewer = ephemeralViewer(cwd);
  try {
    const opened = await viewer.open(cwd);
    assert.match(opened.url, /\//);
    // 没有 .project.json / .ff 的目录不算项目
    const state = await fetch(`${opened.url}../not-a-project/state`);
    assert.equal(state.status, 404);
    // 非法项目 id
    const bad = await fetch(`${opened.url}../..%2fetc/state`);
    assert.ok([400, 404].includes(bad.status));
  } finally {
    await viewer.close();
  }
});

test("展示服务托管作品空间前端：key 门控静态资源、注入 base、拒绝越界资源名", async () => {
  const cwd = await tempDir("ff-viewer-assets-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "前端托管", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>page</h1>");
  const dist = await tempDir("ff-viewer-dist-");
  await mkdir(join(dist, "assets"), { recursive: true });
  await writeFile(
    join(dist, "viewer.html"),
    '<!doctype html><html><head><title>FF</title></head><body><div id="root"></div><script type="module" src="./assets/viewer-abc.js"></script></body></html>',
  );
  await writeFile(join(dist, "assets", "viewer-abc.js"), "console.log('viewer bundle')");
  const viewer = createViewerService({ cwd, port: 0, stateFile: null, viewerDist: dist });
  try {
    const opened = await viewer.open(projectDir);
    const keyPath = new URL(opened.url).pathname.replace(/demo\/$/, "");
    const assetsUrl = `http://127.0.0.1:${opened.port}/view/${keyPath.split("/")[2]}/assets/`;

    // 项目页与根页面都返回同一份构建产物，base 指向 key 根
    for (const url of [opened.url, `http://127.0.0.1:${opened.port}${keyPath}`]) {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.match(html, /<div id="root"><\/div>/);
      assert.ok(html.includes(`<base href="${keyPath}">`));
      assert.match(html, /assets\/viewer-abc\.js/);
    }

    // 静态资源：相对路径解析到 key 下的 assets
    const asset = await fetch(`${assetsUrl}viewer-abc.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type") ?? "", /javascript/);
    assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
    assert.equal(await asset.text(), "console.log('viewer bundle')");

    // 资源名不能穿越 / 带路径，key 错误或 POST 也拒绝
    for (const bad of ["missing.js", "..%2Fviewer.html", "nested%2Fapp.js"]) {
      assert.equal((await fetch(`${assetsUrl}${bad}`)).status, 404, bad);
    }
    const wrongKey = `http://127.0.0.1:${opened.port}/view/wrong-key/assets/viewer-abc.js`;
    assert.equal((await fetch(wrongKey)).status, 404);
    assert.equal((await fetch(`${assetsUrl}viewer-abc.js`, { method: "POST" })).status, 405);
  } finally {
    await viewer.close();
  }
});

test("projectIdOf 辅助返回目录名", () => {
  assert.equal(projectIdOf("/tmp/x/solar"), "solar");
});

test("状态与项目列表支持 ETag 条件请求，内容变化后返回新版本", async () => {
  const cwd = await tempDir("ff-viewer-etag-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "缓存验证", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>v1</h1>");
  const viewer = ephemeralViewer(cwd);
  try {
    const opened = await viewer.open(projectDir, "demo");
    const stateUrl = `${opened.url}state`;
    const projectsUrl = opened.url.replace(/demo\/$/, "projects.json");

    const state = await fetch(stateUrl);
    const stateEtag = state.headers.get("etag");
    assert.ok(stateEtag, "state 应返回 ETag");
    assert.match(state.headers.get("cache-control") ?? "", /no-cache/);
    const stateCached = await fetch(stateUrl, { headers: { "if-none-match": stateEtag } });
    assert.equal(stateCached.status, 304);

    const projects = await fetch(projectsUrl);
    const projectsEtag = projects.headers.get("etag");
    assert.ok(projectsEtag, "projects.json 应返回 ETag");
    const projectsCached = await fetch(projectsUrl, { headers: { "if-none-match": projectsEtag } });
    assert.equal(projectsCached.status, 304);

    await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>version two with more bytes</h1>");
    const changedState = await fetch(stateUrl);
    assert.equal(changedState.status, 200);
    assert.notEqual(changedState.headers.get("etag"), stateEtag);
    const changedProjects = await fetch(projectsUrl);
    assert.equal(changedProjects.status, 200);
    assert.notEqual(changedProjects.headers.get("etag"), projectsEtag);
  } finally {
    await viewer.close();
  }
});

test("跨 MCP / Viewer 导出互斥：已有项目导出锁时 POST /export 返回 EXPORT_BUSY", async () => {
  const cwd = await tempDir("ff-viewer-lock-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "锁验证", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>demo</h1>");
  const viewer = ephemeralViewer(cwd);
  const lease = await acquireExportLease(projectDir, { kind: "export", progress: 1, text: "MCP 正在导出" });
  try {
    const opened = await viewer.open(projectDir, "demo");
    await assert.rejects(
      () => acquireExportLease(projectDir, { kind: "export", progress: 1, text: "重复导出" }),
      (error: unknown) => error instanceof ExportBusyError,
    );
    const conflict = await fetch(`${opened.url}export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { error: string }).error, "EXPORT_BUSY");
  } finally {
    await lease.finish(null);
    await viewer.close();
  }
});

test("共享 Viewer：第二个进程复用同一地址时，POST /export 也能走到托管进程完成导出", async () => {
  const cwd = await tempDir("ff-viewer-shared-export-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "共享导出", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>shared export</h1>");
  const stateDir = await tempDir("ff-viewer-shared-export-state-");
  const stateFile = join(stateDir, "viewer.json");

  const runExport = async (options: ExportOptions): Promise<ExportResult> => {
    options.onProgress?.({ phase: "render", done: 1, total: 1, text: "渲染 1 / 1 帧" });
    const output = options.output ?? "out.mp4";
    await writeFile(join(options.projectDir, output), Buffer.from("shared-mp4"));
    return {
      mp4: output,
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 5000,
      totalFrames: 150,
      bytes: 10,
      durationSource: "data-duration",
      warnings: [],
      elapsedMs: 5,
      fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
      technicalCheck: passTechnicalCheck(1920, 1080, 30, 5000),
    };
  };
  const a = createViewerService({ cwd, port: 0, stateFile, runExport });
  let b: ReturnType<typeof createViewerService> | undefined;
  try {
    const openedA = await a.open(projectDir, "demo");
    const saved = JSON.parse(await readFile(stateFile, "utf8")) as { port: number };
    b = createViewerService({ cwd, port: saved.port, stateFile });
    const openedB = await b.open(projectDir, "demo");
    assert.equal(openedB.url, openedA.url);
    assert.equal(openedB.reused, true);

    const accepted = await fetch(`${openedB.url}export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
    });
    assert.equal(accepted.status, 202);
    const deadline = Date.now() + 3000;
    let done: { exports: { specKey: string; mp4: string }[]; busy: unknown } | null = null;
    while (Date.now() < deadline) {
      const state = (await (await fetch(`${openedB.url}state`)).json()) as {
        exports: { specKey: string; mp4: string }[];
        busy: unknown;
      };
      if (state.busy === null && state.exports.length > 0) {
        done = state;
        break;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    assert.ok(done, "共享 Viewer 导出完成后 state.exports 应出现该规格");
    assert.equal(done.exports[0]?.specKey, "16x9-1080p");
    const file = await readFile(join(projectDir, done.exports[0]?.mp4 ?? ""));
    assert.equal(file.toString(), "shared-mp4");
  } finally {
    await b?.close();
    await a.close();
  }
});

test("展示页自助导出：POST /export 按规格独立出片、上报进度、记录多规格成片并做同源 / 参数 / 并发校验", async () => {
  const cwd = await tempDir("ff-viewer-export-");
  const projectDir = join(cwd, "demo");
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, ".project.json"), JSON.stringify({ id: "demo", title: "导出演示", canvas: "16:9" }));
  await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>Demo</h1>");

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: ExportOptions[] = [];
  const runExport = async (options: ExportOptions): Promise<ExportResult> => {
    calls.push(options);
    options.onProgress?.({ phase: "render", done: 1, total: 4, text: "渲染 1 / 4 帧" });
    await gate;
    const output = options.output ?? "out.mp4";
    await writeFile(join(options.projectDir, output), Buffer.from("fake-mp4-bytes"));
    return {
      mp4: output,
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 8000,
      totalFrames: 240,
      bytes: 14,
      durationSource: "data-duration",
      warnings: [],
      elapsedMs: 10,
      fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
      technicalCheck: passTechnicalCheck(1920, 1080, 30, 8000),
    };
  };
  const viewer = ephemeralViewer(cwd, { runExport });
  try {
    const opened = await viewer.open(projectDir, "demo");
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${opened.url}export`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });

    // 导出只接受 POST；参数 / 来源不合法直接拒绝
    assert.equal((await fetch(`${opened.url}export`)).status, 405);
    const invalidSpec = await post({ ratio: "21:9", resolution: "1080p" });
    assert.equal(invalidSpec.status, 400);
    assert.equal(((await invalidSpec.json()) as { error: string }).error, "INVALID_SPEC");
    const badOrigin = await post({ ratio: "16:9", resolution: "1080p" }, { origin: "http://evil.example" });
    assert.equal(badOrigin.status, 403);
    assert.equal(((await badOrigin.json()) as { error: string }).error, "BAD_ORIGIN");

    // 正常发起导出：202 + 异步任务，state.busy 带规格与进度
    const accepted = await post({ ratio: "16:9", resolution: "1080p" });
    assert.equal(accepted.status, 202);
    const acceptedBody = (await accepted.json()) as { accepted: boolean; specKey: string; output: string; width: number; height: number };
    assert.equal(acceptedBody.accepted, true);
    assert.equal(acceptedBody.specKey, "16x9-1080p");
    assert.equal(acceptedBody.width, 1920);
    assert.equal(acceptedBody.height, 1080);
    assert.match(acceptedBody.output, /-16x9-1080p\.mp4$/);
    assert.equal(calls[0]?.canvas && typeof calls[0].canvas === "object" ? calls[0].canvas.width : 0, 1920);

    const running = (await (await fetch(`${opened.url}state`)).json()) as StateShape & {
      busy: { specKey?: string; ratio?: string; resolution?: string; progress: number } | null;
    };
    assert.equal(running.busy?.specKey, "16x9-1080p");
    assert.equal(running.busy?.ratio, "16:9");
    assert.ok((running.busy?.progress ?? 0) > 0, "导出中应上报进度");

    // 导出进行中再点导出：409，不启动第二个任务
    const busyConflict = await post({ ratio: "16:9", resolution: "1080p" });
    assert.equal(busyConflict.status, 409);
    assert.equal(((await busyConflict.json()) as { error: string }).error, "EXPORT_BUSY");
    assert.equal(calls.length, 1);

    release();
    let finished: (StateShape & { exports: { specKey: string; label: string; mp4: string; stale: boolean }[] }) | null = null;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const state = (await (await fetch(`${opened.url}state`)).json()) as StateShape & {
        exports: { specKey: string; label: string; mp4: string; stale: boolean }[];
      };
      if (state.busy === null && state.exports.length > 0) {
        finished = state;
        break;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    assert.ok(finished, "导出完成后 state.exports 应出现该规格");
    assert.equal(finished.exports[0]?.specKey, "16x9-1080p");
    assert.equal(finished.exports[0]?.label, "16:9 横屏 · 1080P");
    assert.equal(finished.exports[0]?.stale, false);
    assert.match(finished.exports[0]?.mp4 ?? "", /-16x9-1080p\.mp4$/);
    const download = await fetch(`${opened.url}file/${encodeURIComponent(finished.exports[0]?.mp4 ?? "")}?download=1`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);

    // 页面再改：已导出规格标为过期
    await writeFile(join(projectDir, "page.html"), "<!doctype html><h1>Demo V2</h1>");
    const stale = (await (await fetch(`${opened.url}state`)).json()) as {
      exports: { stale: boolean }[];
    };
    assert.equal(stale.exports[0]?.stale, true);

    // 只有项目没有 page.html：拒绝导出
    const emptyDir = join(cwd, "empty");
    await mkdir(emptyDir, { recursive: true });
    await writeFile(join(emptyDir, ".project.json"), JSON.stringify({ id: "empty", title: "空项目" }));
    const emptyOpened = await viewer.open(emptyDir, "empty");
    const noPage = await fetch(`${emptyOpened.url}export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio: "16:9", resolution: "1080p" }),
    });
    assert.equal(noPage.status, 400);
    assert.equal(((await noPage.json()) as { error: string }).error, "NO_PAGE");
  } finally {
    await viewer.close();
  }
});
