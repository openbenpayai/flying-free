/**
 * MCP Server（`src/mcp/server.ts`）协议面与工具行为：
 * initialize / tools / resources / prompts、页面读写编辑、截图自检直接回图、导出进度通知，
 * 以及「意图驱动」后的客观项目状态、自检质量记录和旧决定兼容。
 * 截图与导出注入假实现，不起 Chrome / ffmpeg；stdio 端起一次真实子进程确认 stdout 只有 JSON-RPC。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectCommand, packageRootOf, renderCommand, type voiceCommand } from "../cli/commands.ts";
import type { ExportOptions, ExportResult, TechnicalCheck } from "../render/export.ts";
import type { SheetGroupOptions, SheetOptions, SheetResult } from "../render/sheet.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";
import { createMcpServer, TOOLS, type JsonRpcResponse, type ToolResult } from "./server.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

const passTechnicalCheck = (): TechnicalCheck => ({
  status: "pass",
  video: { width: 1920, height: 1080, fps: 30, durationMs: 5000, codec: "h264" },
  audio: { present: false },
  checks: [
    { id: "video-resolution", status: "pass", message: "分辨率 1920×1080（h264）" },
    { id: "video-fps", status: "pass", message: "帧率 30 fps" },
    { id: "video-duration", status: "pass", message: "时长 5.00s" },
    { id: "audio-track", status: "pass", message: "页面未声明音频，成片无音轨" },
  ],
});

type FakeSheetOptions = Partial<Omit<SheetOptions, "groups">> &
  Partial<Omit<SheetResult, "groups">> & {
    groups?: readonly SheetGroupOptions[];
  };

const fakeSheet = async (options?: FakeSheetOptions): Promise<SheetResult> => {
  const { groups: requestedGroups, ...overrides } = options ?? {};
  const coverage = {
    sampling: "uniform" as const,
    totalScenes: 0,
    coveredScenes: [],
    omittedScenes: [],
    transitionBoundariesMs: [],
    coveredTransitionBoundariesMs: [],
    omittedTransitionBoundariesMs: [],
  };
  const base: SheetResult = {
  entry: options?.entry ?? "page.html",
  width: 1920,
  height: 1080,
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
  coverage,
  image: Buffer.from(FAKE_JPEG),
  cover: Buffer.from(FAKE_JPEG),
  ...overrides,
  };
  if (requestedGroups === undefined) return base;
  const groups = requestedGroups.map((group, index) => {
    const targeted = group.timesMs !== undefined;
    const sampling = group.sampling ?? "uniform";
    const timesMs = group.timesMs ?? [0, 5000];
    const image = Buffer.from(FAKE_JPEG);
    image[7] = index + 1;
    return {
      name: group.name ?? `第 ${index + 1} 组`,
      targeted,
      sampling,
      frames: timesMs.length,
      timesMs,
      coverage: { ...coverage, sampling },
      layoutIssues: [],
      image,
    };
  });
  const first = groups[0] as SheetResult["groups"] extends (infer T)[] | undefined ? T : never;
  return {
    ...base,
    frames: first.frames,
    timesMs: first.timesMs,
    coverage: first.coverage,
    image: first.image,
    groups,
  };
};

const fakeInspect: typeof inspectCommand = (options) => inspectCommand({ ...options, runSheet: fakeSheet });

const fakeExport = async (options: ExportOptions): Promise<ExportResult> => {
  options.onProgress?.({ phase: "render", done: 1, total: 2, text: "1/2" });
  options.onProgress?.({ phase: "render", done: 2, total: 2, text: "2/2" });
  return {
    mp4: options.output ?? "result.mp4",
    width: 1920,
    height: 1080,
    fps: 30,
    durationMs: 5000,
    totalFrames: 150,
    bytes: 1234,
    durationSource: "data-duration",
    warnings: [],
    elapsedMs: 100,
    fingerprint: (await calculateProjectFingerprint(options.projectDir)).fingerprint,
    technicalCheck: passTechnicalCheck(),
  };
};

const fakeRender: typeof renderCommand = (options) => renderCommand({ ...options, runExport: fakeExport });

const rpc = async (
  server: ReturnType<typeof createMcpServer>,
  method: string,
  params?: Record<string, unknown>,
  id: number | string = 1,
): Promise<JsonRpcResponse> => {
  const response = await server.handleMessage({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  assert.ok(response !== null && !Array.isArray(response), "期望单条 JSON-RPC 响应");
  return response as JsonRpcResponse;
};

const resultOf = <T = Record<string, unknown>>(response: JsonRpcResponse): T => {
  assert.equal(response.error, undefined, `不应返回 JSON-RPC 错误：${JSON.stringify(response.error)}`);
  return response.result as T;
};

const callTool = async (
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
): Promise<ToolResult> => {
  const response = await rpc(server, "tools/call", {
    name,
    arguments: args,
    ...(meta === undefined ? {} : { _meta: meta }),
  });
  return resultOf<ToolResult>(response);
};

const textOf = (result: ToolResult): string => {
  const block = result.content.find((item) => item.type === "text");
  assert.ok(block && block.type === "text", "结果里应有 text 内容");
  return block.text;
};

const okJson = <T = Record<string, unknown>>(result: ToolResult): T => {
  assert.notEqual(result.isError, true, `工具调用失败：${textOf(result)}`);
  return JSON.parse(textOf(result)) as T;
};

const errorJson = <T = Record<string, unknown>>(result: ToolResult): T => {
  assert.equal(result.isError, true, "期望工具返回错误");
  return JSON.parse(textOf(result)) as T;
};

interface ObjectiveState {
  project: string;
  title: string;
  brief: {
    title?: string;
    summary?: string;
    audience?: string;
    format?: string;
    canvas?: string;
    resolution?: string;
    durationSec?: number;
    style?: string;
    audio?: string;
    contentPlan?: { time?: string; title?: string; content: string; visual?: string }[];
    requirements?: string[];
    defaults?: string[];
    openQuestions?: string[];
    confirmed?: boolean;
    confirmedAt?: string;
    confirmedBy?: "user" | "delegated";
  } | null;
  artifacts: {
    page: string | null;
    video: string | null;
    videoStale?: boolean;
    drafts: { id: string; name: string; file: string; description?: string; recommended?: boolean; selected?: boolean }[];
    selectedDraft: string | null;
  };
  quality: {
    checked: boolean;
    errors: number | null;
    blockedRequests?: number;
    warnings?: number;
    checkedAt?: number;
    audit?: {
      overall: "pass" | "warning" | "fail";
      issueCount: number;
      visualReviewRequired: true;
      layers: Record<string, { status: "pass" | "warning" | "fail"; errors: number; warnings: number }>;
    };
    stale?: boolean;
  };
  previewUrl?: string;
  stage?: unknown;
  status?: unknown;
  decision?: unknown;
  nextInstruction?: unknown;
}

/* ───────── 协议面 ───────── */

test("initialize：协商协议版本、声明 tools/resources/prompts 能力并给出意图驱动的创作指引", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const response = await rpc(server, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  const result = resultOf<{
    protocolVersion: string;
    capabilities: Record<string, unknown>;
    serverInfo: { name: string; version: string };
    instructions: string;
  }>(response);
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.serverInfo.name, "flying-free");
  assert.match(result.serverInfo.version, /^\d+\.\d+\.\d+/);
  assert.ok("tools" in result.capabilities && "resources" in result.capabilities && "prompts" in result.capabilities);
  assert.match(result.instructions, /preview_sheet/);
  assert.match(result.instructions, /先理解，再创作|用户明确要求制作某个作品，不代表作品的核心方向/);
  assert.match(result.instructions, /提出问题后停止，等待用户回复/, "轻量澄清的停止条件要写进 Server Instructions");
  assert.match(result.instructions, /「主题明确」不等于「内容方向明确」/, "主题明确不等于内容方向明确要写进 Server Instructions");
  assert.match(result.instructions, /科普暗鹰远程高超音速武器/, "规格齐全但重点未定的例子要写进 Server Instructions");
  assert.match(result.instructions, /默认精心做好一个版本：这里只针对视觉设计草稿/, "默认一个版本只针对视觉草稿，不能跳过内容方向");
  assert.match(result.instructions, /生成前统一确认一次完整方案/, "生成前的完整方案确认要写进 Server Instructions");
  assert.match(result.instructions, /你自己决定，直接做/, "确认例外：用户明确授权跳过确认");
  assert.match(result.instructions, /把第三幕字幕放大一点/, "确认例外：局部修改直接改并复检");
  assert.match(result.instructions, /manage_project/, "manage_project 一次建项目并保存已确认方案作为制作与验收依据");
  assert.match(result.instructions, /confirmed: true/);
  assert.match(result.instructions, /默认用 MCP，CLI 兜底|工具默认用 MCP，CLI 兜底/, "默认路径：MCP 优先、CLI 兜底");
  assert.match(result.instructions, /已安装的 flying-free Skill 文件/, "默认路径：优先读已安装的 Skill 文件");
  assert.match(result.instructions, /默认路径：简单作品单页/, "默认路径：单页 / 多场景的选择默认值");
  assert.match(result.instructions, /默认组装成功后自动按 standard 档自检/, "默认路径：组装时自检");
  assert.match(result.instructions, /默认路径：旁白与字幕同步生成/, "默认路径：旁白同步生成字幕");
  assert.match(result.instructions, /工具默认用 MCP，CLI 兜底/, "默认路径：工具默认 MCP，CLI 兜底");
  assert.match(result.instructions, /不要把内部检查的技术细节.*展示给用户/);
  assert.match(result.instructions, /用户可以在作品页面里自己选择比例 \/ 分辨率、导出 MP4/, "默认策略：作品页面自助导出，不再强制确认");
  assert.match(result.instructions, /验收通过即收敛/, "验收收敛规则要写进 Server Instructions");
  assert.match(result.instructions, /普通视频默认只检查目标交付画幅/, "默认只验收目标交付画幅");
  assert.match(result.instructions, /已有有效自检结果直接复用/, "已有有效自检结果直接复用，不重复检查");
  assert.match(result.instructions, /浏览器失败停止规则/);
  assert.match(result.instructions, /第一次失败即停止浏览器排障/);
  assert.match(result.instructions, /不自行编写 CDP \/ Playwright 或其他验证脚本/);
  assert.match(result.instructions, /导出技术检查通过后立即交付/);
  assert.match(result.instructions, /coverageComplete/);
  assert.match(result.instructions, /canvas 是 preview_sheet \/ inspect 的顶层参数/);
  assert.doesNotMatch(result.instructions, /真实播放检查|作品页验证|用同一套控制栏检查章节跳转/, "不应保留强制 Viewer / MP4 播放测试要求");
  assert.doesNotMatch(result.instructions, /\b(save_brief|create_project|get_project_state|list_projects|list_skills|write_page|edit_page)\b/, "Instructions 不再引导调用已合并的旧工具名");
  assert.doesNotMatch(result.instructions, /nextInstruction/);

  // 客户端不支持的版本回落到服务端最新支持版本
  const fallback = await rpc(server, "initialize", { protocolVersion: "1999-01-01" }, 2);
  assert.match(resultOf<{ protocolVersion: string }>(fallback).protocolVersion, /^\d{4}-\d{2}-\d{2}$/);

  // 通知不回应；ping 正常
  assert.equal(await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual(resultOf(await rpc(server, "ping", undefined, 3)), {});
});

test("工具描述：验收规则与 Server Instructions 一致，不暗示强制播放器测试或重复检查", () => {
  const described = new Map(TOOLS.map((tool) => [tool.name, tool.description]));
  const previewSheet = described.get("preview_sheet") ?? "";
  assert.match(previewSheet, /验收通过即收敛/);
  assert.match(previewSheet, /canvas 是顶层参数/, "多画幅规则：canvas 是顶层参数，groups 不能按组切画幅");
  assert.match(previewSheet, /coverageComplete 为 false/);
  assert.match(previewSheet, /只修 P0 \/ P1/);
  assert.match(described.get("open_viewer") ?? "", /不要求测试通用播放器或触发浏览器自动化/);
  assert.match(described.get("confirm_visual_review") ?? "", /不需要额外验证通用播放器/);
  assert.match(described.get("render_video") ?? "", /技术检查通过.*立即交付/);
  assert.match(described.get("build_composition") ?? "", /不再调用 preview_sheet 复检/);
  assert.match(described.get("read_skill") ?? "", /验收规则以 quality-check 为权威来源/);
});

