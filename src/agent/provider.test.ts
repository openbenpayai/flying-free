/**
 * 第 7 步：真实 provider 路径的验证。
 *
 * 没有真 key，所以起一个本地 HTTP 端点，按 Anthropic Messages 与 OpenAI Chat Completions
 * 两种 SSE 协议回放脚本化响应，把 pi-ai 适配器 → streamFn 包装 → Agent → Session
 * 这条真实链路完整跑一遍：鉴权、请求体（工具声明 / system / max_tokens）、流式解析、
 * usage 与 cost、工具执行、429 的回合级重试、无 key 时不抛错。
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, createProvider, getAttributionHeaders, mergeClientIdentity } from "@earendil-works/pi-ai";
import * as anthropicMessages from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletions from "@earendil-works/pi-ai/api/openai-completions";
import { DEFAULT_AGENT_IDENTITY } from "@earendil-works/pi-agent-core";
import type { SessionEvent } from "./events.ts";
import { FileCredentialStore, registerEndpointProvider } from "./models.ts";
import { Session } from "./session.ts";
import type { Api, Model, Models } from "./types.ts";

interface Captured {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

interface FakeEndpoint {
  baseUrl: string;
  captured: Captured[];
  /** 让前 n 个请求返回 429 */
  failWith429: number;
  close(): Promise<void>;
}

const sse = (events: string[]): string => events.map((event) => `${event}\n\n`).join("");

const anthropicToolCall = sse([
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-test","usage":{"input_tokens":120,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"list_dir","input":{}}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\".\\"}"}}',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":8}}',
  'event: message_stop\ndata: {"type":"message_stop"}',
]);

const anthropicText = sse([
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","model":"claude-test","usage":{"input_tokens":200,"output_tokens":0,"cache_read_input_tokens":100,"cache_creation_input_tokens":0}}}',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}',
  'event: message_stop\ndata: {"type":"message_stop"}',
]);

const openaiToolCall = sse([
  'data: {"id":"c1","model":"gpt-test","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"list_dir","arguments":""}}]}}]}',
  'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\".\\"}"}}]}}]}',
  'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
  'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}',
  "data: [DONE]",
]);

const openaiText = sse([
  'data: {"id":"c2","model":"gpt-test","choices":[{"index":0,"delta":{"content":"你好"}}]}',
  'data: {"id":"c2","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
  'data: {"id":"c2","choices":[],"usage":{"prompt_tokens":200,"completion_tokens":3,"total_tokens":203}}',
  "data: [DONE]",
]);

const startEndpoint = async (kind: "anthropic" | "openai"): Promise<FakeEndpoint> => {
  const captured: Captured[] = [];
  const endpoint: FakeEndpoint = { baseUrl: "", captured, failWith429: 0, close: async () => {} };

  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      captured.push({
        url: request.url ?? "",
        headers: request.headers,
        body: raw.length > 0 ? JSON.parse(raw) : undefined,
      });
      if (endpoint.failWith429 > 0) {
        endpoint.failWith429--;
        response.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
        response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "rate limit" } }));
        return;
      }
      // 第一次请求回工具调用，之后回文本
      const isFirst = captured.length === 1;
      const body =
        kind === "anthropic" ? (isFirst ? anthropicToolCall : anthropicText) : isFirst ? openaiToolCall : openaiText;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(body);
    });
  };

  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  endpoint.baseUrl = `http://127.0.0.1:${port}`;
  endpoint.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return endpoint;
};

const testModel = (api: Api, provider: string, baseUrl: string): Model<Api> => ({
  id: `${provider}-model`,
  name: `${provider} model`,
  api,
  provider,
  baseUrl,
  reasoning: false,
  input: ["text", "image"],
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200_000,
  maxTokens: 4096,
});

const registry = (kind: "anthropic" | "openai", baseUrl: string, apiKey: string | undefined): { models: Models; model: Model<Api> } => {
  const api: Api = kind === "anthropic" ? "anthropic-messages" : "openai-completions";
  const providerId = kind === "anthropic" ? "test-anthropic" : "test-openai";
  const model = testModel(api, providerId, baseUrl);
  const models = createModels();
  models.setProvider(
    createProvider({
      id: providerId,
      baseUrl,
      auth: {
        apiKey: {
          name: "API Key",
          resolve: async () => (apiKey === undefined ? undefined : { auth: { apiKey }, source: "test" }),
        },
      },
      models: [model],
      api: { [api]: kind === "anthropic" ? anthropicMessages : openaiCompletions },
    }),
  );
  return { models, model };
};

