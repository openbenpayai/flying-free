/**
 * 全局设置（`settings.ts`）：默认值、坏文件容错、合并写入、密钥掩码与清除。
 */
import assert from "node:assert/strict";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  defaultSettings,
  isEndpointId,
  maskAppKeys,
  nextEndpointId,
  readAppKeys,
  readSettings,
  SettingsStore,
  slugEndpointId,
  updateAppKeys,
} from "./settings.ts";

const tempFile = async (name: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-settings-"));
  return join(dir, name);
};

test("读不到文件 / 坏 JSON / 非对象：一律退回默认值", async () => {
  const file = await tempFile("settings.json");
  assert.deepEqual(await readSettings(file), defaultSettings());

  await writeFile(file, "{ 坏", "utf8");
  assert.deepEqual(await readSettings(file), defaultSettings());

  await writeFile(file, JSON.stringify([1, 2]), "utf8");
  assert.deepEqual(await readSettings(file), defaultSettings());
});

test("解析：只认合法字段，非法值被丢掉", async () => {
  const file = await tempFile("settings.json");
  await writeFile(
    file,
    JSON.stringify({
      workCwd: "  /tmp/work  ",
      projectId: "p1",
      defaultModel: { provider: "anthropic", model: "claude" },
      disabledTools: ["bash", 42],
      endpoints: [
        { id: "deepseek", baseUrl: "https://x/v1", modelId: "m", contextWindow: -1, maxTokens: "abc" },
        { id: "坏 id", baseUrl: "https://y/v1", modelId: "m" },
        { id: "no-model", baseUrl: "https://z/v1" },
      ],
      extra: "忽略",
    }),
    "utf8",
  );
  const settings = await readSettings(file);
  assert.equal(settings.workCwd, "/tmp/work");
  assert.equal(settings.projectId, "p1");
  assert.deepEqual(settings.defaultModel, { provider: "anthropic", model: "claude" });
  assert.deepEqual(settings.disabledTools, ["bash"]);
  assert.equal(settings.endpoints.length, 1, "非法 id / 缺 modelId 的端点整条丢掉");
  assert.equal(settings.endpoints[0]?.id, "deepseek");
  assert.equal(settings.endpoints[0]?.contextWindow, 128_000, "非法数值退回默认");
  assert.equal(settings.endpoints[0]?.maxTokens, 8192);

  await writeFile(file, JSON.stringify({ defaultModel: { provider: "anthropic" } }), "utf8");
  const partial = await readSettings(file);
  assert.equal(partial.defaultModel, null, "缺 model 就整条丢掉");
  assert.deepEqual(partial.endpoints, []);
});

test("端点新结构：多模型 + 协议；旧 modelId 归一成单模型列表；未知协议退回 Chat Completions", async () => {
  const file = await tempFile("settings.json");
  await writeFile(
    file,
    JSON.stringify({
      endpoints: [
        {
          id: "gw",
          name: "网关",
          protocol: "anthropic-messages",
          baseUrl: "https://api.anthropic.com",
          models: [
            { id: "claude-sonnet-4-5" },
            { id: "claude-opus-4-1", name: "Opus" },
            { id: "claude-sonnet-4-5" },
            { id: " " },
          ],
        },
        { id: "legacy", baseUrl: "https://x/v1", modelId: "old-model" },
        { id: "bogus", protocol: "grpc", baseUrl: "https://y/v1", models: [{ id: "m" }] },
      ],
    }),
    "utf8",
  );
  const settings = await readSettings(file);
  assert.equal(settings.endpoints.length, 3);
  assert.equal(settings.endpoints[0]?.protocol, "anthropic-messages");
  assert.deepEqual(settings.endpoints[0]?.models, [
    { id: "claude-sonnet-4-5" },
    { id: "claude-opus-4-1", name: "Opus" },
  ]);
  assert.equal(settings.endpoints[1]?.protocol, "openai-completions");
  assert.deepEqual(settings.endpoints[1]?.models, [{ id: "old-model" }]);
  assert.equal(settings.endpoints[2]?.protocol, "openai-completions");
});

test("maxTurns：默认 60；只认 1–500 的整数，非法值退回默认", async () => {
  assert.equal(defaultSettings().maxTurns, 60);
  const file = await tempFile("settings.json");
  await writeFile(file, JSON.stringify({ maxTurns: 120 }), "utf8");
  assert.equal((await readSettings(file)).maxTurns, 120);
  for (const bad of [0, -1, 1.5, 501, "80", null]) {
    await writeFile(file, JSON.stringify({ maxTurns: bad }), "utf8");
    assert.equal((await readSettings(file)).maxTurns, 60, `非法 ${String(bad)} 退回 60`);
  }
});