test("tools/list：工具齐全，与实现表一致", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = resultOf<{ tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] }>(
    await rpc(server, "tools/list"),
  );
  const names = listed.tools.map((tool) => tool.name);
  assert.equal(names.length, 18, "工具数量精简为 18 个");
  const expectedTools = [
    "check_environment",
    "read_skill",
    "manage_project",
    "read_page",
    "update_page",
    "get_project",
    "confirm_visual_review",
    "save_drafts",
    "open_viewer",
    "preview_sheet",
    "synth_voice",
    "synth_audio",
    "render_video",
    "manage_scenes",
    "manage_assets",
    "manage_versions",
    "manage_captions",
    "build_composition",
  ];
  assert.deepEqual(names, TOOLS.map((tool) => tool.name));
  assert.deepEqual(names, expectedTools);
  // 不提供任务委托型工具（不内嵌自己的模型）
  assert.ok(!names.some((name) => /create_visualization|generate|delegate/.test(name)));
  for (const tool of listed.tools) {
    assert.equal((tool.inputSchema as { type?: string }).type, "object");
    assert.ok(tool.description.length > 10);
  }
  assert.ok(!names.includes("submit_decision"), "旧工作流兼容工具已移除");
  for (const retired of ["list_skills", "create_project", "save_brief", "write_page", "edit_page", "restore_page", "list_projects", "get_project_state"]) {
    assert.ok(!names.includes(retired), `旧工具名 ${retired} 已合并，不应再暴露`);
  }
});

test("JSON-RPC 错误：解析失败、未知方法、未知工具、未知资源", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const parse = await server.handleLine("{not json");
  assert.ok(parse !== null);
  const parseError = JSON.parse(parse) as JsonRpcResponse;
  assert.equal(parseError.error?.code, -32700);

  const unknownMethod = await rpc(server, "no/such/method");
  assert.equal(unknownMethod.error?.code, -32601);

  const unknownTool = await rpc(server, "tools/call", { name: "no_such_tool", arguments: {} });
  assert.equal(unknownTool.error?.code, -32602);

  const unknownResource = await rpc(server, "resources/read", { uri: "flying-free://skills/nope" });
  assert.equal(unknownResource.error?.code, -32002);
});

/* ───────── 能力文档 / 环境 ───────── */

test("read_skill：省略 name 列出全部，传 name 读取能力文档，未知 id 报错", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = okJson<{
    count: number;
    skills: { id: string; title: string; description: string }[];
  }>(await callTool(server, "read_skill"));
  assert.equal(listed.count, 10);
  assert.ok(listed.skills.some((item) => item.id === "overview"));
  assert.ok(listed.skills.some((item) => item.id === "direction"));
  assert.ok(listed.skills.some((item) => item.id === "quality-check"));
  for (const skill of listed.skills) assert.ok(skill.title.length > 0);

  const direction = await callTool(server, "read_skill", { name: "direction" });
  assert.equal(direction.isError, undefined);
  assert.match(textOf(direction), /创意导演与叙事/);
  const digest = okJson<{
    id: string;
    summary: string;
    keyPoints: string[];
    uri: string;
  }>(direction);
  assert.equal(digest.id, "direction");
  assert.ok(digest.summary.length > 0);
  assert.ok(digest.keyPoints.length > 0);
  assert.equal(digest.uri, "flying-free://skills/direction");

  const fullDirection = await callTool(server, "read_skill", { name: "direction", detail: "full" });
  assert.equal(fullDirection.isError, undefined);
  assert.ok(textOf(fullDirection).length > textOf(direction).length, "默认摘要应显著短于完整文档");
  assert.match(textOf(fullDirection), /^# 创意导演与叙事/);

  const protocol = await callTool(server, "read_skill", { name: "html-protocol" });
  assert.equal(protocol.isError, undefined);
  assert.match(textOf(protocol), /页面协议/);

  const missing = await callTool(server, "read_skill", { name: "nope" });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /unknown_skill/);

  // 省略 name（或空串）时列出全部能力文档，不再需要独立的 list_skills 工具
  const emptyName = okJson<{ count: number; skills: { id: string }[] }>(await callTool(server, "read_skill", {}));
  assert.equal(emptyName.count, 10);
  assert.ok(emptyName.skills.some((item) => item.id === "direction"));
  const blankName = okJson<{ count: number }>(await callTool(server, "read_skill", { name: "   " }));
  assert.equal(blankName.count, 10);
});

test("check_environment：返回 doctor 报告", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const report = okJson<{
    node: { ok: boolean };
    inspect: { ok: boolean };
    render: { ok: boolean };
    skills: { ok: boolean; count: number };
    hints: string[];
  }>(await callTool(server, "check_environment"));
  assert.equal(report.skills.ok, true);
  assert.equal(report.skills.count, 10);
  assert.equal(typeof report.inspect.ok, "boolean");
  assert.equal(typeof report.render.ok, "boolean");
  assert.ok(Array.isArray(report.hints));
});

test("synth_voice：批量参数透传配音命令，返回真实时间轴结果", async () => {
  const cwd = await tempDir("ff-mcp-voice-");
  await mkdir(join(cwd, "demo"), { recursive: true });
  let seen: Parameters<typeof voiceCommand>[0] | undefined;
  const fakeVoice: typeof voiceCommand = async (options) => {
    seen = options;
    return {
      success: true,
      project: "demo",
      dir: options.projectDir,
      manifest: "assets/narration.json",
      manifestPath: join(options.projectDir, "assets", "narration.json"),
      gapMs: options.gapMs ?? 120,
      generated: ["intro"],
      cached: [],
      warnings: [],
      audio: [
        {
          id: "intro",
          text: "同样是 F-35，为什么要造三个版本？",
          file: "assets/voice-intro.mp3",
          engine: "edge",
          voice: "zh-CN-YunxiNeural",
          rate: 0.95,
          pitch: 0,
          volume: 1,
          durationMs: 2800,
          startMs: 0,
          endMs: 2800,
          bytes: 1234,
          sha256: "hash",
        },
      ],
      segments: [
        {
          id: "intro",
          text: "同样是 F-35，为什么要造三个版本？",
          file: "assets/voice-intro.mp3",
          engine: "edge",
          voice: "zh-CN-YunxiNeural",
          rate: 0.95,
          pitch: 0,
          volume: 1,
          durationMs: 2800,
          startMs: 0,
          endMs: 2800,
          bytes: 1234,
          sha256: "hash",
        },
      ],
    };
  };
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { voice: fakeVoice } });
  const result = okJson<{ manifest: string; segments: Array<{ startMs: number }> }>(
    await callTool(server, "synth_voice", {
      project: "demo",
      segments: [{ id: "intro", text: "同样是 F-35，为什么要造三个版本？" }],
      engine: "edge",
      rate: 0.95,
      gapMs: 120,
    }),
  );

  assert.equal(result.manifest, "assets/narration.json");
  assert.equal(result.segments[0]?.startMs, 0);
  assert.equal(seen?.engine, "edge");
  assert.equal(seen?.segments?.[0]?.id, "intro");
  assert.equal(seen?.rate, 0.95);

  const compact = okJson<{ audio?: unknown; segments: unknown[] }>(
    await callTool(server, "synth_voice", {
      project: "demo",
      text: "同样是 F-35",
      id: "intro",
    }),
  );
  assert.equal(compact.audio, undefined);
  assert.equal(compact.segments.length, 1);

  const fullPayload = okJson<{ audio?: unknown[] }>(
    await callTool(server, "synth_voice", {
      project: "demo",
      text: "同样是 F-35",
      id: "intro",
      detail: "full",
    }),
  );
  assert.equal(fullPayload.audio?.length, 1);
});

test("synth_voice：caption 与朗读文本分离，sceneId 自动关联场景，默认同步生成字幕", async () => {
  const cwd = await tempDir("ff-mcp-voice-captions-");
  const fakeVoice: typeof voiceCommand = async (options) => {
    const segments = (options.segments ?? []).map((segment, index) => {
      const id = segment.id ?? `segment-${index + 1}`;
      const startMs = index * 2120;
      return {
        id,
        text: segment.text,
        ...(segment.caption ? { caption: segment.caption } : {}),
        ...(segment.sceneId ? { sceneId: segment.sceneId } : {}),
        file: `assets/voice-${id}.mp3`,
        engine: "edge" as const,
        voice: "zh-CN-YunxiNeural",
        rate: 0.95,
        pitch: 0,
        volume: 1,
        durationMs: 2000,
        startMs,
        endMs: startMs + 2000,
        bytes: 100,
        sha256: "hash",
      };
    });
    return {
      success: true,
      project: "voice-link",
      dir: options.projectDir,
      manifest: "assets/narration.json",
      manifestPath: join(options.projectDir, "assets", "narration.json"),
      gapMs: 120,
      generated: segments.map((segment) => segment.id),
      cached: [],
      warnings: [],
      audio: segments,
      segments,
    };
  };
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { voice: fakeVoice } });
  await callTool(server, "manage_project", { project: "voice-link" });
  await callTool(server, "manage_scenes", {
    project: "voice-link",
    action: "upsert",
    id: "opening",
    name: "开场",
    durationMs: 3000,
    html: "<div>开场</div>",
  });
  const result = okJson<{
    linkedNarrations?: number;
    captions?: { count: number; file: string };
    segments: Array<{ id: string; caption?: string; sceneId?: string }>;
  }>(
    await callTool(server, "synth_voice", {
      project: "voice-link",
      segments: [
        { id: "voice-01", text: "The AGM-183A ARRW", caption: "AGM-183A 空射快速响应武器", sceneId: "opening" },
        { id: "voice-02", text: "reached Mach 5", caption: "速度超过 5 马赫", sceneId: "opening" },
      ],
    }),
  );
  assert.equal(result.linkedNarrations, 2);
  assert.deepEqual(result.captions, { count: 2, file: "captions/captions.json" });
  assert.equal(result.segments[0]?.caption, "AGM-183A 空射快速响应武器");
  assert.equal(result.segments[0]?.sceneId, "opening");
  const composition = JSON.parse(await readFile(join(cwd, "voice-link", "composition.json"), "utf8")) as {
    scenes: Array<{ id: string; narration: unknown[] }>;
  };
  assert.equal(composition.scenes[0]?.narration.length, 2);
  const captions = JSON.parse(await readFile(join(cwd, "voice-link", "captions", "captions.json"), "utf8")) as {
    cues: Array<{ id: string; text: string; startMs: number; endMs: number; sceneId?: string }>;
  };
  assert.equal(captions.cues.length, 2);
  assert.equal(captions.cues[0]?.text, "AGM-183A 空射快速响应武器");
  assert.equal(captions.cues[0]?.startMs, 0);
  assert.equal(captions.cues[0]?.endMs, 2000);
  assert.equal(captions.cues[0]?.sceneId, "opening");
  assert.equal(captions.cues[1]?.text, "速度超过 5 马赫");
  assert.equal(captions.cues[1]?.startMs, 2120);

  // 单页项目（无 composition）同样默认一次生成旁白与字幕
  await callTool(server, "manage_project", { project: "voice-single" });
  const single = okJson<{ captions?: { count: number; file: string }; linkedNarrations?: number }>(
    await callTool(server, "synth_voice", {
      project: "voice-single",
      segments: [{ id: "line-1", text: "Hello world", caption: "你好，世界" }],
    }),
  );
  assert.deepEqual(single.captions, { count: 1, file: "captions/captions.json" });
  assert.equal(single.linkedNarrations, undefined);
  const singleCaptions = JSON.parse(
    await readFile(join(cwd, "voice-single", "captions", "captions.json"), "utf8"),
  ) as { cues: Array<{ text: string }> };
  assert.equal(singleCaptions.cues[0]?.text, "你好，世界");

  // 只重做旁白且要保留手工字幕时显式关闭同步字幕
  await callTool(server, "manage_project", { project: "voice-captions-off" });
  const off = okJson<{ captions?: unknown; warnings: string[] }>(
    await callTool(server, "synth_voice", {
      project: "voice-captions-off",
      segments: [{ id: "line-1", text: "Hello world" }],
      generateCaptions: false,
    }),
  );
  assert.equal(off.captions, undefined);
  await assert.rejects(stat(join(cwd, "voice-captions-off", "captions", "captions.json")));
});