const openSession = async (models: Models, model: Model<Api>) => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-provider-project-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "ff-provider-store-"));
  const session = await Session.open({
    sessionId: "s1",
    projectId: "p1",
    projectDir,
    sessionsDir,
    model,
    models,
    // SDK 层不重试，只留我们的回合级重试，便于数请求次数
    streamDefaults: { providerRetries: 0 },
    // 联网搜索配好才会声明 web_search（下面比对的工具快照按"配好了"写）
    appKeys: async () => ({ webSearchUrl: "https://api.tavily.com/search", webSearchKey: ["test", "key"].join("-") }),
    retry: { baseDelayMs: 1, maxRetries: 2, maxAgentDelayMs: 5 },
  });
  const events: SessionEvent[] = [];
  session.bus.subscribe((envelope) => events.push(envelope.event));
  return { session, events };
};

for (const kind of ["anthropic", "openai"] as const) {
  test(`${kind} 适配器：鉴权、工具声明、流式解析、usage / cost、工具执行`, async () => {
    const endpoint = await startEndpoint(kind);
    const { models, model } = registry(kind, endpoint.baseUrl, "test-key");
    const { session, events } = await openSession(models, model);

    await session.send("列一下项目目录");
    await session.close();
    await endpoint.close();

    // 请求头：鉴权 + User-Agent，没有 pi 的归因 header
    assert.equal(endpoint.captured.length, 2);
    const headers = endpoint.captured[0]!.headers;
    const auth = kind === "anthropic" ? headers["x-api-key"] : headers.authorization;
    assert.equal(auth, kind === "anthropic" ? "test-key" : "Bearer test-key");
    assert.ok(typeof headers["user-agent"] === "string" && headers["user-agent"].length > 0);
    const headerNames = Object.keys(headers).join(" ").toLowerCase();
    assert.equal(headerNames.includes("http-referer"), false);
    assert.equal(headerNames.includes("x-openrouter-title"), false);

    // 请求体：工具声明、system、max_tokens、stream
    const body = endpoint.captured[0]!.body;
    assert.equal(body.stream, true);
    const declared = (body.tools as any[]).map((tool) => tool.name ?? tool.function?.name);
    assert.deepEqual(declared.sort(), ["ask_choice", "edit_file", "list_dir", "preview_sheet", "read_file", "read_skill", "render_video", "spawn_subagents", "synth_voice", "web_fetch", "web_search", "write_file"]);
    assert.ok((body.max_tokens ?? body.max_completion_tokens) > 0);
    const systemText = JSON.stringify(kind === "anthropic" ? body.system : body.messages[0]);
    assert.match(systemText, /创作台/);

    // 第二轮请求带上了工具结果
    const second = JSON.stringify(endpoint.captured[1]!.body);
    assert.match(second, /list_dir/);

    // 工具真的执行了，run 正常结束
    assert.ok(events.some((event) => event.type === "tool_start" && event.toolName === "list_dir"));
    const toolEnd = events.find((event) => event.type === "tool_end");
    assert.equal(toolEnd?.type === "tool_end" && toolEnd.isError, false);
    const runEnd = events.find((event) => event.type === "run_end");
    assert.equal(runEnd?.type === "run_end" && runEnd.stopReason, "stop");
    assert.equal(events.some((event) => event.type === "error"), false);

    // usage 与 cost 由 pi-ai 按目录价算好
    const assistant = [...session.messages].reverse().find((message) => message.role === "assistant");
    assert.ok(assistant && assistant.role === "assistant");
    assert.equal(assistant.usage.output, 3);
    assert.ok(assistant.usage.input + assistant.usage.cacheRead > 0);
    assert.ok(assistant.usage.cost.total > 0);
  });
}

test("自配端点：一个 provider 挂多个模型，按协议挂对应适配器", async () => {
  const models = createModels();
  registerEndpointProvider(models, {
    id: "gw",
    protocol: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    models: [{ id: "claude-sonnet-4-5" }, { id: "claude-opus-4-1", name: "Opus" }],
    contextWindow: 200_000,
    maxTokens: 8192,
    reasoning: false,
  });
  registerEndpointProvider(models, {
    id: "resp",
    protocol: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    models: [{ id: "gpt-5" }],
    contextWindow: 400_000,
    maxTokens: 128_000,
    reasoning: true,
  });
  assert.deepEqual(
    models.getModels("gw").map((model) => `${model.id}:${model.name}:${model.api}`),
    ["claude-sonnet-4-5:claude-sonnet-4-5:anthropic-messages", "claude-opus-4-1:Opus:anthropic-messages"],
  );
  assert.equal(models.getModel("resp", "gpt-5")?.api, "openai-responses");
  assert.equal((await models.getAvailable()).length, 3);
});

