/**
 * 模型目录与鉴权：整体交给 pi-ai。我们只提供凭据存储（keys.json）和用户端点的装配。
 *
 * **不注册任何内置厂商**：模型从哪来完全由用户在「设置 › 模型」里自己配（地址 + 模型 id + 密钥），
 * 这里只负责把这些端点装进 registry。`registerBuiltinProviders` 只给 CLI（`--provider anthropic`）用。
 *
 * 只走子路径 import，避免把全部 provider 目录拉进 bundle（agent-design-v1 §3.3）。
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createModels, createProvider, type ProviderAuth } from "@earendil-works/pi-ai";
import * as anthropicMessages from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletions from "@earendil-works/pi-ai/api/openai-completions";
import * as openaiResponses from "@earendil-works/pi-ai/api/openai-responses";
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

export const createModelRegistry = (options: ModelRegistryOptions = {}): MutableModels =>
  createModels({
    credentials: new FileCredentialStore(options.keysFile ?? defaultKeysFile()),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
  });

let builtinProvidersPromise: Promise<Provider[]> | undefined;

/** pi-ai 自带的全部 provider（43 个）。懒加载：只有 CLI 显式 `--provider` 时才 import。 */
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
 * 把 pi-ai 的全部内置 provider 注册进 registry。**只给 CLI 用**（`--provider anthropic`）；
 * 服务端不调用——创作台的模型完全来自「设置 › 模型」里用户自己配的端点。
 */
export const registerBuiltinProviders = async (models: MutableModels): Promise<Provider[]> => {
  const providers = await loadBuiltinProviders();
  for (const provider of providers) models.setProvider(provider);
  return providers;
};

/** 用户端点支持的协议（对应 pi-ai 的三套 API 适配器）。 */
export const LLM_PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
export type LlmProtocol = (typeof LLM_PROTOCOLS)[number];
export const isLlmProtocol = (value: unknown): value is LlmProtocol =>
  typeof value === "string" && (LLM_PROTOCOLS as readonly string[]).includes(value);

/** 端点下的一个模型：`id` 发给上游，`name` 只用于界面展示（省略就用 id）。 */
export interface LlmEndpointModel {
  id: string;
  name?: string;
}

/** 一个用户自己配的 LLM 端点（设置 › 模型）。密钥不在这里，在 keys.json。 */
export interface LlmEndpointConfig {
  id: string;
  name?: string;
  protocol: LlmProtocol;
  baseUrl: string;
  /** 一个端点（地址 + 协议 + 密钥）对应多个模型。 */
  models: LlmEndpointModel[];
  contextWindow: number;
  maxTokens: number;
  /** 必填：读设置与解析请求体时都会落成布尔值（`src/protocol-parity.ts` 核对前端镜像）。 */
  reasoning: boolean;
}

export interface CustomEndpointConfig extends LlmEndpointConfig {
  apiKey: string;
}

const endpointModel = <TApi extends LlmProtocol>(config: LlmEndpointConfig, entry: LlmEndpointModel, api: TApi) => ({
  id: entry.id,
  name: entry.name ?? entry.id,
  api,
  provider: config.id,
  baseUrl: config.baseUrl,
  reasoning: config.reasoning,
  input: ["text", "image"] as ("text" | "image")[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: config.contextWindow,
  maxTokens: config.maxTokens,
});

/** 把端点按协议挂到对应的 pi-ai 适配器；同一端点下的多个模型共享地址与鉴权。 */
const createEndpointProvider = (config: LlmEndpointConfig, auth: ProviderAuth): Provider => {
  const base = {
    id: config.id,
    ...(config.name === undefined ? {} : { name: config.name }),
    baseUrl: config.baseUrl,
    auth,
  };
  switch (config.protocol) {
    case "openai-responses":
      return createProvider({
        ...base,
        models: config.models.map((entry) => endpointModel(config, entry, "openai-responses")),
        api: { "openai-responses": openaiResponses },
      });
    case "anthropic-messages":
      return createProvider({
        ...base,
        models: config.models.map((entry) => endpointModel(config, entry, "anthropic-messages")),
        api: { "anthropic-messages": anthropicMessages },
      });
    case "openai-completions":
      return createProvider({
        ...base,
        models: config.models.map((entry) => endpointModel(config, entry, "openai-completions")),
        api: { "openai-completions": openaiCompletions },
      });
  }
};

/**
 * 端点 provider：密钥在**请求时**从凭据存储读，改密钥不用重新注册。
 * 没存密钥也算"已配置"（本地 keyless 端点），只是请求不带鉴权头。
 */
export const registerEndpointProvider = (models: MutableModels, config: LlmEndpointConfig): void => {
  models.setProvider(
    createEndpointProvider(config, {
      apiKey: {
        name: "API Key",
        resolve: async ({ credential }) => ({
          auth: { apiKey: credential?.type === "api_key" ? (credential.key ?? "") : "" },
          source: "设置 › 模型",
        }),
      },
    }),
  );
};

/** 密钥直接给定的端点（CLI 的 `--base-url`、服务端的环境变量端点）。 */
export const registerCustomEndpoint = (models: MutableModels, config: CustomEndpointConfig): void => {
  models.setProvider(
    createEndpointProvider(config, {
      apiKey: {
        name: "API Key",
        resolve: async () => ({ auth: { apiKey: config.apiKey }, source: "flying-free 设置页" }),
      },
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
