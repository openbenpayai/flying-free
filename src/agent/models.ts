/**
 * 模型目录与鉴权：整体交给 pi-ai。我们只提供凭据存储（keys.json）和自定义端点的装配。
 *
 * 只走子路径 import，避免把全部 provider 目录拉进 bundle（agent-design-v1 §3.3）。
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import * as openaiCompletions from "@earendil-works/pi-ai/api/openai-completions";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ClientIdentity, Credential, CredentialStore, MutableModels } from "./types.ts";

export const defaultKeysFile = (): string => join(homedir(), ".flying-free", "keys.json");

/**
 * `~/.flying-free/keys.json`（0600）实现 pi-ai 的 CredentialStore：
 * 按 providerId 一份凭据，`modify` 是唯一写路径，按 provider 串行化。
 */
export class FileCredentialStore implements CredentialStore {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  private async readAll(): Promise<Record<string, Credential>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as Record<string, Credential>) : {};
    } catch {
      return {};
    }
  }

  private async writeAll(all: Record<string, Credential>): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    await chmod(this.file, 0o600);
  }

  private enqueue<T>(providerId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(providerId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.chains.set(
      providerId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  async read(providerId: string): Promise<Credential | undefined> {
    return (await this.readAll())[providerId];
  }

  async list(): Promise<readonly { providerId: string; type: Credential["type"] }[]> {
    const all = await this.readAll();
    return Object.entries(all).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    return this.enqueue(providerId, async () => {
      const all = await this.readAll();
      const next = await fn(all[providerId]);
      if (next === undefined) return all[providerId];
      all[providerId] = next;
      await this.writeAll(all);
      return next;
    });
  }

  async delete(providerId: string): Promise<void> {
    await this.enqueue(providerId, async () => {
      const all = await this.readAll();
      if (!(providerId in all)) return;
      delete all[providerId];
      await this.writeAll(all);
    });
  }
}

export interface ModelRegistryOptions {
  keysFile?: string;
  identity?: ClientIdentity;
}

export const createModelRegistry = (options: ModelRegistryOptions = {}): MutableModels => {
  const models = createModels({
    credentials: new FileCredentialStore(options.keysFile ?? defaultKeysFile()),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
  });
  models.setProvider(anthropicProvider());
  models.setProvider(openaiProvider());
  return models;
};

export interface CustomEndpointConfig {
  id: string;
  name?: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  modelName?: string;
  contextWindow: number;
  maxTokens: number;
  reasoning?: boolean;
}

/** 用户在设置页填的 baseURL + 模型名：OpenAI 兼容端点。 */
export const registerCustomEndpoint = (models: MutableModels, config: CustomEndpointConfig): void => {
  models.setProvider(
    createProvider({
      id: config.id,
      ...(config.name === undefined ? {} : { name: config.name }),
      baseUrl: config.baseUrl,
      auth: {
        apiKey: {
          name: "API Key",
          resolve: async () => ({ auth: { apiKey: config.apiKey }, source: "flying-free 设置页" }),
        },
      },
      models: [
        {
          id: config.modelId,
          name: config.modelName ?? config.modelId,
          api: "openai-completions",
          provider: config.id,
          baseUrl: config.baseUrl,
          reasoning: config.reasoning ?? false,
          input: ["text", "image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: config.contextWindow,
          maxTokens: config.maxTokens,
        },
      ],
      api: { "openai-completions": openaiCompletions },
    }),
  );
};