test("迁移：旧版单个 customEndpoint 变成列表里的第一项", async () => {
  const file = await tempFile("settings.json");
  await writeFile(
    file,
    JSON.stringify({ customEndpoint: { baseUrl: "https://llm.example/v1", modelId: "my-model", contextWindow: 64_000 } }),
    "utf8",
  );
  const settings = await readSettings(file);
  assert.equal(settings.endpoints.length, 1);
  assert.equal(settings.endpoints[0]?.id, "custom", "沿用 keys.json 里旧密钥的 provider id");
  assert.equal(settings.endpoints[0]?.baseUrl, "https://llm.example/v1");
  assert.equal(settings.endpoints[0]?.contextWindow, 64_000);

  // 已经有 endpoints 时不再重复迁移
  await writeFile(
    file,
    JSON.stringify({
      customEndpoint: { baseUrl: "https://llm.example/v1", modelId: "my-model" },
      endpoints: [{ id: "custom", baseUrl: "https://new.example/v1", modelId: "m2" }],
    }),
    "utf8",
  );
  const next = await readSettings(file);
  assert.equal(next.endpoints.length, 1);
  assert.equal(next.endpoints[0]?.baseUrl, "https://new.example/v1");
});

test("端点 id：slug 化 + 冲突加后缀", () => {
  assert.equal(slugEndpointId("DeepSeek 官方"), "deepseek");
  assert.equal(slugEndpointId("!!"), "llm");
  assert.equal(nextEndpointId("DeepSeek", []), "deepseek");
  assert.equal(nextEndpointId("DeepSeek", ["deepseek"]), "deepseek-2");
  assert.equal(nextEndpointId("DeepSeek", ["deepseek", "deepseek-2"]), "deepseek-3");
  assert.ok(isEndpointId("deepseek-2"));
  assert.equal(isEndpointId("DeepSeek"), false, "大写不合法");
  assert.equal(isEndpointId("-x"), false);
});

test("SettingsStore：合并写入、串行化、0600", async () => {
  const file = await tempFile("settings.json");
  const store = new SettingsStore(file);
  assert.equal((await store.read()).workCwd, null);

  await store.update({ workCwd: "/tmp/a" });
  await store.update({ projectId: "p1" });
  assert.equal((await store.read()).workCwd, "/tmp/a", "后一次写入不能把前一次抹掉");
  assert.equal((await store.read()).projectId, "p1");

  await store.update({ workCwd: null });
  assert.equal((await store.read()).workCwd, null);

  // 并发写：两个 update 都基于同一个初始状态时，后落地的会被前一个的字段带上
  await Promise.all([store.update({ projectId: "p2" }), store.update({ projectId: "p3" })]);
  assert.ok(["p2", "p3"].includes((await store.read()).projectId ?? ""));

  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("app-keys：读不到就是空；合并写入；空串清除；只回传末四位", async () => {
  const file = await tempFile("app-keys.json");
  assert.deepEqual(await readAppKeys(file), {});

  const saved = await updateAppKeys({ ttsKey: "sk-tts-1234", ttsUrl: "https://tts.example" }, file);
  assert.equal(saved.ttsKey, "sk-tts-1234");

  // 只改地址，不动 key
  const after = await updateAppKeys({ ttsUrl: "https://tts2.example" }, file);
  assert.equal(after.ttsKey, "sk-tts-1234");
  assert.equal(after.ttsUrl, "https://tts2.example");

  const masked = maskAppKeys(after);
  assert.deepEqual(masked.ttsKey, { set: true, hint: "1234" });
  assert.equal(masked.ttsUrl, "https://tts2.example");
  assert.deepEqual(masked.webSearchKey, { set: false });
  assert.equal(JSON.stringify(masked).includes("sk-tts"), false, "掩码里不能出现完整密钥");

  const cleared = await updateAppKeys({ ttsKey: "" }, file);
  assert.equal(cleared.ttsKey, undefined);
  assert.equal(cleared.ttsUrl, "https://tts2.example", "清除 key 不影响地址");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("短密钥的掩码只给四个点", () => {
  const masked = maskAppKeys({ webSearchKey: "abc" });
  assert.deepEqual(masked.webSearchKey, { set: true, hint: "····" });
});
