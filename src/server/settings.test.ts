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
  maskAppKeys,
  readAppKeys,
  readSettings,
  SettingsStore,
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
      customEndpoint: { baseUrl: "https://x/v1", modelId: "m", contextWindow: -1, maxTokens: "abc" },
      extra: "忽略",
    }),
    "utf8",
  );
  const settings = await readSettings(file);
  assert.equal(settings.workCwd, "/tmp/work");
  assert.equal(settings.projectId, "p1");
  assert.deepEqual(settings.defaultModel, { provider: "anthropic", model: "claude" });
  assert.deepEqual(settings.disabledTools, ["bash"]);
  assert.equal(settings.customEndpoint?.contextWindow, 128_000, "非法数值退回默认");
  assert.equal(settings.customEndpoint?.maxTokens, 8192);

  await writeFile(file, JSON.stringify({ defaultModel: { provider: "anthropic" }, customEndpoint: { baseUrl: "https://x" } }), "utf8");
  const partial = await readSettings(file);
  assert.equal(partial.defaultModel, null, "缺 model 就整条丢掉");
  assert.equal(partial.customEndpoint, null, "缺 modelId 就整条丢掉");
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