test("synth_audio：程序化生成 WAV 并自动登记素材库，同 id 可替换，非法参数被拒绝", async () => {
  const cwd = await tempDir("ff-mcp-procedural-audio-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "sound-check" });
  const { stat: fsStat } = await import("node:fs/promises");
  const projectDir = join(cwd, "sound-check");

  const first = okJson<{
    asset: { id: string; path: string; kind: string; bytes: number; durationMs?: number; tags?: string[] };
    spec: { kind: string; style: string; durationMs: number; seed: number; sampleRate: number };
  }>(
    await callTool(server, "synth_audio", {
      project: "sound-check",
      kind: "sfx",
      style: "whoosh",
      durationMs: 250,
      seed: 7,
      id: "whoosh-intro",
    }),
  );
  assert.equal(first.asset.id, "whoosh-intro");
  assert.equal(first.asset.path, "assets/audio/whoosh-intro.wav");
  assert.equal(first.asset.kind, "audio");
  assert.equal(first.asset.durationMs, 250);
  assert.ok(first.asset.bytes > 44);
  assert.deepEqual(first.spec, { kind: "sfx", style: "whoosh", durationMs: 250, seed: 7, sampleRate: 44100 });
  const wav = await readFile(join(projectDir, "assets", "audio", "whoosh-intro.wav"));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.length, first.asset.bytes);
  assert.ok((await fsStat(join(projectDir, "assets", "audio", "whoosh-intro.wav"))).isFile());

  const manifest = JSON.parse(await readFile(join(projectDir, "assets", "manifest.json"), "utf8")) as {
    assets: Array<{ id: string; path: string; durationMs?: number }>;
  };
  const tracked = manifest.assets.find((item) => item.id === "whoosh-intro");
  assert.equal(tracked?.path, "assets/audio/whoosh-intro.wav");
  assert.equal(tracked?.durationMs, 250);

  // 同 id 默认替换：保留路径，更新内容与时长
  const replaced = okJson<{ asset: { id: string; path: string; bytes: number; durationMs?: number } }>(
    await callTool(server, "synth_audio", {
      project: "sound-check",
      kind: "sfx",
      style: "whoosh",
      durationMs: 500,
      seed: 8,
      id: "whoosh-intro",
    }),
  );
  assert.equal(replaced.asset.path, "assets/audio/whoosh-intro.wav");
  assert.equal(replaced.asset.durationMs, 500);
  assert.notEqual(replaced.asset.bytes, first.asset.bytes);

  // 配乐默认时长 20s；省略 durationMs 也可以
  const bed = okJson<{ asset: { path: string; durationMs?: number } }>(
    await callTool(server, "synth_audio", {
      project: "sound-check",
      kind: "ambience",
      style: "cinematic-pulse",
      durationMs: 300,
    }),
  );
  assert.ok(bed.asset.path.startsWith("assets/audio/"));
  assert.equal(bed.asset.durationMs, 300);

  const badStyle = await callTool(server, "synth_audio", {
    project: "sound-check",
    kind: "sfx",
    style: "low-drone",
  });
  assert.equal(badStyle.isError, true);
  const badDuration = await callTool(server, "synth_audio", {
    project: "sound-check",
    kind: "sfx",
    style: "click",
    durationMs: 50,
  });
  assert.equal(badDuration.isError, true);
});

test("manage_assets import_batch：一次导入多项，compact / full 按需返回，失败保持 manifest 与文件不变", async () => {
  const cwd = await tempDir("ff-mcp-assets-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "asset-film" });
  const projectDir = join(cwd, "asset-film");
  const first = okJson<{
    imported: number;
    assets: Array<{ id: string; path: string; kind: string; sha256?: string }>;
    counts: Record<string, number>;
  }>(
    await callTool(server, "manage_assets", {
      project: "asset-film",
      action: "import_batch",
      assets: [
        {
          id: "cover-art",
          filename: "cover.svg",
          contentBase64: Buffer.from("<svg></svg>").toString("base64"),
          tags: ["hero"],
        },
        {
          id: "notes",
          filename: "notes.txt",
          contentBase64: Buffer.from("notes").toString("base64"),
        },
      ],
    }),
  );
  assert.equal(first.imported, 2);
  assert.deepEqual(first.assets.map((asset) => asset.id), ["cover-art", "notes"]);
  assert.deepEqual(first.assets.map((asset) => asset.kind), ["image", "other"]);
  assert.equal(first.assets[0]?.sha256, undefined, "compact 不返回完整哈希与时间戳");
  assert.equal(first.counts.image, 1);
  assert.equal(first.counts.other, 1);
  assert.equal(await readFile(join(projectDir, first.assets[0]?.path ?? ""), "utf8"), "<svg></svg>");
  assert.equal(await readFile(join(projectDir, first.assets[1]?.path ?? ""), "utf8"), "notes");

  const manifestBefore = await readFile(join(projectDir, "assets", "manifest.json"), "utf8");
  const failed = await callTool(server, "manage_assets", {
    project: "asset-film",
    action: "import_batch",
    assets: [
      {
        id: "new-file",
        filename: "new.txt",
        contentBase64: Buffer.from("new").toString("base64"),
      },
      {
        id: "notes",
        filename: "duplicate.txt",
        contentBase64: Buffer.from("duplicate").toString("base64"),
      },
    ],
  });
  assert.equal(failed.isError, true);
  assert.equal(await readFile(join(projectDir, "assets", "manifest.json"), "utf8"), manifestBefore);
  await assert.rejects(stat(join(projectDir, "assets", "files", "new-file.txt")));

  const full = okJson<{ assets: Array<{ id: string; sha256?: string; createdAt?: number }> }>(
    await callTool(server, "manage_assets", {
      project: "asset-film",
      action: "list",
      detail: "full",
    }),
  );
  assert.equal(full.assets.length, 2);
  assert.equal(full.assets[0]?.sha256?.length, 64);
  assert.equal(typeof full.assets[0]?.createdAt, "number");
});

test("manage_captions：compact 保留全部 cue 文本与时间，导出始终返回完整字幕内容", async () => {
  const cwd = await tempDir("ff-mcp-captions-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "caption-film" });
  const cues = [
    { id: "open", text: "第一句旁白", startMs: 0, endMs: 1800 },
    { id: "facts", text: "第二句旁白", startMs: 2000, endMs: 4200 },
  ];
  for (const cue of cues) {
    const saved = await callTool(server, "manage_captions", {
      project: "caption-film",
      action: "upsert",
      ...cue,
    });
    assert.equal(saved.isError, undefined);
  }

  const compact = okJson<{
    version?: number;
    cues: Array<{ id: string; text: string; startMs: number; endMs: number }>;
  }>(await callTool(server, "manage_captions", { project: "caption-film", action: "list" }));
  assert.equal(compact.version, undefined);
  assert.deepEqual(compact.cues, cues);

  const full = okJson<{ version: number; cues: typeof cues }>(
    await callTool(server, "manage_captions", {
      project: "caption-film",
      action: "list",
      detail: "full",
    }),
  );
  assert.equal(full.version, 1);
  assert.deepEqual(full.cues, cues);

  const exported = okJson<{ format: string; content: string }>(
    await callTool(server, "manage_captions", {
      project: "caption-film",
      action: "export",
      format: "srt",
      detail: "compact",
    }),
  );
  assert.equal(exported.format, "srt");
  assert.match(exported.content, /第一句旁白/);
  assert.match(exported.content, /第二句旁白/);
  assert.match(exported.content, /00:00:02,000 --> 00:00:04,200/);
});

/* ───────── 项目与页面读写（不再有阶段硬拦） ───────── */

test("manage_project / update_page / read_page：建完项目直接写页面、记版本与路径守卫", async () => {
  const cwd = await tempDir("ff-mcp-project-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });

  const created = await callTool(server, "manage_project", {
    project: "pythagorean",
    title: "勾股定理演示",
  });
  assert.equal(created.isError, undefined);
  const meta = okJson<{ created: boolean; id: string; canvas: string; stage?: unknown }>(created);
  assert.equal(meta.created, true);
  assert.equal(meta.id, "pythagorean");
  assert.equal(meta.canvas, "16:9");
  assert.equal(meta.stage, undefined, "manage_project 不再返回工作流阶段");
  const projectDir = join(cwd, "pythagorean");
  assert.ok((await stat(join(projectDir, ".project.json"))).isFile());

  // 没有保存方案、没有方向选择，也能直接写正式页面 page.html
  const written = await callTool(server, "update_page", {
    project: "pythagorean",
    content: "<!doctype html>\n<h1>旧标题</h1>\n<p>旧段落</p>\n<p>重复</p>\n<p>重复</p>\n",
  });
  assert.equal(written.isError, undefined);
  const writeInfo = okJson<{ created: boolean; bytes: number; mode?: string }>(written);
  assert.equal(writeInfo.created, true);
  assert.equal(writeInfo.mode, "write");
  assert.ok(writeInfo.bytes > 0);
  assert.equal((writeInfo as { version?: unknown }).version, undefined, "update_page 整页写入不再返回历史版本号");
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /旧标题/);

  const read = await callTool(server, "read_page", { project: "pythagorean" });
  assert.match(textOf(read), /旧标题/);

  const edited = await callTool(server, "update_page", {
    project: "pythagorean",
    old_text: "旧标题",
    new_text: "勾股定理",
  });
  assert.equal(edited.isError, undefined);
  const editInfo = okJson<{ replacements: number; mode?: string }>(edited);
  assert.equal(editInfo.replacements, 1);
  assert.equal(editInfo.mode, "edit");
  assert.equal((editInfo as { version?: unknown }).version, undefined, "update_page 精确替换不再返回历史版本号");
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /<h1>勾股定理<\/h1>/);

  // content 与 old_text/new_text 二选一：同时传或都不传都被拒绝
  const bothModes = await callTool(server, "update_page", {
    project: "pythagorean",
    content: "<h1>x</h1>",
    old_text: "x",
    new_text: "y",
  });
  assert.equal(bothModes.isError, true);
  assert.match(textOf(bothModes), /二选一/);
  const noMode = await callTool(server, "update_page", { project: "pythagorean" });
  assert.equal(noMode.isError, true);
  assert.match(textOf(noMode), /content.*old_text/);

  // 客观状态：有 page、没有 brief / drafts，也没有任何「下一步」指令
  const state = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "pythagorean" }));
  assert.equal(state.project, "pythagorean");
  assert.equal(state.title, "勾股定理演示");
  assert.equal(state.brief, null);
  assert.equal(state.artifacts.page, "page.html");
  assert.equal(state.artifacts.video, null);
  assert.deepEqual(state.artifacts.drafts, []);
  assert.equal(state.artifacts.selectedDraft, null);
  assert.equal((state.artifacts as { versions?: unknown }).versions, undefined, "状态不再返回版本数量");
  assert.equal(state.quality.checked, false);
  assert.equal(state.quality.errors, null);
  for (const legacyKey of ["stage", "status", "decision", "nextInstruction"] as const) {
    assert.equal(state[legacyKey], undefined, `客观状态不应包含 ${legacyKey}`);
  }

  // 唯一性：多处匹配且未 replace_all 时拒绝
  const ambiguous = await callTool(server, "update_page", {
    project: "pythagorean",
    old_text: "<p>重复</p>",
    new_text: "<p>新</p>",
  });
  assert.equal(ambiguous.isError, true);
  assert.match(textOf(ambiguous), /2 次/);

  const replaceAll = await callTool(server, "update_page", {
    project: "pythagorean",
    old_text: "<p>重复</p>",
    new_text: "<p>新</p>",
    replace_all: true,
  });
  assert.equal(replaceAll.isError, undefined);
  assert.equal(okJson<{ replacements: number }>(replaceAll).replacements, 2);
  assert.equal((await readFile(join(projectDir, "page.html"), "utf8")).split("<p>新</p>").length - 1, 2);

  // 没找到 old_text
  const notFound = await callTool(server, "update_page", {
    project: "pythagorean",
    old_text: "不存在的片段",
    new_text: "x",
  });
  assert.equal(notFound.isError, true);
  assert.match(textOf(notFound), /read_page/);

  // 路径守卫：越界、state 文件、不存在的项目
  const escape = await callTool(server, "update_page", {
    project: "pythagorean",
    content: "x",
    path: "../outside.html",
  });
  assert.equal(escape.isError, true);
  assert.match(textOf(escape), /越出项目目录/);

  const stateFile = await callTool(server, "update_page", { project: "pythagorean", content: "{}", path: ".project.json" });
  assert.equal(stateFile.isError, true);
  assert.match(textOf(stateFile), /状态文件/);

  const missingProject = await callTool(server, "read_page", { project: "no-such-project" });
  assert.equal(missingProject.isError, true);
  assert.match(textOf(missingProject), /manage_project/);

  // 素材文件可写可读（path 相对项目内）
  const asset = await callTool(server, "update_page", {
    project: "pythagorean",
    path: "assets/note.txt",
    content: "素材说明",
  });
  assert.equal(asset.isError, undefined);
  const assetRead = await callTool(server, "read_page", { project: "pythagorean", path: "assets/note.txt" });
  assert.equal(textOf(assetRead), "素材说明");
});

