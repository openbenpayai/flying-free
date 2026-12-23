import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { packageRootOf } from "./commands.ts";
import { inspectCommand } from "./commands.ts";
import { buildCommand, checkCommand, timelineCommand } from "./static.ts";
import { createMcpServer, type JsonRpcResponse, type ToolResult } from "../mcp/server.ts";

const writeFiles = async (root: string, files: Record<string, string>): Promise<void> => {
  for (const [relative, content] of Object.entries(files)) {
    const file = join(root, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
};

const callTool = async (
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> => {
  const response = (await server.handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  })) as JsonRpcResponse;
  assert.equal(response.error, undefined);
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

test("一致性：同一多场景输入下 CLI 与 MCP 的组装、时间轴与质量判断一致", async () => {
  const root = await mkdtemp(join(tmpdir(), "ff-parity-"));
  const files: Record<string, string> = {
    ".project.json": JSON.stringify({ id: "combo", title: "一致性", createdAt: 1, updatedAt: 1, canvas: "16:9" }),
    "composition.json": JSON.stringify({
      version: 1,
      title: "一致性",
      durationMode: "extend",
      scenes: [
        { id: "a", name: "第一幕", source: "scenes/a.html", durationMs: 2000, narration: [], assets: [], tailMs: 300 },
        { id: "b", name: "第二幕", source: "scenes/b.html", durationMs: 3000, narration: [], assets: [], tailMs: 300 },
      ],
      sounds: [],
    }),
    "scenes/a.html": "<div>A</div>",
    "scenes/b.html": "<div>B</div>",
  };
  const cliDir = join(root, "cli-proj");
  const mcpDir = join(root, "mcp-proj");
  await writeFiles(cliDir, files);
  await writeFiles(mcpDir, files);

  // 组装结果一致
  const cliBuilt = await buildCommand({ projectDir: cliDir });
  assert.equal(cliBuilt.ok, true);
  const server = createMcpServer({ packageRoot: packageRootOf(), cwd: root });
  const mcpBuilt = okJson<{ success: boolean; ok: boolean; durationMs: number; sceneCount: number }>(
    await callTool(server, "build_composition", { project: "mcp-proj", inspect: false }),
  );
  assert.equal(mcpBuilt.ok, true);
  assert.equal(mcpBuilt.durationMs, cliBuilt.durationMs);
  assert.equal(mcpBuilt.sceneCount, cliBuilt.sceneCount);
  assert.equal(
    await readFile(join(mcpDir, "page.html"), "utf8"),
    await readFile(join(cliDir, "page.html"), "utf8"),
    "CLI build 与 MCP build_composition 产出的 page.html 应完全一致",
  );

  // 时间轴字段一致
  const cliTimeline = await timelineCommand({ projectDir: cliDir, detail: "full" });
  const mcpListed = okJson<{
    timeline: { durationMs: number; scenes: Array<{ id: string; startMs: number; endMs: number; localDurationMs: number }> };
  }>(await callTool(server, "manage_scenes", { project: "mcp-proj", action: "list" }));
  assert.equal(mcpListed.timeline.durationMs, cliTimeline.durationMs);
  assert.deepEqual(
    mcpListed.timeline.scenes.map((scene) => [scene.id, scene.startMs, scene.endMs, scene.localDurationMs]),
    cliTimeline.scenes.map((scene) => [scene.id, scene.startMs, scene.endMs, scene.durationMs]),
  );

  // 质量判断一致：同一 fake 渲染结果下，CLI check 与 MCP preview_sheet 的四层结论相同
  const fakeSheet = async () => ({
    entry: "page.html",
    width: 1920,
    height: 1080,
    frames: 3,
    timesMs: [0, 2500, 5000],
    durationMs: 5000,
    durationSource: "ff" as const,
    blockedRequests: [],
    pageErrors: [],
    scenes: [],
    captions: [],
    audioTracks: [],
    missingAudio: [],
    layoutIssues: [],
    coverage: {
      sampling: "uniform" as const,
      totalScenes: 0,
      coveredScenes: [],
      omittedScenes: [],
      transitionBoundariesMs: [],
      coveredTransitionBoundariesMs: [],
      omittedTransitionBoundariesMs: [],
    },
    image: Buffer.from("sheet"),
  });
  const cliCheck = await checkCommand({
    projectDir: cliDir,
    preset: "quick",
    runInspect: (options) => inspectCommand({ ...options, runSheet: () => fakeSheet() }),
  });
  const mcpInspect: typeof inspectCommand = (options) =>
    inspectCommand({ ...options, runSheet: () => fakeSheet() });
  const mcpServer = createMcpServer({
    packageRoot: packageRootOf(),
    cwd: root,
    commands: { inspect: mcpInspect },
  });
  const mcpSummary = okJson<{ status: string; issueCount: number; quality?: unknown }>(
    await callTool(mcpServer, "preview_sheet", { project: "mcp-proj", frames: 3 }),
  );
  assert.equal(mcpSummary.quality, undefined);
  assert.equal(mcpSummary.issueCount, cliCheck.issueCount);
  assert.equal(cliCheck.status, "pass");
  assert.equal(mcpSummary.status, "pass");
});
