import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packageRootOf } from "../core/commands.ts";
import { createMcpServer, TOOLS, type JsonRpcResponse, type ToolResult } from "./server.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const rpc = async (
  server: ReturnType<typeof createMcpServer>,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> => {
  const response = await server.handleMessage({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) });
  assert.ok(response !== null && !Array.isArray(response));
  return response;
};

const callTool = async (
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> => {
  const response = await rpc(server, "tools/call", { name, arguments: args });
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  assert.ok(response.result !== undefined);
  return response.result as ToolResult;
};

const textOf = (result: ToolResult): string =>
  result.content
    .filter((item): item is Extract<ToolResult["content"][number], { type: "text" }> => item.type === "text")
    .map((item) => item.text)
    .join("\n");

const okJson = <T>(result: ToolResult): T => {
  assert.equal(result.isError, undefined, textOf(result));
  const text = textOf(result);
  return JSON.parse(text.slice(0, text.lastIndexOf("\n}") + 2)) as T;
};

test("MCP schema：manage_scenes / manage_captions 支持 detail=summary", () => {
  for (const name of ["manage_scenes", "manage_captions"]) {
    const tool = TOOLS.find((item) => item.name === name);
    assert.ok(tool, `缺少工具 ${name}`);
    const detail = (tool.inputSchema.properties as Record<string, { enum?: string[] }>).detail;
    assert.deepEqual(detail?.enum, ["summary", "compact", "full"]);
  }
});

test("manage_scenes：detail=summary 只返回变更摘要、总时长、场景数与冲突，文本量较默认降低 70% 以上", async () => {
  const cwd = await tempDir("ff-mcp-scene-summary-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "scene-summary" });
  for (const id of ["hook", "context", "demo", "ending"]) {
    await callTool(server, "manage_scenes", {
      project: "scene-summary",
      action: "upsert",
      id,
      name: `场景 ${id}`,
      durationMs: 2400,
      html: `<section><h2>${id}</h2><p>content</p></section>`,
      assets: ["assets/a.png", "assets/b.mp3"],
      narration: [],
    });
  }
  await callTool(server, "manage_scenes", {
    project: "scene-summary",
    action: "configure",
    title: "摘要测试",
    music: { path: "assets/bgm.mp3", gainDb: -18, duckDb: -9, fadeInMs: 0, fadeOutMs: 0 },
    sounds: [
      { id: "s1", path: "assets/s1.wav", sceneId: "hook", atMs: 100, gainDb: -6, fadeInMs: 0, fadeOutMs: 0 },
      { id: "s2", path: "assets/s2.wav", sceneId: "ending", atMs: 100, gainDb: -6, fadeInMs: 0, fadeOutMs: 0 },
    ],
  });

  // 旧契约：不传 detail 仍返回 result / composition / timeline
  const legacy = okJson<{ success: boolean; result?: unknown; composition?: { scenes: unknown[] }; timeline?: { scenes: unknown[] } }>(
    await callTool(server, "manage_scenes", {
      project: "scene-summary",
      action: "update",
      id: "demo",
      name: "演示",
    }),
  );
  assert.equal(legacy.success, true);
  assert.ok(legacy.result !== undefined);
  assert.equal(legacy.composition?.scenes.length, 4);
  assert.equal(legacy.timeline?.scenes.length, 4);

  // 新增 summary：只有变更摘要、总时长、场景数与冲突
  const summaryResult = await callTool(server, "manage_scenes", {
    project: "scene-summary",
    action: "update",
    id: "demo",
    name: "演示 2",
    detail: "summary",
  });
  const summary = okJson<{
    success: boolean;
    action: string;
    sceneId: string;
    durationMs: number;
    sceneCount: number;
    conflicts: unknown[];
    result?: unknown;
    composition?: unknown;
    timeline?: unknown;
  }>(summaryResult);
  assert.equal(summary.success, true);
  assert.equal(summary.action, "update");
  assert.equal(summary.sceneId, "demo");
  assert.equal(summary.durationMs, 9600);
  assert.equal(summary.sceneCount, 4);
  assert.deepEqual(summary.conflicts, []);
  assert.equal(summary.result, undefined);
  assert.equal(summary.composition, undefined);
  assert.equal(summary.timeline, undefined);
  const reduction = 1 - textOf(summaryResult).length / textOf(
    await callTool(server, "manage_scenes", { project: "scene-summary", action: "update", id: "demo", name: "演示" }),
  ).length;
  assert.ok(reduction >= 0.7, `场景修改摘要文本量只降低 ${(reduction * 100).toFixed(1)}%，目标 ≥ 70%`);

  // 冲突也照样返回，不隐藏阻塞信息
  const conflict = okJson<{ sceneCount: number; conflicts: Array<{ code: string; message: string }> }>(
    await callTool(server, "manage_scenes", {
      project: "scene-summary",
      action: "update",
      id: "demo",
      narration: ["missing-voice"],
      detail: "summary",
    }),
  );
  assert.ok(conflict.conflicts.some((item) => item.code === "missing_narration" && item.message.length > 0));
});

test("manage_captions：detail=summary 修改 / 删除单条字幕不重复返回全部字幕，旧调用保持不变", async () => {
  const cwd = await tempDir("ff-mcp-caption-summary-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "caption-summary" });
  for (let index = 1; index <= 4; index += 1) {
    await callTool(server, "manage_captions", {
      project: "caption-summary",
      action: "upsert",
      id: `c${index}`,
      text: `第 ${index} 条字幕`,
      startMs: (index - 1) * 1000,
      endMs: index * 1000 - 100,
    });
  }
  const legacy = okJson<{ success: boolean; cues: Array<{ id: string }> }>(
    await callTool(server, "manage_captions", {
      project: "caption-summary",
      action: "upsert",
      id: "c5",
      text: "第五条字幕",
      startMs: 4100,
      endMs: 4900,
    }),
  );
  assert.equal(legacy.cues.length, 5);

  const upserted = okJson<{
    success: boolean;
    action: string;
    cue: { id: string; text: string; startMs: number; endMs: number };
    count: number;
    cues?: unknown;
  }>(
    await callTool(server, "manage_captions", {
      project: "caption-summary",
      action: "upsert",
      id: "c3",
      text: "第三条字幕（改字）",
      startMs: 2000,
      endMs: 2900,
      detail: "summary",
    }),
  );
  assert.equal(upserted.success, true);
  assert.equal(upserted.action, "upsert");
  assert.equal(upserted.cue.id, "c3");
  assert.equal(upserted.cue.text, "第三条字幕（改字）");
  assert.equal(upserted.count, 5);
  assert.equal(upserted.cues, undefined, "summary 不重复返回全部字幕");

  const listed = okJson<{ success: boolean; action: string; count: number; cues?: unknown }>(
    await callTool(server, "manage_captions", { project: "caption-summary", action: "list", detail: "summary" }),
  );
  assert.equal(listed.action, "list");
  assert.equal(listed.count, 5);
  assert.equal(listed.cues, undefined);

  const removed = okJson<{ success: boolean; action: string; removedId: string; count: number; cues?: unknown }>(
    await callTool(server, "manage_captions", {
      project: "caption-summary",
      action: "remove",
      id: "c5",
      detail: "summary",
    }),
  );
  assert.equal(removed.action, "remove");
  assert.equal(removed.removedId, "c5");
  assert.equal(removed.count, 4);
  assert.equal(removed.cues, undefined);

  // export 仍返回完整内容
  const exported = okJson<{ success: boolean; format: string; content: string }>(
    await callTool(server, "manage_captions", { project: "caption-summary", action: "export", format: "srt", detail: "summary" }),
  );
  assert.equal(exported.format, "srt");
  assert.match(exported.content, /第三条字幕（改字）/);
});

test("manage_captions：upsert 未传 id 时 summary 返回本次新增字幕的真实 id，而不是按文本时间猜一条", async () => {
  const cwd = await tempDir("ff-mcp-caption-id-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "caption-id" });
  await callTool(server, "manage_captions", {
    project: "caption-id",
    action: "upsert",
    id: "c-old",
    text: "同一句字幕",
    startMs: 0,
    endMs: 900,
  });
  const added = okJson<{ success: boolean; cue?: { id: string; text: string; startMs: number; endMs: number } }>(
    await callTool(server, "manage_captions", {
      project: "caption-id",
      action: "upsert",
      text: "同一句字幕",
      startMs: 0,
      endMs: 900,
      detail: "summary",
    }),
  );
  assert.ok(added.cue, "summary 应返回本次新增的字幕");
  assert.notEqual(added.cue?.id, "c-old", "不能把已有同文案同时间字幕的 id 返回成新增记录");
  assert.match(added.cue?.id ?? "", /^cue-/);
  const stored = okJson<{ cues: Array<{ id: string }> }>(
    await callTool(server, "manage_captions", { project: "caption-id", action: "list" }),
  );
  assert.ok(stored.cues.some((cue) => cue.id === added.cue?.id), "返回的 id 必须真实存在");
});

test("build_composition：组装后自检直接复用结构化结果（无需文本 JSON 二次解析）", async () => {
  const cwd = await tempDir("ff-mcp-build-structured-");
  const { inspectCommand } = await import("../core/commands.ts");
  const fakeInspect: typeof inspectCommand = (options) =>
    inspectCommand({
      ...options,
      runSheet: async () => ({
        entry: "page.html",
        width: 1280,
        height: 720,
        frames: 2,
        timesMs: [0, 5000],
        durationMs: 5000,
        durationSource: "data-duration",
        blockedRequests: [],
        pageErrors: [],
        scenes: [],
        captions: [],
        audioTracks: [],
        missingAudio: [],
        layoutIssues: [],
        coverage: {
          sampling: "uniform",
          totalScenes: 0,
          coveredScenes: [],
          omittedScenes: [],
          transitionBoundariesMs: [],
          coveredTransitionBoundariesMs: [],
          omittedTransitionBoundariesMs: [],
        },
        image: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      }),
    });
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { inspect: fakeInspect } });
  await callTool(server, "manage_project", { project: "build-check" });
  await callTool(server, "manage_scenes", {
    project: "build-check",
    action: "upsert",
    id: "hook",
    name: "开场",
    durationMs: 2000,
    html: "<div>hook</div>",
  });
  const built = await callTool(server, "build_composition", {
    project: "build-check",
    inspect: { preset: "quick" },
  });
  assert.equal(built.isError, undefined);
  const payload = okJson<{
    success: boolean;
    sceneCount: number;
    inspect: { status: string; visualReviewRequired: boolean; issueCount: number };
  }>(built);
  assert.equal(payload.success, true);
  assert.equal(payload.sceneCount, 1);
  assert.equal(payload.inspect.status, "pass");
  assert.equal(payload.inspect.visualReviewRequired, true);
  assert.equal(payload.inspect.issueCount, 0);
});