test("manage_project：非法项目名与非法画幅返回可读错误", async () => {
  const cwd = await tempDir("ff-mcp-invalid-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });

  const badName = await callTool(server, "manage_project", { project: "中文 目录" });
  assert.equal(badName.isError, true);
  assert.match(textOf(badName), /invalid_project_id/);

  const badCanvas = await callTool(server, "manage_project", { project: "ok-project", canvas: "21:9" });
  assert.equal(badCanvas.isError, true);
  assert.match(textOf(badCanvas), /invalid_canvas|不支持的画幅/);
});

test("manage_project：一次调用建项目并保存已确认方案，已有项目省略画幅时保持原画幅", async () => {
  const cwd = await tempDir("ff-mcp-manage-project-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  const created = okJson<{
    created: boolean;
    id: string;
    canvas: string;
    brief: { title?: string; summary?: string; confirmed?: boolean; confirmedBy?: string };
  }>(
    await callTool(server, "manage_project", {
      project: "combo-brief",
      canvas: "9:16",
      title: "组合方案",
      summary: "一次调用完成建项目与保存方案",
      confirmed: true,
    }),
  );
  assert.equal(created.created, true);
  assert.equal(created.id, "combo-brief");
  assert.equal(created.canvas, "9:16");
  assert.equal(created.brief.summary, "一次调用完成建项目与保存方案");
  assert.equal(created.brief.confirmed, true);
  assert.equal(created.brief.confirmedBy, "user");

  // 已有项目只改名：画幅保持 9:16，不改回默认 16:9；方案内容变化会清除确认状态
  const updated = okJson<{ canvas: string; brief: { title?: string; confirmed?: boolean } }>(
    await callTool(server, "manage_project", { project: "combo-brief", title: "组合方案（改）" }),
  );
  assert.equal(updated.canvas, "9:16");
  assert.equal(updated.brief.title, "组合方案（改）");
  assert.equal(updated.brief.confirmed, undefined, "已确认方案改动且未重新确认时清除确认状态");
  const meta = JSON.parse(await readFile(join(cwd, "combo-brief", ".project.json"), "utf8")) as { canvas?: string };
  assert.equal(meta.canvas, "9:16");
});

test("update_page：受保护状态文件与符号链接逃逸都被拒绝", async () => {
  const cwd = await tempDir("ff-mcp-path-guard-");
  const outside = await tempDir("ff-mcp-outside-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "manage_project", { project: "demo" });
  await callTool(server, "update_page", { project: "demo", content: "<!doctype html><h1>demo</h1>" });

  for (const path of [
    "brief.json",
    "drafts.json",
    "research.json",
    "assets/narration.json",
    "assets/../.ff/quality.json",
    ".ff/export-status.json",
  ]) {
    const result = await callTool(server, "update_page", { project: "demo", path, content: "{}" });
    const error = errorJson<{ success: boolean; code: string; message: string; hint?: string }>(result);
    assert.equal(error.success, false);
    assert.equal(error.code, "invalid_path", path);
    assert.match(error.message, /状态文件/, path);
    assert.equal(typeof error.hint, "string");
  }

  await writeFile(join(cwd, "demo", "brief.json"), JSON.stringify({ title: "原始需求" }));
  const edited = await callTool(server, "update_page", {
    project: "demo",
    path: "brief.json",
    old_text: "原始需求",
    new_text: "被篡改",
  });
  const editError = errorJson<{ code: string }>(edited);
  assert.equal(editError.code, "invalid_path");
  assert.match(await readFile(join(cwd, "demo", "brief.json"), "utf8"), /原始需求/);

  const outsideFile = join(outside, "leak.html");
  await writeFile(outsideFile, "outside");
  await mkdir(join(cwd, "demo", "assets"), { recursive: true });
  await symlink(outsideFile, join(cwd, "demo", "assets", "link.html"));
  const escaped = await callTool(server, "update_page", {
    project: "demo",
    path: "assets/link.html",
    content: "hacked",
  });
  const escapeError = errorJson<{ code: string; message: string }>(escaped);
  assert.equal(escapeError.code, "invalid_path");
  assert.match(escapeError.message, /符号链接|越出项目目录/);
  assert.equal(await readFile(outsideFile, "utf8"), "outside");

  await symlink(join(outside, "new.html"), join(cwd, "demo", "assets", "dangling.html"));
  const dangling = await callTool(server, "update_page", {
    project: "demo",
    path: "assets/dangling.html",
    content: "hacked",
  });
  assert.equal(errorJson<{ code: string }>(dangling).code, "invalid_path");
  await assert.rejects(() => readFile(join(outside, "new.html"), "utf8"));

  await symlink("../.ff", join(cwd, "demo", "assets", "state"));
  const stateDir = await callTool(server, "update_page", {
    project: "demo",
    path: "assets/state/quality.json",
    content: "{}",
  });
  assert.equal(errorJson<{ code: string }>(stateDir).code, "invalid_path");
});

test("tools/call：参数运行时校验与错误统一为 JSON 结构", async () => {
  const cwd = await tempDir("ff-mcp-errors-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });

  const nonObject = resultOf<ToolResult>(
    await rpc(server, "tools/call", { name: "get_project", arguments: ["bad"] }),
  );
  const nonObjectError = errorJson<{ success: boolean; code: string; message: string }>(nonObject);
  assert.equal(nonObjectError.success, false);
  assert.equal(nonObjectError.code, "INVALID_ARGS");
  assert.match(nonObjectError.message, /JSON 对象/);

  const extra = await callTool(server, "get_project", { unexpected: true });
  const extraError = errorJson<{ code: string; message: string }>(extra);
  assert.equal(extraError.code, "INVALID_ARGS");
  assert.match(extraError.message, /不支持的参数 unexpected/);

  const missing = await callTool(server, "read_page", { project: "missing-project" });
  const missingError = errorJson<{ success: boolean; code: string; message: string; hint?: string }>(missing);
  assert.equal(missingError.success, false);
  assert.equal(missingError.code, "no_project");
  assert.match(missingError.message, /项目目录不存在/);
  assert.match(missingError.hint ?? "", /manage_project/);
});

/* ───────── 自检与导出 ───────── */

test("preview_sheet：直接返回图片、写 preview.jpg，并把自检结果记入 quality（页面改动后过期）", async () => {
  const cwd = await tempDir("ff-mcp-inspect-");
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: fakeInspect },
  });
  await callTool(server, "manage_project", { project: "demo" });
  await callTool(server, "update_page", { project: "demo", content: "<html><body>demo</body></html>" });

  const result = await callTool(server, "preview_sheet", { project: "demo", frames: 2, detail: "compact" });
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 2);
  const image = result.content[1];
  assert.ok(image !== undefined && image.type === "image");
  assert.equal(image.mimeType, "image/jpeg");
  assert.equal(image.data, FAKE_JPEG.toString("base64"));
  assert.deepEqual(await readFile(join(cwd, "demo", "preview.jpg")), FAKE_JPEG);
  assert.deepEqual(await readFile(join(cwd, "demo", "cover.jpg")), FAKE_JPEG, "自检正式页面时同步写出作品封面");

  const meta = JSON.parse(textOf(result).slice(0, textOf(result).lastIndexOf("\n}") + 2)) as {
    outputPath: string;
    width: number;
    frames: number;
    cover?: string;
    image: { bytes: number };
    sampling: string;
    audit: { overall: string; layers: Record<string, { status: string }> };
  };
  assert.equal(meta.width, 1920);
  assert.equal(meta.frames, 2);
  assert.equal(meta.cover, "cover.jpg");
  assert.equal(meta.image.bytes, FAKE_JPEG.length);
  assert.equal(meta.sampling, "uniform");
  assert.equal(meta.audit.overall, "pass");
  assert.equal(meta.audit.layers.render?.status, "pass");
  assert.ok(meta.outputPath.endsWith("preview.jpg"));
  assert.match(textOf(result), /image/);

  // 自检后：quality.checked = true，无报错
  const afterCheck = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "demo" }));
  assert.equal(afterCheck.quality.checked, true);
  assert.equal(afterCheck.quality.errors, 0);
  assert.equal(afterCheck.quality.blockedRequests, 0);
  assert.equal(afterCheck.quality.warnings, 0);
  assert.equal(afterCheck.quality.audit?.overall, "pass");
  assert.equal(afterCheck.quality.audit?.visualReviewRequired, true);
  assert.equal(afterCheck.quality.audit?.layers.timeline?.status, "pass");

  // 页面一改，旧的检查结果视为过期（stale），不再算已检查
  await callTool(server, "update_page", { project: "demo", old_text: "demo", new_text: "demo v2" });
  const stale = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "demo" }));
  assert.equal(stale.quality.checked, false);
  assert.equal(stale.quality.errors, null);
  assert.equal(stale.quality.stale, true);
  assert.equal(stale.quality.audit, undefined, "过期记录不冒充当前质量审计");

  // 重新自检恢复 checked
  await callTool(server, "preview_sheet", { project: "demo", frames: 2 });
  const rechecked = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "demo" }));
  assert.equal(rechecked.quality.checked, true);

  // 参数校验：帧数越界由命令层拒绝并作为工具错误返回
  const tooMany = await callTool(server, "preview_sheet", { project: "demo", frames: 99 });
  assert.equal(tooMany.isError, true);
});

test("preview_sheet：省略预设与采样参数时默认按 standard 自检，显式采样不被覆盖", async () => {
  const cwd = await tempDir("ff-mcp-default-preset-");
  let seenPreset: string | undefined;
  let seenFrames: number | undefined;
  const spyInspect: typeof inspectCommand = async (options) => {
    seenPreset = options.preset;
    seenFrames = options.frames;
    return inspectCommand({ ...options, runSheet: () => fakeSheet({ preset: "standard", ...(options.preset ? {} : {}) }) });
  };
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { inspect: spyInspect } });
  await callTool(server, "manage_project", { project: "default-preset" });
  await callTool(server, "update_page", { project: "default-preset", content: "<!doctype html><h1>默认档</h1>" });

  const result = await callTool(server, "preview_sheet", { project: "default-preset" });
  assert.equal(result.isError, undefined);
  assert.equal(seenPreset, "standard", "不传采样参数时默认 standard");
  assert.equal(seenFrames, undefined);
  assert.equal(result.content.filter((item) => item.type === "image").length, 1);

  seenPreset = undefined;
  seenFrames = undefined;
  await callTool(server, "preview_sheet", { project: "default-preset", frames: 2 });
  assert.equal(seenPreset, undefined, "显式 frames 走自定义采样，不被默认 preset 覆盖");
  assert.equal(seenFrames, 2);
});

test("preview_sheet：默认 summary 精简返回，汇总四层问题并把完整报告留在工程目录", async () => {
  const cwd = await tempDir("ff-mcp-summary-inspect-");
  const spyInspect: typeof inspectCommand = async (options) =>
    inspectCommand({
      ...options,
      runSheet: async () =>
        fakeSheet({
          layoutIssues: [
            {
              code: "clipped_text",
              timeMs: 1200,
              selector: ".title",
              text: "被截断的标题",
              rect: { left: 10, top: 10, right: 100, bottom: 50, width: 90, height: 40 },
            },
          ],
        }),
    });
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "summary-check" });
  await callTool(server, "update_page", { project: "summary-check", content: "<!doctype html><h1>摘要</h1>" });

  const result = await callTool(server, "preview_sheet", { project: "summary-check", frames: 2 });
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 2, "精简返回仍要有拼图图片");
  const text = textOf(result);
  const summary = JSON.parse(text.slice(0, text.lastIndexOf("\n}") + 2)) as {
    status: string;
    durationMs: number;
    frames: number;
    coverageComplete: boolean;
    issues: Array<{ type: string; severity: string; layer: string; selector?: string; timeMs?: number; scene?: string }>;
    audio: { tracks: number; missing: number };
    visualReviewRequired: boolean;
    report: string;
    quality?: unknown;
    audit?: unknown;
    layoutIssues?: unknown;
    output?: unknown;
  };
  assert.equal(summary.status, "needs_fix");
  assert.equal(summary.durationMs, 5000);
  assert.equal(summary.frames, 2);
  assert.equal(summary.coverageComplete, true);
  assert.equal(summary.visualReviewRequired, true);
  assert.equal(summary.report, ".ff/quality-report.json");
  assert.deepEqual(summary.audio, { tracks: 0, missing: 0 });
  assert.equal(summary.quality, undefined, "summary 不带完整四层报告");
  assert.equal(summary.audit, undefined);
  assert.equal(summary.layoutIssues, undefined);
  assert.equal(summary.output, undefined);
  const clipped = summary.issues.find((issue) => issue.type === "clipped_text");
  assert.ok(clipped, "summary 必须汇总布局层的阻塞问题");
  assert.equal(clipped.layer, "layout");
  assert.equal(clipped.severity, "P0");
  assert.equal(clipped.selector, ".title");
  assert.equal(clipped.timeMs, 1200);

  const report = JSON.parse(await readFile(join(cwd, "summary-check", ".ff", "quality-report.json"), "utf8")) as {
    version: number;
    entry: string;
    quality: { version: number; issues: Array<{ code: string }>; layers: Record<string, unknown> };
  };
  assert.equal(report.version, 1);
  assert.equal(report.entry, "page.html");
  assert.equal(report.quality.version, 1);
  assert.ok(report.quality.issues.some((issue) => issue.code === "clipped_text"));
  assert.ok(report.quality.layers.layout);

  // 需要看 compact 字段时可显式传 compact
  const compact = await callTool(server, "preview_sheet", { project: "summary-check", frames: 2, detail: "compact" });
  const compactMeta = JSON.parse(textOf(compact).slice(0, textOf(compact).lastIndexOf("\n}") + 2)) as {
    quality?: { overall?: string };
    layoutIssues?: unknown[];
  };
  assert.ok(compactMeta.quality);
  assert.ok(compactMeta.layoutIssues && compactMeta.layoutIssues.length > 0);
});

