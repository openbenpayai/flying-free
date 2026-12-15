import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionBus } from "../events.ts";
import { ChoiceRegistry } from "./choice.ts";
import type { ToolDeps } from "./deps.ts";
import { createTools } from "./index.ts";
import { previewSheetTool } from "./sheet.ts";

const result = {
  entry: "index.html",
  width: 1920,
  height: 1080,
  frames: 6,
  timesMs: [0, 1000, 2000, 3000, 4000, 5000],
  durationMs: 5000,
  durationSource: "default" as const,
  blockedRequests: ["https://cdn.example.com/x.css"],
  pageErrors: ["ReferenceError: foo is not defined"],
  image: Buffer.from([0xff, 0xd8, 0xff]),
};

const make = (run: ToolDeps["previewSheet"]) => {
  const bus = new SessionBus("t");
  const events: string[] = [];
  bus.subscribe(({ event }) => events.push(event.type));
  const calls: any[] = [];
  const deps: ToolDeps = {
    projectDir: "/tmp/project",
    session: { projectDir: "/tmp/project", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
    previewSheet: async (options) => {
      calls.push(options);
      // 真实现会把入口回填到结果里（默认 index.html）
      return run ? await run(options) : { ...result, entry: options.entry ?? result.entry };
    },
  };
  return { tool: previewSheetTool(deps), calls, events };
};

test("preview_sheet：参数透传；结果带文字摘要 + 一张拼图；只读（不发 project_changed）", async () => {
  const { tool, calls, events } = make(undefined);
  const updates: any[] = [];
  const out = await tool.execute("c1", { path: "drafts/A.html", frames: 4, canvas: "9:16" }, undefined, (update) => updates.push(update));

  assert.equal(calls[0].projectDir, "/tmp/project");
  assert.equal(calls[0].entry, "drafts/A.html");
  assert.equal(calls[0].frames, 4);
  assert.equal(calls[0].canvas, "9:16");
  assert.equal(calls[0].signal, undefined);
  assert.deepEqual(updates.map((update) => update.details), [{ phase: "open" }]);

  assert.equal(out.content.length, 2);
  const text = (out.content[0] as { text: string }).text;
  assert.match(text, /drafts\/A\.html：1920×1080，按成片时长 5\.0 秒截了 6 帧/);
  assert.match(text, /时长来源：默认 5 秒/);
  assert.match(text, /页面没有声明时长/);
  assert.match(text, /外网地址，导出时会被拦截/);
  assert.match(text, /页面有 1 条报错/);
  const image = out.content[1] as { type: string; data: string; mimeType: string };
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/jpeg");
  assert.equal(image.data, result.image.toString("base64"));

  assert.deepEqual(out.details, {
    path: "drafts/A.html",
    frames: 6,
    width: 1920,
    height: 1080,
    durationMs: 5000,
    durationSource: "default",
    blockedRequests: result.blockedRequests,
    pageErrors: result.pageErrors,
    bytes: 3,
  });
  assert.ok(!events.includes("project_changed"), "自检是只读的，不该通知前端重拉项目");
});

test("preview_sheet：不传参数就用默认值；不支持的画幅直接报错、不起 Chrome", async () => {
  const { tool, calls } = make(undefined);
  await tool.execute("c1", {}, undefined, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].entry, undefined);
  assert.equal(calls[0].frames, undefined);
  assert.equal(calls[0].canvas, undefined);

  await assert.rejects(tool.execute("c2", { canvas: "21:9" }, undefined, undefined), /不支持的画幅：21:9/);
  assert.equal(calls.length, 1);
});

test("preview_sheet：失败原样抛出（pi 会变成 isError 的 toolResult）；已取消的 signal 不启动", async () => {
  const { tool, calls } = make(async () => {
    throw new Error("自检需要 headless Chrome，没找到");
  });
  await assert.rejects(tool.execute("c1", {}, undefined, undefined), /headless Chrome/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(tool.execute("c2", {}, controller.signal, undefined));
  assert.equal(calls.length, 1, "取消的那次没有调自检");
});

test("preview_sheet 在默认工具目录里", () => {
  const bus = new SessionBus("t");
  const names = createTools({
    projectDir: "",
    session: { projectDir: "", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
  }).map((tool) => tool.name);
  assert.ok(names.includes("preview_sheet"));
});
