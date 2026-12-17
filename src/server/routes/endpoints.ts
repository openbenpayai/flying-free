/**
 * LLM 端点（设置 › 模型）。模型只来自用户自己配的端点；密钥只进 keys.json，接口只回掩码。
 *
 * 一个端点 = 一个 provider（协议 + 地址 + 密钥），下面挂多个模型；
 * `POST /api/endpoints/probe` 用当前表单（或已存密钥）探测上游 `/models` 供勾选。
 */
import type { Hono } from "hono";
import { isLlmProtocol, type LlmEndpointConfig, type LlmEndpointModel, type LlmProtocol } from "../../agent/models.ts";
import type { EndpointInfo } from "../api-types.ts";
import type { RouteContext } from "../context.ts";
import { errorResponse, json } from "../http.ts";
import { probeModels } from "../probe.ts";
import { HttpError } from "../registry.ts";
import { isEndpointId, maskSecret, nextEndpointId } from "../settings.ts";

const parseHttpUrl = (value: unknown): string => {
  const baseUrl = typeof value === "string" ? value.trim() : "";
  if (!baseUrl) throw new HttpError(400, "接口地址不能为空");
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new HttpError(400, "接口地址不是合法 URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "接口地址只支持 http / https");
  }
  return baseUrl;
};

const parseProtocol = (value: unknown): LlmProtocol => {
  if (value === undefined || value === null || value === "") return "openai-completions";
  if (!isLlmProtocol(value)) throw new HttpError(400, `不支持的协议：${String(value)}`);
  return value;
};

/**
 * 归一接口地址：去掉尾部斜杠；Anthropic 的 `baseUrl` 是根（SDK 自己拼 `/v1/messages`），
 * 误填的尾部 `/v1` 去掉，免得请求拼成 `/v1/v1/messages`。
 */
export const normalizeBaseUrl = (baseUrl: string, protocol: LlmProtocol): string => {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return protocol === "anthropic-messages" ? trimmed.replace(/\/v1$/, "") : trimmed;
};

const hostnameOf = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).hostname || "llm";
  } catch {
    return "llm";
  }
};

/** 端点模型列表：新结构 `models: [{ id, name? }]`；兼容旧版单模型请求体 `{ modelId, modelName? }`。 */
const parseModels = (body: Record<string, unknown>): LlmEndpointModel[] => {
  let entries: unknown = body.models;
  if (entries === undefined && typeof body.modelId === "string") {
    entries = [{ id: body.modelId, name: body.modelName }];
  }
  if (!Array.isArray(entries)) throw new HttpError(400, "至少选择一个模型");
  const models: LlmEndpointModel[] = [];
  const seen = new Set<string>();
  for (const item of entries) {
    let id = "";
    let name = "";
    if (typeof item === "string") id = item.trim();
    else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      id = typeof record.id === "string" ? record.id.trim() : "";
      name = typeof record.name === "string" ? record.name.trim() : "";
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, ...(name ? { name } : {}) });
  }
  if (models.length === 0) throw new HttpError(400, "至少选择一个模型");
  return models;
};

/** 端点请求体 → 配置（不含 id 与密钥）。字段不合法一律 400，绝不静默丢字段。 */
const parseEndpointBody = (body: Record<string, unknown>): Omit<LlmEndpointConfig, "id"> => {
  const protocol = parseProtocol(body.protocol);
  const baseUrl = normalizeBaseUrl(parseHttpUrl(body.baseUrl), protocol);
  const models = parseModels(body);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  return {
    baseUrl,
    protocol,
    models,
    ...(name ? { name } : {}),
    contextWindow: Number(body.contextWindow) > 0 ? Number(body.contextWindow) : 128_000,
    maxTokens: Number(body.maxTokens) > 0 ? Number(body.maxTokens) : 8192,
    reasoning: body.reasoning === true,
  };
};

export const registerEndpoints = (app: Hono, ctx: RouteContext): void => {
  const { settingsStore, credentials, syncEndpoints, endpointSummaries } = ctx;

  /** 端点列表 + 密钥状态（只回 `set` + 末四位）。 */
  app.get("/api/endpoints", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      return json({ endpoints: await endpointSummaries(settings) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 新增端点；`id` 省略时由名字生成（没名字用地址主机名），冲突自动加后缀。密钥只进 keys.json。 */
  app.post("/api/endpoints", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = parseEndpointBody(body);
      const settings = await settingsStore.read();
      const wanted =
        typeof body.id === "string" && body.id.trim()
          ? body.id.trim()
          : (endpoint.name ?? hostnameOf(endpoint.baseUrl));
      const id = nextEndpointId(wanted, settings.endpoints.map((item) => item.id));
      const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      if (apiKey) await credentials.setApiKey(id, apiKey);
      const next = await settingsStore.update({ endpoints: [...settings.endpoints, { ...endpoint, id }] });
      syncEndpoints(next);
      return json({ endpoint: { ...endpoint, id, key: maskSecret(apiKey || undefined) } satisfies EndpointInfo }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /**
   * 探测上游 `/models`（表单里点「探测模型」）。只读不写：
   * `apiKey` 给了字符串就用它（空串 = 不带鉴权）；省略时用 `endpointId` 在 keys.json 里已存的密钥。
   * 密钥不回传，错误信息里也不会带出密钥。
   */
  app.post("/api/endpoints/probe", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const protocol = parseProtocol(body.protocol);
      const baseUrl = normalizeBaseUrl(parseHttpUrl(body.baseUrl), protocol);
      let apiKey = "";
      if (typeof body.apiKey === "string") {
        apiKey = body.apiKey.trim();
      } else if (typeof body.endpointId === "string" && isEndpointId(body.endpointId)) {
        const credential = await credentials.read(body.endpointId);
        if (credential?.type === "api_key") apiKey = credential.key ?? "";
      }
      return json({ models: await probeModels({ baseUrl, protocol, apiKey }) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 改端点。`apiKey` 省略 = 保留原密钥；给空串 = 清除密钥（本地 keyless 端点）。 */
  app.put("/api/endpoints/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const settings = await settingsStore.read();
      if (!settings.endpoints.some((item) => item.id === id)) throw new HttpError(404, `没有这个端点：${id}`);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = parseEndpointBody(body);
      if (typeof body.apiKey === "string") await credentials.setApiKey(id, body.apiKey);
      const credential = await credentials.read(id);
      const next = await settingsStore.update({
        endpoints: settings.endpoints.map((item) => (item.id === id ? { ...endpoint, id } : item)),
      });
      syncEndpoints(next);
      return json({
        endpoint: {
          ...endpoint,
          id,
          key: maskSecret(credential?.type === "api_key" ? credential.key : undefined),
        } satisfies EndpointInfo,
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 删端点：设置里摘掉，keys.json 里的密钥一起清。默认模型指向它就一并清空。 */
  app.delete("/api/endpoints/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const settings = await settingsStore.read();
      if (!settings.endpoints.some((item) => item.id === id)) throw new HttpError(404, `没有这个端点：${id}`);
      await credentials.delete(id);
      const next = await settingsStore.update({
        endpoints: settings.endpoints.filter((item) => item.id !== id),
        ...(settings.defaultModel?.provider === id ? { defaultModel: null } : {}),
      });
      syncEndpoints(next);
      return json(next);
    } catch (error) {
      return errorResponse(error);
    }
  });
};