test("get_project resume：精简恢复摘要只来自实际记录，视觉验收需显式确认且改动后过期", async () => {
  const cwd = await tempDir("ff-mcp-resume-");
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: fakeInspect, render: fakeRender },
  });
  await callTool(server, "manage_project", { project: "resume-check", title: "恢复摘要" });

  type Resume = {
    success: boolean;
    briefConfirmed: boolean;
    durationMs: number | null;
    scenes: number | null;
    voiceReady: boolean;
    audioReady: boolean;
    compositionBuilt: boolean;
    quality: { automatic: string; stale: boolean; checkedAt?: number };
    visualReview: { confirmed: boolean; stale?: boolean; confirmedAt?: number };
    remaining: string[];
  };
  const resume = async (): Promise<Resume> =>
    okJson<Resume>(await callTool(server, "get_project", { project: "resume-check", detail: "resume" }));

  const initial = await resume();
  assert.equal(initial.success, true);
  assert.equal(initial.briefConfirmed, false);
  assert.equal(initial.durationMs, null);
  assert.equal(initial.scenes, null);
  assert.equal(initial.voiceReady, false);
  assert.equal(initial.audioReady, true);
  assert.equal(initial.compositionBuilt, false);
  assert.equal(initial.quality.automatic, "unchecked");
  assert.equal(initial.quality.stale, false);
  assert.deepEqual(initial.visualReview, { confirmed: false });
  assert.ok(!initial.remaining.includes("confirm_brief"), "brief 可选，remaining 不推确认步骤");
  assert.ok(initial.remaining.includes("update_page"));

  await callTool(server, "manage_project", { project: "resume-check", title: "恢复摘要", confirmed: true });
  await callTool(server, "update_page", { project: "resume-check", content: "<!doctype html><h1>V1</h1>" });
  const beforeCheck = await resume();
  assert.equal(beforeCheck.briefConfirmed, true);
  assert.ok(beforeCheck.remaining.includes("preview_sheet"));
  assert.ok(beforeCheck.remaining.includes("visual_review"));

  await callTool(server, "preview_sheet", { project: "resume-check", frames: 2 });
  const afterCheck = await resume();
  assert.equal(afterCheck.quality.automatic, "pass");
  assert.equal(afterCheck.quality.stale, false);
  assert.equal(afterCheck.durationMs, 5000);
  assert.equal(afterCheck.visualReview.confirmed, false, "自动审计通过不等于视觉验收通过");
  assert.ok(afterCheck.remaining.includes("visual_review"));
  assert.ok(afterCheck.remaining.includes("render_video"));

  const confirmed = okJson<{ visualReview: { confirmed: boolean; confirmedAt?: number; note?: string } }>(
    await callTool(server, "confirm_visual_review", { project: "resume-check", note: "构图与字幕已查看" }),
  );
  assert.equal(confirmed.visualReview.confirmed, true);
  assert.equal(confirmed.visualReview.note, "构图与字幕已查看");
  const afterConfirm = await resume();
  assert.equal(afterConfirm.visualReview.confirmed, true);
  assert.ok(!afterConfirm.remaining.includes("visual_review"));

  // 页面一改：质量与视觉验收都过期
  await callTool(server, "update_page", { project: "resume-check", old_text: "V1", new_text: "V2" });
  const stale = await resume();
  assert.equal(stale.quality.stale, true);
  assert.equal(stale.visualReview.confirmed, false);
  assert.equal(stale.visualReview.stale, true);
  assert.ok(stale.remaining.includes("preview_sheet"));
  assert.ok(stale.remaining.includes("visual_review"));

  const invalid = await callTool(server, "get_project", { project: "resume-check", detail: "nope" });
  assert.equal(invalid.isError, true);
});

test("get_project perf：记录每个项目工具调用的耗时、返回文本量与图片数，并在 resume 返回摘要", async () => {
  const cwd = await tempDir("ff-mcp-perf-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { inspect: fakeInspect } });
  await callTool(server, "manage_project", { project: "perf-check" });
  await callTool(server, "update_page", { project: "perf-check", content: "<!doctype html><h1>性能</h1>" });
  await callTool(server, "preview_sheet", { project: "perf-check", frames: 2 });

  const perf = okJson<{
    file: string;
    calls: number;
    toolMs: number;
    wallMs: number;
    thinkMs: number;
    textChars: number;
    images: number;
    byTool: Record<string, { calls: number; durationMs: number; textChars: number; images: number }>;
  }>(await callTool(server, "get_project", { project: "perf-check", detail: "perf" }));
  assert.equal(perf.file, ".ff/perf.json");
  assert.ok(perf.calls >= 3);
  assert.ok(perf.toolMs >= 0);
  assert.ok(perf.wallMs >= perf.thinkMs);
  assert.ok(perf.textChars > 0);
  assert.ok(perf.images >= 1);
  assert.ok((perf.byTool.update_page?.calls ?? 0) >= 1);
  assert.ok((perf.byTool.preview_sheet?.textChars ?? 0) > 0);
  assert.ok((perf.byTool.preview_sheet?.images ?? 0) >= 1);
  assert.ok((await stat(join(cwd, "perf-check", ".ff", "perf.json"))).isFile());

  const resume = okJson<{
    perf: { calls: number; wallMs: number; toolMs: number; thinkMs: number; textChars: number; images: number };
  }>(await callTool(server, "get_project", { project: "perf-check", detail: "resume" }));
  assert.ok(resume.perf.calls >= 3);
  assert.ok(resume.perf.textChars > 0);
  assert.ok(resume.perf.images >= 1);
});

test("get_project resume：多幕工程识别未组装 / 已组装与时长、场景数", async () => {
  const cwd = await tempDir("ff-mcp-resume-comp-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { inspect: fakeInspect } });
  await callTool(server, "manage_project", { project: "multi-scene" });
  await callTool(server, "manage_scenes", {
    project: "multi-scene",
    action: "upsert",
    id: "intro",
    name: "开场",
    durationMs: 2000,
    html: "<div class='intro'>开场</div>",
  });
  type Resume = {
    scenes: number | null;
    compositionBuilt: boolean;
    durationMs: number | null;
    remaining: string[];
  };
  const before = okJson<Resume>(await callTool(server, "get_project", { project: "multi-scene", detail: "resume" }));
  assert.equal(before.scenes, 1);
  assert.equal(before.compositionBuilt, false);
  assert.equal(before.durationMs, 2000);
  assert.ok(before.remaining.includes("build_composition"));

  const built = await callTool(server, "build_composition", { project: "multi-scene" });
  assert.equal(built.isError, undefined);
  const after = okJson<Resume>(await callTool(server, "get_project", { project: "multi-scene", detail: "resume" }));
  assert.equal(after.compositionBuilt, true);
  assert.ok(!after.remaining.includes("build_composition"));
});

test("build_composition inspect：组装成功后直接返回自检 summary 与拼图，失败时不执行自检", async () => {
  const cwd = await tempDir("ff-mcp-build-inspect-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { inspect: fakeInspect } });
  await callTool(server, "manage_project", { project: "combo-check" });
  await callTool(server, "manage_scenes", {
    project: "combo-check",
    action: "upsert",
    id: "hook",
    name: "开场",
    durationMs: 2000,
    html: "<div>hook</div>",
  });
  const built = await callTool(server, "build_composition", {
    project: "combo-check",
    inspect: { preset: "quick" },
  });
  assert.equal(built.isError, undefined);
  const images = built.content.filter((item) => item.type === "image");
  assert.equal(images.length, 1, "组合自检要直接返回拼图");
  const text = textOf(built);
  const payload = JSON.parse(text.slice(0, text.lastIndexOf("\n}") + 2)) as {
    success: boolean;
    ok: boolean;
    sceneCount: number;
    inspect: {
      success: boolean;
      status: string;
      durationMs: number;
      frames: number;
      issues: unknown[];
      visualReviewRequired: boolean;
      report: string;
    };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.ok, true);
  assert.equal(payload.sceneCount, 1);
  assert.equal(payload.inspect.success, true);
  assert.equal(payload.inspect.status, "pass");
  assert.equal(payload.inspect.durationMs, 5000);
  assert.equal(payload.inspect.frames, 2);
  assert.deepEqual(payload.inspect.issues, []);
  assert.equal(payload.inspect.visualReviewRequired, true);
  assert.equal(payload.inspect.report, ".ff/quality-report.json");
  assert.ok((await stat(join(cwd, "combo-check", ".ff", "quality-report.json"))).isFile());
  const state = okJson<{ quality: { automatic: string; stale: boolean } }>(
    await callTool(server, "get_project", { project: "combo-check", detail: "resume" }),
  );
  assert.equal(state.quality.automatic, "pass");
  assert.equal(state.quality.stale, false);

  // 默认路径：省略 inspect 时组装成功后自动按 standard 自检并返回拼图
  const auto = await callTool(server, "build_composition", { project: "combo-check" });
  assert.equal(auto.isError, undefined);
  assert.equal(auto.content.filter((item) => item.type === "image").length, 1, "默认自检要返回拼图");
  const autoText = textOf(auto);
  const autoPayload = JSON.parse(autoText.slice(0, autoText.lastIndexOf("\n}") + 2)) as {
    inspect?: { status: string; visualReviewRequired: boolean };
  };
  assert.equal(autoPayload.inspect?.status, "pass");
  assert.equal(autoPayload.inspect?.visualReviewRequired, true);

  // inspect: false 只组装，不启动自检
  const skip = await callTool(server, "build_composition", { project: "combo-check", inspect: false });
  assert.equal(skip.isError, undefined);
  assert.equal(skip.content.filter((item) => item.type === "image").length, 0);
  const skipText = textOf(skip);
  assert.equal(JSON.parse(skipText).inspect, undefined);

  // inspect 参数不合法时在组装前拒绝
  const bad = await callTool(server, "build_composition", { project: "combo-check", inspect: { preset: "nope" } });
  assert.equal(bad.isError, true);
  // write: false 只校验时间轴，不能顺带检查旧页面
  const dryRun = await callTool(server, "build_composition", {
    project: "combo-check",
    write: false,
    inspect: { preset: "quick" },
  });
  assert.equal(dryRun.isError, true);

  // 组装失败时只返回工程冲突，不执行自检
  await callTool(server, "manage_project", { project: "fail-combo" });
  await callTool(server, "manage_scenes", {
    project: "fail-combo",
    action: "upsert",
    id: "one",
    name: "一幕",
    durationMs: 2000,
    html: "<div>one</div>",
  });
  await callTool(server, "manage_scenes", {
    project: "fail-combo",
    action: "configure",
    durationMode: "fixed",
    fixedDurationMs: 5000,
  });
  const failed = await callTool(server, "build_composition", {
    project: "fail-combo",
    inspect: { preset: "quick" },
  });
  assert.equal(failed.isError, true);
  assert.equal(failed.content.filter((item) => item.type === "image").length, 0);
  const failedPayload = JSON.parse(textOf(failed)) as { ok: boolean; conflicts: unknown[] };
  assert.equal(failedPayload.ok, false);
  assert.ok(failedPayload.conflicts.length > 0);
});

test("preview_sheet：path 参数用于草稿页自检，传给 inspectCommand 作为入口", async () => {
  const cwd = await tempDir("ff-mcp-draft-inspect-");
  let seenEntry: string | undefined;
  const spyInspect: typeof inspectCommand = async (options) => {
    seenEntry = options.entry;
    return fakeInspect({ ...options, entry: options.entry });
  };
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "draft-check" });
  await callTool(server, "save_drafts", {
    project: "draft-check",
    drafts: [{ id: "A", name: "方向 A", html: "<!doctype html><h1>A</h1>" }],
  });
  const result = await callTool(server, "preview_sheet", {
    project: "draft-check",
    path: "drafts/A.html",
    output: "preview-draft.jpg",
  });
  assert.equal(result.isError, undefined);
  assert.equal(seenEntry, "drafts/A.html");
  assert.ok((await stat(join(cwd, "draft-check", "preview-draft.jpg"))).isFile());
  await assert.rejects(stat(join(cwd, "draft-check", "cover.jpg")), "草稿自检不写作品封面");
  // 草稿自检不冒充正式页面的质量检查
  const state = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "draft-check" }));
  assert.equal(state.quality.checked, false);
  assert.equal(state.artifacts.page, null);
});

