#!/usr/bin/env node
/**
 * 不开界面跑一遍内核（agent-design-v1 §20 验收）。
 *
 *   npm run cli -- --faux                       # 无网络：脚本化响应
 *   npm run cli -- --provider anthropic --model <id> --prompt "…"
 *   npm run cli -- --base-url https://… --model <id> --api-key-env MY_KEY --prompt "…"
 *   追加 --record <file> 把请求体 / 响应头 / 厂商原始流事件录成 JSONL（做回放 fixture 用）
 */
import { appendFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { SessionEventEnvelope } from "./events.ts";
import { createModelRegistry, registerBuiltinProviders, registerCustomEndpoint } from "./models.ts";
import { Session } from "./session.ts";
import { loadSkills } from "./skills/index.ts";
import type { Model, MutableModels } from "./types.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const format = (envelope: SessionEventEnvelope): string | undefined => {
  const event = envelope.event;
  if (event.type === "text_delta") return event.delta;
  if (event.type === "thinking_delta") return undefined;
  return `[${envelope.id}] ${JSON.stringify(event)}`;
};

const main = async (): Promise<void> => {
  const provider = flag("provider");
  const baseUrl = flag("base-url");
  const useFaux = args.includes("--faux") || (provider === undefined && baseUrl === undefined);
  const projectDir = await mkdtemp(join(tmpdir(), "flying-free-cli-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "flying-free-cli-sessions-"));
  const skills = await loadSkills(join(dirname(fileURLToPath(import.meta.url)), "skills"));
  const recordPath = flag("record");
  const record = async (kind: string, payload: unknown): Promise<void> => {
    if (!recordPath) return;
    await appendFile(recordPath, `${JSON.stringify({ ts: Date.now(), kind, payload })}\n`);
  };
  const recorder = {
    onPayload: async (payload: unknown) => void (await record("payload", payload)),
    onResponse: async (response: unknown) => void (await record("response", response)),
    onProviderStreamEvent: async (event: unknown) => void (await record("stream", event)),
  };
  const base = {
    sessionId: `cli-${Date.now()}`,
    projectId: "cli",
    projectDir,
    sessionsDir,
    skills,
    ...recorder,
  };

  let session: Session;
  let prompt: string;
  if (useFaux) {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("list_dir", { path: "." })]),
      fauxAssistantMessage([fauxToolCall("write_file", { path: "hello.txt", content: "hello\n" })]),
      fauxAssistantMessage("已经列出目录并写了 hello.txt。"),
    ]);
    session = await Session.open({ ...base, model: faux.getModel(), models });
    prompt = flag("prompt") ?? "看看项目里有什么，然后写一个 hello.txt";
  } else {
    let models: MutableModels;
    let model: Model<any> | undefined;
    if (baseUrl) {
      // 自定义 OpenAI 兼容端点：key 从环境变量读，不进命令行
      const keyEnv = flag("api-key-env") ?? "OPENAI_API_KEY";
      const apiKey = process.env[keyEnv];
      if (!apiKey) throw new Error(`环境变量 ${keyEnv} 没有值`);
      const modelId = flag("model") ?? "gpt-4o-mini";
      models = createModelRegistry();
      registerCustomEndpoint(models, {
        id: "cli-custom",
        protocol: "openai-completions",
        baseUrl,
        apiKey,
        models: [{ id: modelId }],
        contextWindow: Number(flag("context-window") ?? 128_000),
        maxTokens: Number(flag("max-tokens") ?? 8192),
        reasoning: false,
      });
      model = models.getModel("cli-custom", modelId);
    } else {
      // 创作台只用自配端点；CLI 保留 `--provider anthropic` 这条调试路径（显式注册内置 provider）
      models = createModelRegistry();
      await registerBuiltinProviders(models);
      const modelId = flag("model");
      model = modelId ? models.getModel(provider as string, modelId) : (await models.getAvailable(provider))[0];
    }
    if (!model) {
      throw new Error(
        `找不到模型 ${provider ?? baseUrl}/${flag("model") ?? ""}；先在 ~/.flying-free/keys.json 里配好 key，或用 --base-url 走自定义端点`,
      );
    }
    session = await Session.open({ ...base, model, models });
    prompt = flag("prompt") ?? "你好";
  }

  session.bus.subscribe((envelope) => {
    const line = format(envelope);
    if (line !== undefined) process.stdout.write(line.endsWith("\n") ? line : `${line}\n`);
  });
  await session.send(prompt);
  await session.close();
};

await main();
