/**
 * 模型目录与鉴权：整体交给 pi-ai。我们只提供凭据存储（keys.json）和自定义端点的装配。
 *
 * 只走子路径 import，避免把全部 provider 目录拉进 bundle（agent-design-v1 §3.3）。
 * 例外是 `registerBuiltinProviders`（设置 › 模型 要列出真实目录），它走 `providers/all`——
 * 实测全量 import + 构造 43 个 provider 约 110ms，且是懒加载（第一次列模型才付这个代价）。
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import * as openaiCompletions from "@earendil-works/pi-ai/api/openai-completions";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ClientIdentity, Credential, CredentialStore, Model, MutableModels, Provider } from "./types.ts";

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

  /** 存一份 API Key（设置页保存 / 自定义端点用）。空串 = 清除。 */
  async setApiKey(providerId: string, key: string): Promise<void> {
    const trimmed = key.trim();
    if (trimmed === "") {
      await this.delete(providerId);
      return;
    }
    await this.modify(providerId, async () => ({ type: "api_key", key: trimmed }));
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

let builtinProvidersPromise: Promise<Provider[]> | undefined;

/** pi-ai 自带的全部 provider（43 个）。懒加载：只有列模型 / 解析 provider 时才 import。 */
export const loadBuiltinProviders = async (): Promise<Provider[]> => {
  builtinProvidersPromise ??= import("@earendil-works/pi-ai/providers/all").then((module) => module.builtinProviders());
  try {
    return await builtinProvidersPromise;
  } catch (error) {
    builtinProvidersPromise = undefined;
    throw error;
  }
};

/**
 * 把 pi-ai 的全部内置 provider 注册进 registry（设置 › 模型 要按厂商列模型）。
 * 已注册的同 id provider 会被覆盖——内置定义与 CLI 保持一致，不留旧副本。
 */
export const registerBuiltinProviders = async (models: MutableModels): Promise<Provider[]> => {
  const providers = await loadBuiltinProviders();
  for (const provider of providers) models.setProvider(provider);
  return providers;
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

/** 目录下模型的展示信息（设置页与输入台模型选择用；不含费用与能力）。 */
export interface ModelInfo {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
}

export const toModelInfo = (model: Model<any>, providerName: string): ModelInfo => ({
  provider: model.provider,
  providerName,
  id: model.id,
  name: model.name,
  baseUrl: model.baseUrl,
  contextWindow: model.contextWindow,
  maxTokens: model.maxTokens,
});