test("preview_sheet：定点截图写明细拼图，不覆盖整体自检状态", async () => {
  const cwd = await tempDir("ff-mcp-detail-inspect-");
  let receivedTimes: number[] | undefined;
  const spyInspect: typeof inspectCommand = async (options) => {
    receivedTimes = options.timesMs;
    return inspectCommand({
      ...options,
      runSheet: async () => fakeSheet({
        timesMs: [4200, 4400],
        frames: 2,
        ...(options.timesMs === undefined ? { cover: FAKE_JPEG } : {}),
      }),
    });
  };
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "detail-check" });
  await callTool(server, "update_page", { project: "detail-check", content: "<!doctype html><h1>demo</h1>" });
  await callTool(server, "preview_sheet", { project: "detail-check", frames: 2 });
  const before = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "detail-check" }));
  assert.deepEqual(await readFile(join(cwd, "detail-check", "preview.jpg")), FAKE_JPEG);

  const result = await callTool(server, "preview_sheet", { project: "detail-check", timesMs: [4200, 4400] });
  assert.equal(result.isError, undefined);
  assert.deepEqual(receivedTimes, [4200, 4400]);
  assert.deepEqual(await readFile(join(cwd, "detail-check", "preview-detail.jpg")), FAKE_JPEG);
  const after = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "detail-check" }));
  assert.deepEqual(after.quality, before.quality, "定点检查不写入或刷新 quality");
  assert.equal((await callTool(server, "preview_sheet", { project: "detail-check", frames: 2, timesMs: [0] })).isError, true);
});

test("preview_sheet：scenes 整体采样透传到命令层，刷新四层质量审计", async () => {
  const cwd = await tempDir("ff-mcp-scenes-inspect-");
  let receivedSampling: string | undefined;
  let receivedFrames: number | undefined;
  const spyInspect: typeof inspectCommand = async (options) => {
    receivedSampling = options.sampling;
    receivedFrames = options.frames;
    return inspectCommand({
      ...options,
      runSheet: async () => fakeSheet({
        coverage: {
          sampling: "scenes",
          totalScenes: 2,
          coveredScenes: ["a", "b"],
          omittedScenes: [],
          transitionBoundariesMs: [1000],
          coveredTransitionBoundariesMs: [],
          omittedTransitionBoundariesMs: [1000],
        },
      }),
    });
  };
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "scenes-check" });
  await callTool(server, "update_page", { project: "scenes-check", content: "<!doctype html><h1>demo</h1>" });

  const result = await callTool(server, "preview_sheet", { project: "scenes-check", sampling: "scenes", detail: "compact" });
  assert.equal(result.isError, undefined);
  assert.equal(receivedSampling, "scenes");
  assert.equal(receivedFrames, undefined);
  assert.match(textOf(result), /"sampling": "scenes"/);
  assert.match(textOf(result), /"visualReviewRequired": true/);

  const state = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "scenes-check" }));
  assert.equal(state.quality.checked, true);
  assert.equal(state.quality.audit?.overall, "pass");
  assert.equal(state.quality.audit?.layers.engineering?.status, "pass");

  const mixed = await callTool(server, "preview_sheet", {
    project: "scenes-check",
    sampling: "scenes",
    frames: 3,
  });
  assert.equal(mixed.isError, true);
});

test("preview_sheet groups：一次运行覆盖整体与局部，分别返回图片与独立输出文件", async () => {
  const cwd = await tempDir("ff-mcp-groups-inspect-");
  let sheetCalls = 0;
  let receivedGroups: unknown;
  const spyInspect: typeof inspectCommand = async (options) => {
    receivedGroups = options.groups;
    return inspectCommand({
      ...options,
      runSheet: async (sheetOptions) => {
        sheetCalls += 1;
        return fakeSheet(sheetOptions as FakeSheetOptions);
      },
    });
  };
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "group-check" });
  await callTool(server, "update_page", {
    project: "group-check",
    content: "<!doctype html><h1>分组自检</h1>",
  });

  const result = await callTool(server, "preview_sheet", {
    project: "group-check",
    groups: [
      { name: "overview", frames: 2, output: "shots/overview.jpg" },
      { name: "transition", timesMs: [400, 500], output: "shots/transition.jpg" },
    ],
    detail: "compact",
  });
  assert.equal(result.isError, undefined);
  assert.equal(sheetCalls, 1, "作品页只打开一次，所有分组共享时间点");
  assert.equal((receivedGroups as unknown[] | undefined)?.length, 2);

  const images = result.content.filter((item) => item.type === "image");
  assert.equal(images.length, 2);
  assert.equal(result.content[0]?.type, "text");
  for (const image of images) {
    assert.ok(image.type === "image" && image.data.length > 0);
    assert.equal(image.mimeType, "image/jpeg");
  }
  assert.notEqual(
    images[0]?.type === "image" ? images[0].data : "",
    images[1]?.type === "image" ? images[1].data : "",
    "两组分别返回各自生成的拼图",
  );

  const text = textOf(result);
  const payload = JSON.parse(text.slice(0, text.lastIndexOf("\n}") + 2)) as {
    groups: Array<{ name: string; output: string; outputPath: string; image: { bytes: number } }>;
  };
  assert.deepEqual(payload.groups.map((group) => group.output), [
    "shots/overview.jpg",
    "shots/transition.jpg",
  ]);
  assert.equal(payload.groups[0]?.image.bytes, FAKE_JPEG.length);
  assert.equal(payload.groups[1]?.image.bytes, FAKE_JPEG.length);
  assert.ok((await stat(join(cwd, "group-check", "shots", "overview.jpg"))).isFile());
  assert.ok((await stat(join(cwd, "group-check", "shots", "transition.jpg"))).isFile());
});

test("preview_sheet：问题处局部截图作为独立 image 内容返回，并写明对应的问题序号", async () => {
  const cwd = await tempDir("ff-mcp-crops-inspect-");
  const CROP = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x11, 0x22, 0xff, 0xd9]);
  const spyInspect: typeof inspectCommand = async (options) =>
    inspectCommand({
      ...options,
      runSheet: async () =>
        fakeSheet({
          preset: "refine",
          presetNotes: ["页面没有声明 window.__ff.scenes，转场组已跳过（只做整体 + 首尾）"],
          issues: [
            {
              type: "caption_orphan",
              severity: "P1",
              message: "字幕末行只剩一两个字（孤字换行）",
              timeMs: 1200,
              selector: "#ff-captions",
              cropIndex: 0,
            },
          ],
          detailCrops: [
            { timeMs: 1200, selector: "#ff-captions", clip: { x: 0, y: 0, width: 1008, height: 218 }, image: CROP },
          ],
        }),
    });
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: spyInspect },
  });
  await callTool(server, "manage_project", { project: "crop-check" });
  await callTool(server, "update_page", { project: "crop-check", content: "<!doctype html><h1>局部截图</h1>" });

  const result = await callTool(server, "preview_sheet", { project: "crop-check", preset: "refine", detail: "compact" });
  assert.equal(result.isError, undefined);
  const images = result.content.filter((item) => item.type === "image");
  assert.equal(images.length, 2, "1 张拼图 + 1 张问题处局部截图，都要交给模型看");
  assert.equal(images[1]?.type === "image" ? images[1].data : "", CROP.toString("base64"));
  assert.ok((await stat(join(cwd, "crop-check", "preview-crop-1.jpg"))).isFile(), "局部截图落到项目里可复查");

  const text = textOf(result);
  const payload = JSON.parse(text.slice(0, text.lastIndexOf("\n}") + 2)) as {
    preset: string;
    presetNotes: string[];
    issues: Array<{ type: string; cropIndex?: number }>;
    detailCrops: Array<{ output: string; bytes: number; clip: { width: number } }>;
  };
  assert.equal(payload.preset, "refine");
  assert.deepEqual(payload.presetNotes, ["页面没有声明 window.__ff.scenes，转场组已跳过（只做整体 + 首尾）"]);
  assert.equal(payload.issues[0]?.cropIndex, 0);
  assert.equal(payload.detailCrops[0]?.output, "preview-crop-1.jpg");
  assert.equal(payload.detailCrops[0]?.bytes, CROP.length);
  assert.equal(payload.detailCrops[0]?.clip.width, 1008);
  assert.match(text, /局部截图/);
});

test("render_video：不再要求确认导出；没有 page.html 时拒绝，有页面即可渲染并返回实测规格", async () => {
  const cwd = await tempDir("ff-mcp-render-");
  const notifications: { method?: string; params?: Record<string, unknown> }[] = [];
  let renderCalls = 0;
  const spyRender: typeof renderCommand = async (options) => {
    renderCalls += 1;
    return fakeRender(options);
  };
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    notify: (message) => notifications.push(message as { method?: string; params?: Record<string, unknown> }),
    commands: { render: spyRender },
  });

  // 只有项目、没有 page.html：被产物校验拦下，不启动渲染
  await callTool(server, "manage_project", { project: "film" });
  const noPage = errorJson<{ success: boolean; code: string }>(await callTool(server, "render_video", { project: "film" }));
  assert.equal(noPage.success, false);
  assert.equal(noPage.code, "NO_PAGE");
  assert.equal(renderCalls, 0);

  // 直接写页面（不经需求确认 / 选方向 / 导出确认）→ 按用户意图直接导出
  await callTool(server, "update_page", { project: "film", content: "<html><body>film</body></html>" });
  const result = await callTool(server, "render_video", { project: "film", output: "result.mp4", fps: 30 }, { progressToken: "tok-1" });
  assert.equal(result.isError, undefined);
  const spec = okJson<{
    output: string;
    outputPath: string;
    width: number;
    fps: number;
    durationMs: number;
    bytes: number;
    technicalCheck?: { status: string };
    stage?: unknown;
    nextInstruction?: unknown;
  }>(result);
  assert.equal(spec.output, "result.mp4");
  assert.equal(spec.width, 1920);
  assert.equal(spec.fps, 30);
  assert.equal(spec.durationMs, 5000);
  assert.equal(spec.bytes, 1234);
  assert.equal(spec.technicalCheck?.status, "pass", "compact 返回交付所需的技术检查");
  assert.equal(spec.stage, undefined);
  assert.equal(spec.nextInstruction, undefined);
  assert.ok(spec.outputPath.endsWith("result.mp4"));
  assert.equal(renderCalls, 1);

  assert.ok(notifications.length >= 2);
  for (const note of notifications) {
    assert.equal(note.method, "notifications/progress");
    assert.equal(note.params?.progressToken, "tok-1");
    assert.equal(typeof note.params?.progress, "number");
  }

  // 不带 progressToken 再次导出依然允许（导出不再被阶段拦截），且不发通知
  const before = notifications.length;
  const again = await callTool(server, "render_video", { project: "film", output: "result.mp4" });
  assert.equal(again.isError, undefined);
  assert.equal(renderCalls, 2);
  assert.equal(notifications.length, before);
});

test("render_video：可按比例 × 分辨率指定交付规格，默认文件名带规格后缀并记录多规格成片", async () => {
  const cwd = await tempDir("ff-mcp-render-spec-");
  const calls: { canvas?: string; resolution?: string }[] = [];
  const spyRender: typeof renderCommand = (options) => {
    calls.push({ ...(options.canvas === undefined ? {} : { canvas: options.canvas }), ...(options.resolution === undefined ? {} : { resolution: options.resolution }) });
    return fakeRender(options);
  };
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { render: spyRender } });
  await callTool(server, "manage_project", { project: "earth", title: "地球有多重？" });
  const projectDir = join(cwd, "earth");
  await callTool(server, "update_page", { project: "earth", content: "<!doctype html><h1>V1</h1>" });

  const first = okJson<{ output: string; spec?: string }>(
    await callTool(server, "render_video", { project: "earth", canvas: "9:16", resolution: "4k" }),
  );
  assert.equal(calls[0]?.canvas, "9:16");
  assert.equal(calls[0]?.resolution, "4k");
  assert.equal(first.spec, "9x16-4k");
  assert.match(first.output, /-9x16-4k\.mp4$/);

  const second = okJson<{ output: string; spec?: string }>(
    await callTool(server, "render_video", { project: "earth", canvas: "16:9", resolution: "1080p" }),
  );
  assert.equal(second.spec, "16x9-1080p");
  assert.match(second.output, /-16x9-1080p\.mp4$/);

  // 两个规格分别记录，互不覆盖
  const record = JSON.parse(await readFile(join(projectDir, ".ff", "export.json"), "utf8")) as {
    exports: Record<string, { mp4: string }>;
  };
  assert.match(record.exports["9x16-4k"]?.mp4 ?? "", /-9x16-4k\.mp4$/);
  assert.match(record.exports["16x9-1080p"]?.mp4 ?? "", /-16x9-1080p\.mp4$/);

  // 非法清晰度直接拒绝，不启动渲染
  const invalid = await callTool(server, "render_video", { project: "earth", resolution: "8k" });
  assert.equal(invalid.isError, true);
  assert.equal(calls.length, 2);
});

