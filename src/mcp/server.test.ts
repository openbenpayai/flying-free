/**
 * MCP Server（`src/mcp/server.ts`）协议面与工具行为：
 * initialize / tools / resources / prompts、页面读写编辑、截图自检直接回图、导出进度通知。
 * 截图与导出注入假实现，不起 Chrome / ffmpeg；stdio 端起一次真实子进程确认 stdout 只有 JSON-RPC。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectCommand, packageRootOf, renderCommand } from "../cli/commands.ts";
import type { ExportOptions, ExportResult } from "../render/export.ts";
import type { SheetResult } from "../render/sheet.ts";
import { createMcpServer, TOOLS, type JsonRpcResponse, type ToolResult } from "./server.ts";

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

const fakeSheet = async (): Promise<SheetResult> => ({
  entry: "page.html",
  width: 1920,
  height: 1080,
  frames: 2,
  timesMs: [0, 5000],
  durationMs: 5000,
  durationSource: "data-duration",
  blockedRequests: [],
  pageErrors: [],
  image: Buffer.from(FAKE_JPEG),
});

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

/* ───────── 协议面 ───────── */

test("initialize：协商协议版本、声明 tools/resources/prompts 能力并给出工作流指引", async () => {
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

  // 客户端不支持的版本回落到服务端最新支持版本
  const fallback = await rpc(server, "initialize", { protocolVersion: "1999-01-01" }, 2);
  assert.match(resultOf<{ protocolVersion: string }>(fallback).protocolVersion, /^\d{4}-\d{2}-\d{2}$/);

  // 通知不回应；ping 正常
  assert.equal(await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual(resultOf(await rpc(server, "ping", undefined, 3)), {});
});

test("tools/list：9 个原子工具，命名与内置 Agent 工具对齐", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = resultOf<{ tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] }>(
    await rpc(server, "tools/list"),
  );
  const names = listed.tools.map((tool) => tool.name);
  assert.deepEqual(names, TOOLS.map((tool) => tool.name));
  for (const expected of [
    "list_templates",
    "check_environment",
    "read_skill",
    "create_project",
    "read_page",
    "write_page",
    "edit_page",
    "preview_sheet",
    "render_video",
  ]) {
    assert.ok(names.includes(expected), `缺少工具 ${expected}`);
  }
  // 不提供任务委托型工具（不内嵌自己的模型）
  assert.ok(!names.some((name) => /create_visualization|generate|delegate/.test(name)));
  for (const tool of listed.tools) {
    assert.equal((tool.inputSchema as { type?: string }).type, "object");
    assert.ok(tool.description.length > 10);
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

  const unknownResource = await rpc(server, "resources/read", { uri: "flying-free://guides/nope" });
  assert.equal(unknownResource.error?.code, -32002);
});

/* ───────── 模板 / 技能 / 环境 ───────── */

test("list_templates / read_skill：读取内置模板、领域规范与对外指南", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = JSON.parse(textOf(await callTool(server, "list_templates"))) as {
    count: number;
    templates: { id: string }[];
    otherSkills: { id: string }[];
    guides: { id: string }[];
  };
  assert.equal(listed.count, 12);
  assert.ok(listed.templates.some((item) => item.id === "math-dynamic-demo"));
  assert.ok(listed.otherSkills.some((item) => item.id === "education"));
  assert.ok(listed.guides.some((item) => item.id === "overview"));
  assert.ok(listed.guides.some((item) => item.id === "quality-check"));

  const template = await callTool(server, "read_skill", { name: "math-dynamic-demo" });
  assert.equal(template.isError, undefined);
  assert.match(textOf(template), /^---\nname: math-dynamic-demo/);
  assert.match(textOf(template), /页面契约/);

  const guide = await callTool(server, "read_skill", { name: "html-protocol" });
  assert.equal(guide.isError, undefined);
  assert.match(textOf(guide), /页面协议/);

  const missing = await callTool(server, "read_skill", { name: "nope" });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /可用指南/);

  const emptyName = await callTool(server, "read_skill", {});
  assert.equal(emptyName.isError, true);
  assert.match(textOf(emptyName), /name/);
});

test("check_environment：返回 doctor 报告", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const result = await callTool(server, "check_environment");
  assert.equal(result.isError, undefined);
  const report = JSON.parse(textOf(result)) as {
    node: { ok: boolean };
    inspect: { ok: boolean };
    render: { ok: boolean };
    templates: { ok: boolean; count: number };
    hints: string[];
  };
  assert.equal(report.templates.ok, true);
  assert.equal(report.templates.count, 12);
  assert.equal(typeof report.inspect.ok, "boolean");
  assert.equal(typeof report.render.ok, "boolean");
  assert.ok(Array.isArray(report.hints));
});

/* ───────── 项目与页面读写 ───────── */