test("自配 Anthropic 端点：走 /v1/messages + x-api-key，密钥在请求时从 keys.json 读", async () => {
  const endpoint = await startEndpoint("anthropic");
  const dir = await mkdtemp(join(tmpdir(), "ff-endpoint-keys-"));
  const store = new FileCredentialStore(join(dir, "keys.json"));
  await store.modify("gw", async () => ({ type: "api_key", key: "test-key" }));
  const models = createModels({ credentials: store });
  registerEndpointProvider(models, {
    id: "gw",
    protocol: "anthropic-messages",
    baseUrl: endpoint.baseUrl,
    models: [{ id: "claude-sonnet-4-5" }],
    contextWindow: 200_000,
    maxTokens: 4096,
    reasoning: false,
  });
  const model = models.getModel("gw", "claude-sonnet-4-5");
  assert.ok(model);
  const { session, events } = await openSession(models, model);

  await session.send("你好");
  await session.close();
  await endpoint.close();

  assert.match(endpoint.captured[0]?.url ?? "", /^\/v1\/messages(\?|$)/);
  assert.equal(endpoint.captured[0]?.headers["x-api-key"], "test-key");
  assert.equal(events.some((event) => event.type === "error"), false);
});

test("429：SDK 层不重试，我们的回合级重试接手", async () => {
  const endpoint = await startEndpoint("anthropic");
  endpoint.failWith429 = 1;
  const { models, model } = registry("anthropic", endpoint.baseUrl, "test-key");
  const { session, events } = await openSession(models, model);

  await session.send("你好");
  await session.close();
  await endpoint.close();

  assert.ok(events.some((event) => event.type === "retry_scheduled" && event.attempt === 1));
  assert.ok(events.some((event) => event.type === "retry_started"));
  assert.equal(events.some((event) => event.type === "error"), false);
  // 第一次 429，重试那一次直接拿到文本（端点只对第一个请求回工具调用）
  assert.equal(endpoint.captured.length, 2);
  const runEnds = events.filter((event): event is Extract<SessionEvent, { type: "run_end" }> => event.type === "run_end");
  assert.equal(runEnds.length, 2, "失败一次 + 重试一次");
  assert.equal(runEnds[0]?.stopReason, "error");
  assert.equal(runEnds.at(-1)?.stopReason, "stop");
});

test("没有 key：streamFn 不抛错，失败编码进流，run 以 error 事件结束", async () => {
  const endpoint = await startEndpoint("openai");
  const { models, model } = registry("openai", endpoint.baseUrl, undefined);
  const { session, events } = await openSession(models, model);

  await session.send("你好");
  await session.close();
  await endpoint.close();

  const errors = events.filter((event): event is Extract<SessionEvent, { type: "error" }> => event.type === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.code, "provider_error");
  assert.equal(endpoint.captured.length, 0, "没有 key 就不应该发出请求");
});

test("identity：默认归因于 pi，我们传 attribution: null 之后不再发", () => {
  const target = { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1" };
  const piDefault = mergeClientIdentity(DEFAULT_AGENT_IDENTITY, undefined);
  assert.ok(getAttributionHeaders(target, piDefault)["HTTP-Referer"]);
  const ours = mergeClientIdentity(DEFAULT_AGENT_IDENTITY, { attribution: null });
  assert.deepEqual(getAttributionHeaders(target, ours), {});
});

test("keys.json：读写、串行化、0600", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ff-keys-"));
  const file = join(dir, "keys.json");
  const store = new FileCredentialStore(file);

  assert.equal(await store.read("anthropic"), undefined);
  await store.modify("anthropic", async () => ({ type: "api_key", key: "sk-test" }));
  assert.deepEqual(await store.read("anthropic"), { type: "api_key", key: "sk-test" });
  assert.deepEqual(await store.list(), [{ providerId: "anthropic", type: "api_key" }]);

  // modify 返回 undefined = 不改
  await store.modify("anthropic", async () => undefined);
  assert.equal((await store.read("anthropic"))?.type, "api_key");

  await store.delete("anthropic");
  assert.equal(await store.read("anthropic"), undefined);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});