test("render_video：记录成片对应的页面版本，页面修改后 videoStale=true，重新导出后恢复", async () => {
  const cwd = await tempDir("ff-mcp-export-fresh-");
  const writingRender: typeof renderCommand = (options) =>
    renderCommand({
      ...options,
      runExport: async (exportOptions) => {
        const result = await fakeExport(exportOptions);
        if (exportOptions.output !== undefined) {
          await writeFile(join(exportOptions.projectDir, exportOptions.output), Buffer.from("fake-mp4"));
        }
        return result;
      },
    });
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { render: writingRender } });
  await callTool(server, "manage_project", { project: "earth", title: "地球有多重？" });
  const projectDir = join(cwd, "earth");
  await callTool(server, "update_page", { project: "earth", content: "<!doctype html><h1>地球 V1</h1>" });
  await writeFile(join(projectDir, "cover.jpg"), Buffer.from("cover"));

  const rendered = await callTool(server, "render_video", { project: "earth", output: "earth.mp4" });
  assert.equal(rendered.isError, undefined);
  const fresh = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "earth" }));
  assert.equal(fresh.artifacts.video, "earth.mp4");
  assert.equal(fresh.artifacts.videoStale, false);
  const record = JSON.parse(await readFile(join(projectDir, ".ff", "export.json"), "utf8")) as {
    version: number;
    last: { mp4: string; pageHash: string; pageVersion?: number };
  };
  assert.equal(record.version, 2);
  assert.equal(record.last.mp4, "earth.mp4");
  assert.ok(record.last.pageHash.length > 0, "导出记录应包含页面内容摘要");
  assert.equal(record.last.pageVersion, undefined, "导出记录不再保存历史版本号，只用 pageHash 判断过期");

  // 改稿后：成片对应的页面内容已变化 → videoStale = true
  await callTool(server, "update_page", { project: "earth", old_text: "地球 V1", new_text: "地球 V2" });
  const stale = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "earth" }));
  assert.equal(stale.artifacts.video, "earth.mp4");
  assert.equal(stale.artifacts.videoStale, true);

  // 重新导出 → 记录新页面摘要，videoStale 恢复 false
  await callTool(server, "render_video", { project: "earth", output: "earth.mp4" });
  const again = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "earth" }));
  assert.equal(again.artifacts.videoStale, false);
  const nextRecord = JSON.parse(await readFile(join(projectDir, ".ff", "export.json"), "utf8")) as {
    last: { pageHash: string };
  };
  assert.notEqual(nextRecord.last.pageHash, record.last.pageHash);
});

test("restore_page：只备份通过自检的有效作品，连续中间修改不覆盖备份，恢复后可继续改", async () => {
  const cwd = await tempDir("ff-mcp-backup-");
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: fakeInspect, render: fakeRender },
  });
  await callTool(server, "manage_project", { project: "potato", title: "土豆种植" });
  const projectDir = join(cwd, "potato");
  const backupPath = join(projectDir, ".ff", "backup", "page.html");

  const noBackup = errorJson<{ code: string }>(await callTool(server, "manage_versions", { project: "potato", action: "restore_page" }));
  assert.equal(noBackup.code, "no_backup");

  // 第一版写好后自检通过 → 成为「有效作品」
  await callTool(server, "update_page", { project: "potato", content: "<!doctype html><h1>V1 土豆</h1>" });
  await callTool(server, "preview_sheet", { project: "potato", frames: 2 });

  // 覆盖有效作品前自动备份，且只保留一份
  await callTool(server, "update_page", { project: "potato", old_text: "V1 土豆", new_text: "V2 土豆" });
  assert.match(await readFile(backupPath, "utf8"), /V1 土豆/);
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /V2 土豆/);

  // 后续自检前 / 未通过的中间修改不覆盖备份
  await callTool(server, "update_page", { project: "potato", old_text: "V2 土豆", new_text: "V3 土豆" });
  await callTool(server, "update_page", { project: "potato", old_text: "V3 土豆", new_text: "V4 坏的" });
  assert.match(await readFile(backupPath, "utf8"), /V1 土豆/, "中间修改态不应覆盖上次有效作品备份");

  // 用户说想回到上一版：恢复 V1
  const restored = okJson<{ restored: boolean; previousPreserved: boolean; bytes: number }>(
    await callTool(server, "manage_versions", { project: "potato", action: "restore_page" }),
  );
  assert.equal(restored.restored, true);
  assert.equal(restored.previousPreserved, false, "当前页面未通过自检，不占备份位");
  assert.ok(restored.bytes > 0);
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /V1 土豆/);
  assert.match(await readFile(backupPath, "utf8"), /V1 土豆/);

  // 改成 V2 并重新自检通过：下次修改前备份更新为 V2
  await callTool(server, "update_page", { project: "potato", old_text: "V1 土豆", new_text: "V2 土豆" });
  await callTool(server, "preview_sheet", { project: "potato", frames: 2 });
  await callTool(server, "update_page", { project: "potato", content: "<!doctype html><h1>V3 土豆</h1>" });
  assert.match(await readFile(backupPath, "utf8"), /V2 土豆/, "新的有效作品通过覆盖更新备份");

  // 当前 V3 也自检通过后恢复：当前页换进备份位，恢复本身也可反悔
  await callTool(server, "preview_sheet", { project: "potato", frames: 2 });
  const swapped = okJson<{ previousPreserved: boolean }>(await callTool(server, "manage_versions", { project: "potato", action: "restore_page" }));
  assert.equal(swapped.previousPreserved, true);
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /V2 土豆/);
  assert.match(await readFile(backupPath, "utf8"), /V3 土豆/);
  await callTool(server, "manage_versions", { project: "potato", action: "restore_page" });
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /V3 土豆/);
});

test("restore_page：已导出的作品也算有效；非页面文件不产生备份", async () => {
  const cwd = await tempDir("ff-mcp-backup-export-");
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: fakeInspect, render: fakeRender },
  });
  await callTool(server, "manage_project", { project: "corn", title: "玉米种植" });
  const projectDir = join(cwd, "corn");
  const backupPath = join(projectDir, ".ff", "backup", "page.html");

  await callTool(server, "update_page", { project: "corn", content: "<!doctype html><h1>玉米 V1</h1>" });
  // 写素材文件不是 page.html，不产生备份
  await callTool(server, "update_page", { project: "corn", path: "assets/note.txt", content: "note" });
  await assert.rejects(stat(backupPath));

  // 导出过的作品（未自检）同样算有效交付，被修改前会备份
  await callTool(server, "render_video", { project: "corn", output: "corn.mp4" });
  await callTool(server, "update_page", { project: "corn", old_text: "玉米 V1", new_text: "玉米 V2" });
  assert.match(await readFile(backupPath, "utf8"), /玉米 V1/);
  await callTool(server, "manage_versions", { project: "corn", action: "restore_page" });
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /玉米 V1/);
});

/* ───────── 客观项目状态 / 简报 / 方向草稿 ───────── */

test("意图驱动的项目能力：brief 与 drafts 都可选、随时可调，返回客观状态而不是下一步指令", async () => {
  const cwd = await tempDir("ff-mcp-state-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd, commands: { render: fakeRender } });
  await callTool(server, "manage_project", { project: "solar", title: "太阳系" });
  const projectDir = join(cwd, "solar");

  // 刚建项目：没有任何产物，也没有待确认决定 / 阶段
  const initial = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "solar" }));
  assert.equal(initial.project, "solar");
  assert.equal(initial.title, "太阳系");
  assert.equal(initial.brief, null);
  assert.deepEqual(initial.artifacts, { page: null, video: null, drafts: [], selectedDraft: null });
  assert.deepEqual(initial.quality, { checked: false, errors: null });
  assert.equal(initial.previewUrl, undefined);

  // 没做任何确认也能直接保存方向草稿：单个方向即可
  const single = okJson<{ files: string[]; artifacts: ObjectiveState["artifacts"]; decision?: unknown }>(
    await callTool(server, "save_drafts", {
      project: "solar",
      drafts: [{ id: "A", name: "深空探索", description: "写实星空", html: "<!doctype html><h1>深空探索</h1>" }],
    }),
  );
  assert.deepEqual(single.files, ["drafts/A.html"]);
  assert.equal(single.artifacts.drafts.length, 1);
  assert.equal(single.artifacts.drafts[0]?.id, "A");
  assert.equal(single.decision, undefined, "save_drafts 不再生成待确认决定");
  assert.match(await readFile(join(projectDir, "drafts", "A.html"), "utf8"), /深空探索/);

  // 草稿 id 路径穿越被拒
  const badDraft = errorJson<{ code: string }>(
    await callTool(server, "save_drafts", {
      project: "solar",
      drafts: [{ id: "../evil", name: "坏", html: "<html>evil</html>" }],
    }),
  );
  assert.equal(badDraft.code, "INVALID_ARGS");

  // manage_project：保存需求与最终确认的创作方案，不产出 decision / nextInstruction
  const brief = await callTool(server, "manage_project", {
    project: "solar",
    title: "太阳系科普互动页",
    summary: "面向小学生的太阳系教学演示",
    audience: "小学高年级",
    canvas: "16:9",
    durationSec: 60,
    requirements: ["点击行星查看详情", "自动演示 60 秒"],
  });
  const briefState = okJson<ObjectiveState & { saved?: unknown }>(brief);
  assert.equal(briefState.saved, undefined);
  assert.equal(briefState.brief?.title, "太阳系科普互动页");
  assert.equal(briefState.brief?.audience, "小学高年级");
  assert.equal(briefState.brief?.durationSec, 60);
  assert.equal(briefState.brief?.confirmed, undefined, "未确认的方案不标成已确认");
  assert.equal(briefState.decision, undefined);
  assert.equal(briefState.stage, undefined);
  assert.equal(briefState.nextInstruction, undefined);
  const briefFile = JSON.parse(await readFile(join(projectDir, "brief.json"), "utf8")) as { title: string; durationSec: number };
  assert.equal(briefFile.title, "太阳系科普互动页");
  assert.equal(briefFile.durationSec, 60);
  const meta = JSON.parse(await readFile(join(projectDir, ".project.json"), "utf8")) as { title: string; updatedAt: number };
  assert.equal(meta.title, "太阳系科普互动页");

  // 用户最终确认完整方案：confirmed / confirmedAt / 推荐默认值 / 内容安排持久化
  const confirmed = okJson<ObjectiveState>(
    await callTool(server, "manage_project", {
      project: "solar",
      style: "深空写实插画",
      audio: "中文旁白 + 轻配乐",
      resolution: "1080P",
      contentPlan: [
        { time: "0–5s", content: "太阳系全家福登场", visual: "行星依次点亮" },
        { time: "5–25s", content: "点击行星查看详情", visual: "行星放大 + 数据卡片" },
      ],
      defaults: ["目标观众：小学高年级", "画幅：16:9 横屏"],
      openQuestions: [],
      confirmed: true,
    }),
  );
  assert.equal(confirmed.brief?.confirmed, true);
  assert.equal(confirmed.brief?.confirmedBy, "user");
  assert.equal(typeof confirmed.brief?.confirmedAt, "string");
  assert.equal(confirmed.brief?.style, "深空写实插画");
  assert.equal(confirmed.brief?.audio, "中文旁白 + 轻配乐");
  assert.equal(confirmed.brief?.resolution, "1080P");
  assert.equal(confirmed.brief?.contentPlan?.length, 2);
  assert.deepEqual(confirmed.brief?.defaults, ["目标观众：小学高年级", "画幅：16:9 横屏"]);
  assert.equal(confirmed.decision, undefined);
  assert.equal(confirmed.nextInstruction, undefined);
  const briefConfirmedFile = JSON.parse(await readFile(join(projectDir, "brief.json"), "utf8")) as {
    confirmed?: boolean;
    confirmedBy?: string;
    confirmedAt?: string;
    contentPlan?: unknown[];
  };
  assert.equal(briefConfirmedFile.confirmed, true);
  assert.equal(briefConfirmedFile.confirmedBy, "user");
  assert.match(briefConfirmedFile.confirmedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(briefConfirmedFile.contentPlan?.length, 2);

  // get_project 能恢复已确认的创作需求
  const restored = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "solar" }));
  assert.equal(restored.brief?.confirmed, true);
  assert.equal(restored.brief?.confirmedBy, "user");
  assert.equal(restored.brief?.style, "深空写实插画");

  // 已确认方案被改动但没重新确认：确认状态自动清除（方案已变，需要重新确认）
  const changed = okJson<ObjectiveState>(await callTool(server, "manage_project", { project: "solar", canvas: "9:16" }));
  assert.equal(changed.brief?.canvas, "9:16");
  assert.equal(changed.brief?.confirmed, undefined);
  assert.equal(changed.brief?.confirmedAt, undefined);
  assert.equal(changed.brief?.confirmedBy, undefined);

  // 用户确认时调整并说「直接开始」：更新方案并记录 delegated（授权跳过确认）
  const reConfirmed = okJson<ObjectiveState>(
    await callTool(server, "manage_project", {
      project: "solar",
      canvas: "16:9",
      audio: "中文旁白 + 轻配乐",
      confirmed: true,
      confirmedBy: "delegated",
    }),
  );
  assert.equal(reConfirmed.brief?.canvas, "16:9");
  assert.equal(reConfirmed.brief?.confirmed, true);
  assert.equal(reConfirmed.brief?.confirmedBy, "delegated");

  // 确认状态取值校验
  const badConfirmed = errorJson<{ code: string }>(
    await callTool(server, "manage_project", { project: "solar", confirmedBy: "somebody" }),
  );
  assert.equal(badConfirmed.code, "INVALID_ARGS");
  const badConfirmedFlag = errorJson<{ code: string }>(
    await callTool(server, "manage_project", { project: "solar", confirmed: "yes" }),
  );
  assert.equal(badConfirmedFlag.code, "INVALID_ARGS");

  // 多个方向：保留描述 / 推荐 / 标签 / 对比维度等元信息
  const multi = okJson<{ files: string[]; artifacts: ObjectiveState["artifacts"] }>(
    await callTool(server, "save_drafts", {
      project: "solar",
      comparisonDimensions: ["风格", "交互"],
      drafts: [
        {
          id: "A",
          name: "深空探索",
          description: "写实星空、行星轨道",
          recommended: true,
          recommendReason: "沉浸感强",
          tags: ["写实", "沉浸"],
          highlights: { 风格: "写实", 交互: "轨道拖拽" },
          html: "<!doctype html><html><body><h1>深空探索</h1></body></html>",
        },
        {
          id: "B",
          name: "趣味科学",
          description: "卡通插画、明亮配色",
          tags: ["卡通"],
          html: "<!doctype html><html><body><h1>趣味科学</h1></body></html>",
        },
      ],
    }),
  );
  assert.deepEqual(multi.files, ["drafts/A.html", "drafts/B.html"]);
  assert.deepEqual(multi.artifacts.drafts.map((item) => item.id), ["A", "B"]);
  assert.equal(multi.artifacts.drafts[0]?.description, "写实星空、行星轨道");
  assert.equal(multi.artifacts.drafts[0]?.recommended, true);
  const draftMeta = JSON.parse(await readFile(join(projectDir, "drafts.json"), "utf8")) as {
    comparisonDimensions?: string[];
    versions: { id: string; file: string; tags?: string[]; highlights?: Record<string, string> }[];
  };
  assert.deepEqual(draftMeta.comparisonDimensions, ["风格", "交互"]);
  assert.equal(draftMeta.versions[1]?.file, "drafts/B.html");
  assert.deepEqual(draftMeta.versions[0]?.tags, ["写实", "沉浸"]);
  assert.deepEqual(draftMeta.versions[0]?.highlights, { 风格: "写实", 交互: "轨道拖拽" });

  // 写页面：导出后状态里有 video
  await callTool(server, "update_page", { project: "solar", content: "<!doctype html><h1>太阳系 V1</h1>" });
  await callTool(server, "update_page", { project: "solar", old_text: "太阳系 V1", new_text: "太阳系 V2" });
  await writeFile(join(projectDir, "太阳系.mp4"), Buffer.from("fake-mp4"));

  const after = okJson<ObjectiveState>(await callTool(server, "get_project", { project: "solar" }));
  assert.equal(after.title, "太阳系科普互动页");
  assert.equal(after.artifacts.page, "page.html");
  assert.equal(after.artifacts.video, "太阳系.mp4");
  assert.equal((after.artifacts as { versions?: unknown }).versions, undefined);
  assert.deepEqual(after.artifacts.drafts.map((draft) => draft.id), ["A", "B"]);
  assert.equal(after.artifacts.drafts[0]?.recommended, true);
  assert.equal(after.artifacts.selectedDraft, null);
  assert.equal(after.decision, undefined);
  assert.equal(after.stage, undefined);

  // 历史项目列表：客观字段，没有工作流阶段
  const listed = okJson<{
    count: number;
    projects: { projectId: string; title: string; hasPage: boolean; hasVideo: boolean; draftCount: number; stage?: unknown }[];
  }>(await callTool(server, "get_project"));
  assert.equal(listed.count, 1);
  assert.equal(listed.projects[0]?.projectId, "solar");
  assert.equal(listed.projects[0]?.title, "太阳系科普互动页");
  assert.equal(listed.projects[0]?.hasPage, true);
  assert.equal(listed.projects[0]?.hasVideo, true);
  assert.equal(listed.projects[0]?.draftCount, 2);
  assert.equal(listed.projects[0]?.stage, undefined);

  // detail 需要与 project 一起使用
  const detailOnly = await callTool(server, "get_project", { detail: "resume" });
  assert.equal(detailOnly.isError, true);
  assert.match(textOf(detailOnly), /project/);
});