test("create_project / write_page / read_page / edit_page：完整读写改闭环与路径守卫", async () => {
  const cwd = await tempDir("ff-mcp-project-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });

  const created = await callTool(server, "create_project", {
    dir: "pythagorean",
    template: "math-dynamic-demo",
    title: "勾股定理演示",
  });
  assert.equal(created.isError, undefined);
  const meta = JSON.parse(textOf(created)) as { created: boolean; id: string; canvas: string; template: string };
  assert.equal(meta.created, true);
  assert.equal(meta.id, "pythagorean");
  assert.equal(meta.canvas, "16:9");
  assert.equal(meta.template, "math-dynamic-demo");
  const projectDir = join(cwd, "pythagorean");
  assert.ok((await stat(join(projectDir, ".project.json"))).isFile());

  const written = await callTool(server, "write_page", {
    project: "pythagorean",
    content: "<!doctype html>\n<h1>旧标题</h1>\n<p>旧段落</p>\n<p>重复</p>\n<p>重复</p>\n",
  });
  assert.equal(written.isError, undefined);
  const writeInfo = JSON.parse(textOf(written)) as { created: boolean; bytes: number };
  assert.equal(writeInfo.created, true);
  assert.ok(writeInfo.bytes > 0);

  const read = await callTool(server, "read_page", { project: "pythagorean" });
  assert.match(textOf(read), /旧标题/);

  const edited = await callTool(server, "edit_page", {
    project: "pythagorean",
    old_text: "旧标题",
    new_text: "勾股定理",
  });
  assert.equal(edited.isError, undefined);
  const editInfo = JSON.parse(textOf(edited)) as { replacements: number };
  assert.equal(editInfo.replacements, 1);
  assert.match(await readFile(join(projectDir, "page.html"), "utf8"), /<h1>勾股定理<\/h1>/);

  // 唯一性：多处匹配且未 replace_all 时拒绝
  const ambiguous = await callTool(server, "edit_page", {
    project: "pythagorean",
    old_text: "<p>重复</p>",
    new_text: "<p>新</p>",
  });
  assert.equal(ambiguous.isError, true);
  assert.match(textOf(ambiguous), /2 次/);

  const replaceAll = await callTool(server, "edit_page", {
    project: "pythagorean",
    old_text: "<p>重复</p>",
    new_text: "<p>新</p>",
    replace_all: true,
  });
  assert.equal(replaceAll.isError, undefined);
  assert.equal((JSON.parse(textOf(replaceAll)) as { replacements: number }).replacements, 2);
  assert.equal((await readFile(join(projectDir, "page.html"), "utf8")).split("<p>新</p>").length - 1, 2);

  // 没找到 old_text
  const notFound = await callTool(server, "edit_page", {
    project: "pythagorean",
    old_text: "不存在的片段",
    new_text: "x",
  });
  assert.equal(notFound.isError, true);
  assert.match(textOf(notFound), /read_page/);

  // 路径守卫：越界、state 文件、不存在的项目
  const escape = await callTool(server, "write_page", {
    project: "pythagorean",
    content: "x",
    path: "../outside.html",
  });
  assert.equal(escape.isError, true);
  assert.match(textOf(escape), /越出项目目录/);

  const state = await callTool(server, "write_page", { project: "pythagorean", content: "{}", path: ".project.json" });
  assert.equal(state.isError, true);
  assert.match(textOf(state), /状态文件/);

  const missingProject = await callTool(server, "read_page", { project: "no-such-project" });
  assert.equal(missingProject.isError, true);
  assert.match(textOf(missingProject), /create_project/);

  // 素材文件可写可读（path 相对项目内）
  const asset = await callTool(server, "write_page", {
    project: "pythagorean",
    path: "assets/note.txt",
    content: "素材说明",
  });
  assert.equal(asset.isError, undefined);
  const assetRead = await callTool(server, "read_page", { project: "pythagorean", path: "assets/note.txt" });
  assert.equal(textOf(assetRead), "素材说明");
});

test("create_project：非法项目名与非法画幅返回可读错误", async () => {
  const cwd = await tempDir("ff-mcp-invalid-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });

  const badName = await callTool(server, "create_project", { dir: "中文 目录" });
  assert.equal(badName.isError, true);
  assert.match(textOf(badName), /invalid_project_id/);

  const badCanvas = await callTool(server, "create_project", { dir: "ok-project", canvas: "21:9" });
  assert.equal(badCanvas.isError, true);
  assert.match(textOf(badCanvas), /invalid_canvas|不支持的画幅/);
});

/* ───────── 自检与导出 ───────── */

test("preview_sheet：写 preview.jpg 并直接在工具结果里返回图片内容", async () => {
  const cwd = await tempDir("ff-mcp-inspect-");
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    commands: { inspect: fakeInspect },
  });
  await callTool(server, "create_project", { dir: "demo" });
  await callTool(server, "write_page", { project: "demo", content: "<html><body>demo</body></html>" });

  const result = await callTool(server, "preview_sheet", { project: "demo", frames: 2 });
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 2);
  const image = result.content[1];
  assert.ok(image !== undefined && image.type === "image");
  assert.equal(image.mimeType, "image/jpeg");
  assert.equal(image.data, FAKE_JPEG.toString("base64"));
  assert.deepEqual(await readFile(join(cwd, "demo", "preview.jpg")), FAKE_JPEG);

  const meta = JSON.parse(textOf(result).slice(0, textOf(result).lastIndexOf("\n}") + 2)) as {
    outputPath: string;
    width: number;
    frames: number;
    image: { bytes: number };
  };
  assert.equal(meta.width, 1920);
  assert.equal(meta.frames, 2);
  assert.equal(meta.image.bytes, FAKE_JPEG.length);
  assert.ok(meta.outputPath.endsWith("preview.jpg"));
  assert.match(textOf(result), /image/);

  // 参数校验：帧数越界由命令层拒绝并作为工具错误返回
  const tooMany = await callTool(server, "preview_sheet", { project: "demo", frames: 99 });
  assert.equal(tooMany.isError, true);
});

