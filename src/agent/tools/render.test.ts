import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionBus } from "../events.ts";
import { ChoiceRegistry } from "./choice.ts";
import type { ToolDeps } from "./deps.ts";
import { createTools } from "./index.ts";
import { renderVideoTool } from "./render.ts";

const result = {
  mp4: "index.mp4",
  width: 1920,
  height: 1080,
  fps: 30,
  durationMs: 12_000,
  totalFrames: 360,
  bytes: 1_234_567,
  durationSource: "animations" as const,
  warnings: ["页面引用了 1 个外部地址，导出时已拦截：https://cdn.example.com/x.css"],
  elapsedMs: 9000,
};

const make = (run: ToolDeps["exportVideo"]) => {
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
    exportVideo: async (options) => {
      calls.push(options);
      return run ? await run(options) : result;
    },
  };
  return { tool: renderVideoTool(deps), calls, events };
};

test("render_video：参数透传、进度走 onUpdate、details 带状态机要的字段、发 project_changed", async () => {
  const { tool, calls, events } = make(async (options) => {
    options.onProgress?.({ phase: "render", done: 1, total: 2, text: "渲染 1 / 2 帧" });
    options.onProgress?.({ phase: "encode", done: 2, total: 2, text: "编码中…" });
    return result;
  });
  const updates: any[] = [];
  const out = await tool.execute("c1", { canvas: "9:16", output: "out/index.mp4" }, undefined, (update) => updates.push(update));

  assert.equal(calls[0].projectDir, "/tmp/project");
  assert.equal(calls[0].canvas, "9:16");
  assert.equal(calls[0].output, "out/index.mp4");
  assert.equal(calls[0].signal, undefined);
  assert.deepEqual(updates.map((update) => update.details), [
    { phase: "render", done: 1, total: 2 },
    { phase: "encode", done: 2, total: 2 },
  ]);
  assert.deepEqual(out.details, { mp4: "index.mp4", width: 1920, height: 1080, fps: 30, durationMs: 12_000, totalFrames: 360, bytes: 1_234_567 });
  const text = (out.content[0] as { text: string }).text;
  assert.match(text, /已导出 index\.mp4：1920×1080，30fps，12\.0 秒，360 帧/);
  assert.match(text, /注意：页面引用了 1 个外部地址/);
  assert.ok(events.includes("project_changed"));
});

test("render_video：不传参数就用默认值；不支持的画幅直接报错、不启动导出", async () => {
  const { tool, calls } = make(undefined);
  await tool.execute("c1", {}, undefined, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].canvas, undefined);
  assert.equal(calls[0].output, undefined);

  await assert.rejects(tool.execute("c2", { canvas: "21:9" }, undefined, undefined), /不支持的画幅：21:9/);
  assert.equal(calls.length, 1);
});

test("render_video：导出失败原样抛出（pi 会变成 isError 的 toolResult）；已取消的 signal 不启动", async () => {
  const { tool, calls } = make(async () => {
    throw new Error("导出需要的外部依赖缺失：ffmpeg");
  });
  await assert.rejects(tool.execute("c1", {}, undefined, undefined), /ffmpeg/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(tool.execute("c2", {}, controller.signal, undefined));
  assert.equal(calls.length, 1, "取消的那次没有调导出");
});

test("render_video 在默认工具目录里", () => {
  const bus = new SessionBus("t");
  const names = createTools({
    projectDir: "",
    session: { projectDir: "", markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
  }).map((tool) => tool.name);
  assert.ok(names.includes("render_video"));
});