/* ───────── Resources / Prompts ───────── */

test("resources：列出并读取能力文档 Markdown", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = resultOf<{ resources: { uri: string; name: string; description: string; mimeType: string }[] }>(
    await rpc(server, "resources/list"),
  );
  const uris = listed.resources.map((item) => item.uri);
  assert.equal(uris.length, 10);
  assert.ok(uris.includes("flying-free://skills/overview"));
  assert.ok(uris.includes("flying-free://skills/direction"));
  assert.ok(uris.includes("flying-free://skills/animation"));
  assert.ok(uris.includes("flying-free://skills/html-protocol"));
  assert.ok(uris.includes("flying-free://skills/quality-check"));
  assert.ok(!uris.some((uri) => uri.startsWith("flying-free://guides/")));
  for (const item of listed.resources) assert.equal(item.mimeType, "text/markdown");

  const overview = resultOf<{ contents: { uri: string; text: string }[] }>(
    await rpc(server, "resources/read", { uri: "flying-free://skills/overview" }),
  );
  assert.match(overview.contents[0]?.text ?? "", /^---\nname: flying-free\n/);

  const animation = resultOf<{ contents: { uri: string; text: string }[] }>(
    await rpc(server, "resources/read", { uri: "flying-free://skills/animation" }),
  );
  assert.match(animation.contents[0]?.text ?? "", /动画与时间轴规范/);

  // 与仓库现有 Markdown 同源（不复制维护）
  const onDisk = await readFile(join(packageRootOf(), "skills", "flying-free", "references", "animation.md"), "utf8");
  assert.equal(animation.contents[0]?.text, onDisk);
});

test("prompts：列出预设提示词，必填参数缺失时报错，参数会代入正文且引导意图驱动创作", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = resultOf<{ prompts: { name: string; title: string; arguments: { name: string; required?: boolean }[] }[] }>(
    await rpc(server, "prompts/list"),
  );
  const names = listed.prompts.map((item) => item.name);
  assert.ok(names.includes("create-teaching-animation"));
  assert.ok(names.includes("create-product-launch-film"));
  assert.ok(names.includes("create-data-story"));
  assert.ok(names.includes("create-interactive-quiz"));

  const missing = await rpc(server, "prompts/get", { name: "create-teaching-animation", arguments: {} });
  assert.equal(missing.error?.code, -32602);

  const got = resultOf<{ description: string; messages: { role: string; content: { type: string; text: string } }[] }>(
    await rpc(server, "prompts/get", {
      name: "create-teaching-animation",
      arguments: { topic: "勾股定理", audience: "初中二年级", duration: "36" },
    }),
  );
  assert.equal(got.messages[0]?.role, "user");
  const text = got.messages[0]?.content.text ?? "";
  assert.match(text, /勾股定理/);
  assert.match(text, /初中二年级/);
  assert.match(text, /36 秒/);
  assert.match(text, /preview_sheet/);
  assert.match(text, /先理解需求/);
  assert.match(text, /停下来等待用户回复/);
  assert.match(text, /「主题明确」不等于「内容方向明确」/, "预设提示词也要带上内容方向必给规则");
  assert.match(text, /只针对视觉设计草稿/, "默认一个版本只针对视觉草稿");
  assert.match(text, /生成前统一确认一次完整方案/);
  assert.match(text, /confirmed: true/);
  assert.match(text, /叙事结构、镜头语言、视觉风格与动画实现由你自主设计/);
  assert.match(text, /manage_project/);
  assert.match(text, /默认路径/);
  assert.match(text, /默认返回 compact/);
  assert.match(text, /read_skill 默认返回摘要/);
  assert.match(text, /manage_assets\.import_batch/);
  assert.match(text, /segments 批量合成/);
  assert.match(text, /groups 一次打开作品页/);
  assert.match(text, /technicalCheck/);
  assert.match(text, /用户可在作品页面里自己切换比例 \/ 分辨率/);
  assert.match(text, /明确说“直接导出 \/ 生成 MP4/);
  assert.match(text, /不要把内部检查的技术细节全部展示给用户/);
  assert.match(text, /验收通过即收敛/, "预设提示词共享的 WORKFLOW_FOOTER 要带上收敛规则");
  assert.match(text, /已有有效结果直接复用/, "预设提示词要求复用有效自检结果");
  assert.match(text, /浏览器工具不可用时停止排障/);
  assert.match(text, /第一次失败即停止排障/);
  assert.match(text, /只检查用户实际要求交付的画幅/);
  assert.match(text, /导出技术检查通过后立即交付|技术上通过且无影响交付的警告时立即交付/);
  assert.doesNotMatch(text, /真实播放检查|用同一套控制栏检查章节跳转/, "预设提示词不应保留强制 Viewer / MP4 播放测试");
  assert.doesNotMatch(text, /submit_decision/);
});

/* ───────── stdio 端到端 ───────── */

test("stdio：`src/mcp/index.ts` 的 stdout 只有 JSON-RPC 帧", async () => {
  const packageRoot = packageRootOf();
  const child = spawn(process.execPath, ["--experimental-strip-types", join(packageRoot, "src", "mcp", "index.ts")], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines: string[] = [];
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) {
      if (line.trim() !== "") lines.push(line);
    }
  });

  const waitFor = async (count: number): Promise<void> => {
    const deadline = Date.now() + 15000;
    while (lines.length < count) {
      if (Date.now() > deadline) throw new Error(`等待 stdio 响应超时，已收 ${lines.length} 行，stderr：${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-test", version: "1.0" } },
    })}\n`,
  );
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);

  try {
    await waitFor(2);
    // JSON-RPC 允许并发请求乱序响应：按 id 对应
    const responses = new Map<number, { id: number; result?: unknown }>(
      lines.map((line) => {
        const parsed = JSON.parse(line) as { id: number; result?: unknown };
        return [parsed.id, parsed] as const;
      }),
    );
    const first = responses.get(1) as { id: number; result?: { serverInfo?: { name?: string } } } | undefined;
    const second = responses.get(2) as { id: number; result?: { tools?: { name: string }[] } } | undefined;
    assert.equal(first?.id, 1);
    assert.equal(first?.result?.serverInfo?.name, "flying-free");
    assert.equal(second?.id, 2);
    assert.ok((second?.result?.tools ?? []).some((tool) => tool.name === "preview_sheet"));
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  }
});

test("stdio：MCP 默认作品目录按 FLYING_FREE_HOME 解析，不跟客户端启动目录", async () => {
  const packageRoot = packageRootOf();
  const home = await tempDir("ff-mcp-home-");
  const savedWorkspace = join(await tempDir("ff-mcp-saved-"), "saved");
  const envWorkspace = join(await tempDir("ff-mcp-env-"), "workspace");
  const clientCwd = await tempDir("ff-mcp-client-cwd-");
  await mkdir(join(home, ".flying-free"), { recursive: true });
  await writeFile(join(home, ".flying-free", "settings.json"), JSON.stringify({ workCwd: savedWorkspace }), "utf8");

  const child = spawn(process.execPath, ["--experimental-strip-types", join(packageRoot, "src", "mcp", "index.ts")], {
    cwd: clientCwd,
    env: { ...process.env, HOME: home, USERPROFILE: home, FLYING_FREE_HOME: envWorkspace },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines: string[] = [];
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) if (line.trim() !== "") lines.push(line);
  });

  const waitForId = async (id: number): Promise<{ result?: { content?: { text?: string }[] }; error?: unknown }> => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const found = lines
        .map((line) => JSON.parse(line) as { id?: number; result?: { content?: { text?: string }[] }; error?: unknown })
        .find((message) => message.id === id);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`等待 MCP 响应 id=${id} 超时，stderr：${stderr}`);
  };

  try {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-cwd", version: "1.0" } } })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "manage_project", arguments: { project: "demo" } } })}\n`,
    );
    const created = await waitForId(2);
    assert.equal(created.error, undefined, JSON.stringify(created.error));
    const payload = JSON.parse(created.result?.content?.[0]?.text ?? "{}") as { id?: string; dir?: string };
    assert.equal(payload.id, "demo");
    assert.equal(payload.dir, join(envWorkspace, "demo"));
    assert.ok((await stat(join(envWorkspace, "demo", ".project.json"))).isFile());
    await assert.rejects(stat(join(clientCwd, "demo")), "不能建在 MCP 客户端启动目录");
    await assert.rejects(stat(join(savedWorkspace, "demo")), "FLYING_FREE_HOME 应压过 settings.json 的 workCwd");
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  }
});

test("mcp --help：能力清单覆盖全部已注册工具", async () => {
  const root = packageRootOf();
  const help = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", join(root, "src", "mcp", "index.ts"), "--help"], {
      cwd: root,
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", () => resolve(stdout));
  });
  // --help 是给人看的清单，容易漏项：每个注册工具都必须出现，否则用户看不到这项能力
  for (const tool of TOOLS) {
    assert.ok(help.includes(tool.name), `mcp --help 漏了工具 ${tool.name}`);
  }
});
