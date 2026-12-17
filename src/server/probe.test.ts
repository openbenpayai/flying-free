/**
 * 探测上游模型列表（`probe.ts`）的纯解析 + 失败路径测试。
 * HTTP 路由层的端到端行为在 `api.test.ts` 里用真 HTTP 上游验证。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { modelsUrlOf, parseModelList, probeHeaders, probeModels } from "./probe.ts";

test("探测地址与鉴权头按协议区分", () => {
  assert.equal(modelsUrlOf("https://api.deepseek.com/v1/", "openai-completions"), "https://api.deepseek.com/v1/models");
  assert.equal(modelsUrlOf("https://api.openai.com/v1", "openai-responses"), "https://api.openai.com/v1/models");
  assert.equal(modelsUrlOf("https://api.anthropic.com", "anthropic-messages"), "https://api.anthropic.com/v1/models");
  assert.equal(modelsUrlOf("https://api.anthropic.com/v1", "anthropic-messages"), "https://api.anthropic.com/v1/models");

  assert.deepEqual(probeHeaders("openai-completions", "k"), { accept: "application/json", authorization: "Bearer k" });
  assert.deepEqual(probeHeaders("openai-responses", ""), { accept: "application/json" });
  assert.deepEqual(probeHeaders("anthropic-messages", "k"), {
    accept: "application/json",
    "anthropic-version": "2023-06-01",
    "x-api-key": "k",
  });
});

test("解析模型列表：支持 data / models / 裸数组，去重排序，按协议过滤 native_endpoints", () => {
  const fromData = parseModelList({ data: [{ id: "b" }, { id: "a" }, { id: "b" }, {}] }, "openai-completions");
  assert.deepEqual(
    fromData.map((model) => model.id),
    ["a", "b"],
  );

  const fromModels = parseModelList({ models: ["m2", { name: "m1" }] }, "openai-completions");
  assert.deepEqual(
    fromModels.map((model) => model.id),
    ["m1", "m2"],
  );

  const bare = parseModelList([{ id: "x", display_name: "X 模型", max_output_tokens: 8192 }], "openai-completions");
  assert.deepEqual(bare, [{ id: "x", name: "X 模型", maxTokens: 8192 }]);

  const filtered = parseModelList(
    {
      data: [
        { id: "chat", native_endpoints: ["/v1/chat/completions"] },
        { id: "resp", native_endpoints: ["/v1/responses"] },
        { id: "msg", native_endpoints: ["/v1/messages"] },
        { id: "all", native_endpoints: ["/v1/chat/completions", "/v1/responses", "/v1/messages"] },
      ],
    },
    "anthropic-messages",
  );
  assert.deepEqual(
    filtered.map((model) => model.id),
    ["all", "msg"],
  );
});

test("探测失败：超时给出可读 502，且不泄露密钥", async () => {
  // 只收不回：让 fetch 撞上超时
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await assert.rejects(
      probeModels({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        protocol: "openai-completions",
        apiKey: "secret-key",
        timeoutMs: 60,
      }),
      (error: unknown) => {
        assert.equal((error as { status?: number }).status, 502);
        assert.match((error as Error).message, /超时/);
        assert.equal((error as Error).message.includes("secret-key"), false);
        return true;
      },
    );
  } finally {
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
