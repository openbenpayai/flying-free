/**
 * server 层集成测试：真起 HTTP + 真 SSE。
 * 会话用 faux provider（无网络），但 HTTP / SSE / 续传 / 背压都是真的。
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { SessionEventEnvelope } from "../agent/events.ts";
import { createApp } from "./app.ts";
import { SessionRegistry } from "./registry.ts";

interface Frame {
  id?: string;
  event?: string;
  data: string;
}

const startTestServer = async (
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
  fauxOptions: Parameters<typeof fauxProvider>[0] = {},
) => {
  const faux = fauxProvider(fauxOptions);
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const registry = new SessionRegistry({ idleMs: 60_000, sweepMs: 60_000 });
  const skills = { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] };
  const projectsRoot = await mkdtemp(join(tmpdir(), "ff-server-projects-"));
  // 隔离用户真实配置：settings / app-keys / keys 都落到临时目录。
  // 否则会读到开发者 ~/.flying-free/settings.json 里的 workCwd，建会话时去真实
  // 路径 mkdir（沙箱下 EPERM → 500）；测试必须自给自足、不依赖本机配置。
  const configDir = await mkdtemp(join(tmpdir(), "ff-server-config-"));
  const app = createApp({
    registry,
    models,
    skills,
    projectsRoot,
    settingsFile: join(configDir, "settings.json"),
    appKeysFile: join(configDir, "app-keys.json"),
    keysFile: join(configDir, "keys.json"),
    resolveModel: async () => faux.getModel(),
  });
  const { serve } = await import("@hono/node-server");
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    faux,
    registry,
    close: async () => {
      await registry.closeAll();
      // keep-alive 连接会让 close() 一直等；先强制断掉
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const post = (base: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** 打开一条 SSE 流，逐帧收集；stop() 用 AbortController 断开。 */
const openStream = async (base: string, id: string, headers?: Record<string, string>) => {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/sessions/${id}/events`, {
    ...(headers === undefined ? {} : { headers }),
    signal: controller.signal,
  });
  const frames: Frame[] = [];
  const reading = (async () => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n\n");
        while (index !== -1) {
          const raw = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const frame: Frame = { data: "" };
          for (const line of raw.split("\n")) {
            if (line.startsWith("id:")) frame.id = line.slice(3).trim();
            else if (line.startsWith("event:")) frame.event = line.slice(6).trim();
            else if (line.startsWith("data:")) frame.data += line.slice(5).trim();
          }
          frames.push(frame);
          index = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // abort 属于正常收尾
    }
  })();
  return {
    response,
    frames,
    envelopes: (): SessionEventEnvelope[] =>
      frames.filter((frame) => frame.id !== undefined).map((frame) => JSON.parse(frame.data) as SessionEventEnvelope),
    waitFor: async (predicate: (frame: Frame) => boolean, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !frames.some(predicate)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return frames.some(predicate);
    },
    stop: async () => {
      controller.abort();
      await reading;
    },
  };
};

const createSession = async (base: string): Promise<string> => {
  const created = await post(base, "/api/sessions", { projectId: "p1" });
  assert.equal(created.status, 200);
  return ((await created.json()) as { id: string }).id;
};

test("建会话 → SSE 收事件 → 发消息 → run_end", async () => {
  const server = await startTestServer([fauxAssistantMessage("你好")]);
  try {
    const id = await createSession(server.base);
    const stream = await openStream(server.base, id);
    assert.equal(stream.response.status, 200);
    assert.match(stream.response.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.ok(await stream.waitFor((frame) => frame.event === "open"), "应该先收到 open 帧");

    const sent = await post(server.base, `/api/sessions/${id}/messages`, { text: "hi" });
    assert.equal(sent.status, 202);
    assert.ok(await stream.waitFor((frame) => frame.data.includes('"run_end"')));
    await stream.stop();

    const events = stream.envelopes();
    assert.ok(events.some((envelope) => envelope.event.type === "text_delta"));
    assert.ok(events.some((envelope) => envelope.event.type === "run_end"));
    const ids = events.map((envelope) => envelope.id);
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "id 必须单调递增");
    assert.equal(new Set(ids).size, ids.length, "id 不重复");
  } finally {
    await server.close();
  }
});

test("Last-Event-ID 续传：只补发断开之后的事件", async () => {
  const server = await startTestServer([fauxAssistantMessage("一"), fauxAssistantMessage("二")]);
  try {
    const id = await createSession(server.base);

    const first = await openStream(server.base, id);
    await first.waitFor((frame) => frame.event === "open");
    await post(server.base, `/api/sessions/${id}/messages`, { text: "第一轮" });
    await first.waitFor((frame) => frame.data.includes('"run_end"'));
    await first.stop();
    const lastId = Number(first.frames.filter((frame) => frame.id !== undefined).at(-1)?.id);
    assert.ok(lastId > 0);

    // 断线期间再跑一轮
    await post(server.base, `/api/sessions/${id}/messages`, { text: "第二轮" });
    await new Promise((resolve) => setTimeout(resolve, 300));

    const resumed = await openStream(server.base, id, { "last-event-id": String(lastId) });
    await resumed.waitFor((frame) => frame.id !== undefined);
    await resumed.stop();

    assert.equal(resumed.frames.some((frame) => frame.event === "reset"), false);
    const replayed = resumed.envelopes().map((envelope) => envelope.id);
    assert.ok(replayed.length > 0, "应该补发断开期间的事件");
    assert.ok(replayed.every((value) => value > lastId), "续传不能重复已收到的 id");
  } finally {
    await server.close();
  }
});

test("未知会话 404；空消息 400；未知动作 400", async () => {
  const server = await startTestServer([]);
  try {
    assert.equal((await fetch(`${server.base}/api/sessions/nope`)).status, 404);
    assert.equal((await post(server.base, "/api/sessions/nope/messages", { text: "x" })).status, 404);
    const id = await createSession(server.base);
    assert.equal((await post(server.base, `/api/sessions/${id}/messages`, { text: "" })).status, 400);
    assert.equal((await post(server.base, `/api/sessions/${id}/actions`, { type: "nope" })).status, 400);
  } finally {
    await server.close();
  }
});

test("actions：set_stage 换阶段指令，compact 追加摘要", async () => {
  const server = await startTestServer([fauxAssistantMessage("你好"), fauxAssistantMessage("交接摘要")]);
  try {
    const id = await createSession(server.base);
    await post(server.base, `/api/sessions/${id}/messages`, { text: "hi" });
    await new Promise((resolve) => setTimeout(resolve, 200));

    const staged = await post(server.base, `/api/sessions/${id}/actions`, {
      type: "set_stage",
      stage: "generate",
      instruction: "当前阶段：生成",
    });
    assert.equal(staged.status, 200);

    const compacted = await post(server.base, `/api/sessions/${id}/actions`, { type: "compact" });
    assert.equal(compacted.status, 200);
    assert.equal(((await compacted.json()) as { compacted: boolean }).compacted, true);

    const snapshot = (await (await fetch(`${server.base}/api/sessions/${id}`)).json()) as {
      messages: { role: string }[];
    };
    assert.ok(snapshot.messages.some((message) => message.role === "summary"));
    assert.ok(snapshot.messages.some((message) => message.role === "system"));
  } finally {
    await server.close();
  }
});

test("ask_choice：SSE 收到 choice_requested，REST 回答后工具继续；重复回答幂等", async () => {
  const server = await startTestServer([
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "选哪个？",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      }),
    ]),
    fauxAssistantMessage("你选了 B"),
  ]);
  try {
    const id = await createSession(server.base);
    const stream = await openStream(server.base, id);
    await stream.waitFor((frame) => frame.event === "open");
    await post(server.base, `/api/sessions/${id}/messages`, { text: "问我" });
    assert.ok(await stream.waitFor((frame) => frame.data.includes("choice_requested")));

    const requested = stream.envelopes().find((envelope) => envelope.event.type === "choice_requested");
    assert.ok(requested && requested.event.type === "choice_requested");
    const toolCallId = requested.event.toolCallId;

    const answered = await post(server.base, `/api/sessions/${id}/choices/${toolCallId}`, { selectedIds: ["b"] });
    assert.equal(answered.status, 200);
    // 重复回答是幂等的：另一个入口（选稿面板）可能刚把这个决定做掉并解掉了这张卡
    const again = await post(server.base, `/api/sessions/${id}/choices/${toolCallId}`, { selectedIds: ["b"] });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as { alreadyResolved?: boolean }).alreadyResolved, true);

    assert.ok(await stream.waitFor((frame) => frame.data.includes('"run_end"')));
    await stream.stop();

    const snapshot = await (await fetch(`${server.base}/api/sessions/${id}`)).text();
    assert.match(snapshot, /你选了 B/);
  } finally {
    await server.close();
  }
});

test("abort：打断挂起的 ask_choice，run 以 aborted 结束", async () => {
  const server = await startTestServer([
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "选哪个？",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      }),
    ]),
  ]);
  try {
    const id = await createSession(server.base);
    const stream = await openStream(server.base, id);
    await stream.waitFor((frame) => frame.event === "open");
    await post(server.base, `/api/sessions/${id}/messages`, { text: "问我" });
    assert.ok(await stream.waitFor((frame) => frame.data.includes("choice_requested")));

    assert.equal((await post(server.base, `/api/sessions/${id}/abort`)).status, 200);
    assert.ok(await stream.waitFor((frame) => frame.data.includes('"run_end"')), "abort 后必须收尾");
    await stream.stop();

    // abort 打断的是挂起的工具：最后一条 assistant 仍是发起 toolUse 的那条，
    // 但工具结果必须是 isError，且不能再有下一次模型调用
    const toolEnd = stream
      .envelopes()
      .map((envelope) => envelope.event)
      .find((event) => event.type === "tool_end");
    assert.equal(toolEnd?.type === "tool_end" ? toolEnd.isError : undefined, true);
    assert.equal(server.faux.state.callCount, 1, "abort 后不应该再有模型调用");
    const snapshot = (await (await fetch(`${server.base}/api/sessions/${id}`)).json()) as {
      running: boolean;
      pendingChoices: string[];
    };
    assert.equal(snapshot.running, false);
    assert.deepEqual(snapshot.pendingChoices, [], "挂起的选择要被清掉");
  } finally {
    await server.close();
  }
});

test("DELETE 回收会话，之后 404", async () => {
  const server = await startTestServer([]);
  try {
    const id = await createSession(server.base);
    assert.equal((await fetch(`${server.base}/api/sessions/${id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${server.base}/api/sessions/${id}`)).status, 404);
  } finally {
    await server.close();
  }
});
