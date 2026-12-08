#!/usr/bin/env node
/**
 * 不开界面跑一遍内核（agent-design-v1 §20 验收）。
 *
 *   npm run cli -- --faux                      # 无网络：脚本化响应，跑通"发消息 → 流式 → 调工具 → 回填"
 *   npm run cli -- --provider anthropic --model <id> --prompt "…"
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createModelRegistry } from "./models.ts";
import { Session } from "./session.ts";
import { loadSkills } from "./skills/index.ts";
import type { SessionEventEnvelope } from "./events.ts";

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
  const useFaux = args.includes("--faux") || provider === undefined;
  const projectDir = await mkdtemp(join(tmpdir(), "flying-free-cli-"));
  const sessionsDir = await mkdtemp(join(tmpdir(), "flying-free-cli-sessions-"));
  const skills = await loadSkills(join(dirname(fileURLToPath(import.meta.url)), "skills"));
  const base = {
    sessionId: `cli-${Date.now()}`,
    projectId: "cli",
    projectDir,
    sessionsDir,
    skills,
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
    const models = createModelRegistry();
    const modelId = flag("model");
    const model = modelId ? models.getModel(provider, modelId) : (await models.getAvailable(provider))[0];
    if (!model) throw new Error(`找不到模型 ${provider}/${modelId ?? ""}；先在 ~/.flying-free/keys.json 里配好 key`);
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