test("render_video：返回实测规格，并在带 progressToken 时发送进度通知", async () => {
  const cwd = await tempDir("ff-mcp-render-");
  const notifications: { method?: string; params?: Record<string, unknown> }[] = [];
  const server = createMcpServer({
    packageRoot: packageRootOf(),
    cwd,
    notify: (message) => notifications.push(message as { method?: string; params?: Record<string, unknown> }),
    commands: { render: fakeRender },
  });
  await callTool(server, "create_project", { dir: "film" });
  await callTool(server, "write_page", { project: "film", content: "<html><body>film</body></html>" });

  const result = await callTool(server, "render_video", { project: "film", output: "result.mp4", fps: 30 }, { progressToken: "tok-1" });
  assert.equal(result.isError, undefined);
  const spec = JSON.parse(textOf(result)) as {
    output: string;
    outputPath: string;
    width: number;
    fps: number;
    durationMs: number;
    bytes: number;
  };
  assert.equal(spec.output, "result.mp4");
  assert.equal(spec.width, 1920);
  assert.equal(spec.fps, 30);
  assert.equal(spec.durationMs, 5000);
  assert.equal(spec.bytes, 1234);
  assert.ok(spec.outputPath.endsWith("result.mp4"));

  assert.ok(notifications.length >= 2);
  for (const note of notifications) {
    assert.equal(note.method, "notifications/progress");
    assert.equal(note.params?.progressToken, "tok-1");
    assert.equal(typeof note.params?.progress, "number");
  }

  // 不带 progressToken 时不发通知
  const before = notifications.length;
  await callTool(server, "render_video", { project: "film", output: "result.mp4" });
  assert.equal(notifications.length, before);
});

test("render_video：缺页面时返回可读错误（isError）", async () => {
  const cwd = await tempDir("ff-mcp-render-empty-");
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd });
  await callTool(server, "create_project", { dir: "empty" });
  const result = await callTool(server, "render_video", { project: "empty" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /page\.html|还没有/);
});

/* ───────── Resources / Prompts ───────── */

test("resources：列出并读取内置技能与指南 Markdown（含中文技能 id 校验）", async () => {
  const server = createMcpServer({ packageRoot: packageRootOf() });
  const listed = resultOf<{ resources: { uri: string; name: string; description: string; mimeType: string }[] }>(
    await rpc(server, "resources/list"),
  );
  const uris = listed.resources.map((item) => item.uri);
  assert.ok(uris.includes("flying-free://skills/education"));
  assert.ok(uris.includes("flying-free://skills/research"));
  assert.ok(uris.includes("flying-free://skills/math-dynamic-demo"));
  assert.ok(uris.includes("flying-free://guides/animation"));
  assert.ok(uris.includes("flying-free://guides/html-protocol"));
  assert.ok(uris.includes("flying-free://guides/quality-check"));
  assert.ok(uris.includes("flying-free://guides/overview"));
  for (const item of listed.resources) assert.equal(item.mimeType, "text/markdown");

  const skill = resultOf<{ contents: { uri: string; text: string }[] }>(
    await rpc(server, "resources/read", { uri: "flying-free://skills/education" }),
  );
  assert.match(skill.contents[0]?.text ?? "", /教学领域规范/);

  const guide = resultOf<{ contents: { uri: string; text: string }[] }>(
    await rpc(server, "resources/read", { uri: "flying-free://guides/animation" }),
  );
  assert.match(guide.contents[0]?.text ?? "", /动画与时间轴规范/);

  // 与仓库现有 Markdown 同源（不复制维护）
  const onDisk = await readFile(join(packageRootOf(), "skills", "flying-free", "references", "animation.md"), "utf8");
  assert.equal(guide.contents[0]?.text, onDisk);
});

test("prompts：列出预设提示词，必填参数缺失时报错，参数会代入正文", async () => {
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
  assert.match(got.messages[0]?.content.text ?? "", /勾股定理/);
  assert.match(got.messages[0]?.content.text ?? "", /初中二年级/);
  assert.match(got.messages[0]?.content.text ?? "", /36 秒/);
  assert.match(got.messages[0]?.content.text ?? "", /preview_sheet/);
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
