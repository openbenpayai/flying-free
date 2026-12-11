/**
 * LLM 端点（设置 › 模型）。模型只来自用户自己配的端点；密钥只进 keys.json，接口只回掩码。
 */
import type { Hono } from "hono";
import type { LlmEndpointConfig } from "../../agent/models.ts";
import type { EndpointInfo } from "../api-types.ts";
import type { RouteContext } from "../context.ts";
import { errorResponse, json } from "../http.ts";
import { HttpError } from "../registry.ts";
import { maskSecret, nextEndpointId } from "../settings.ts";

/** 端点请求体 → 配置（不含 id 与密钥）。字段不合法一律 400，绝不静默丢字段。 */
const parseEndpointBody = (body: Record<string, unknown>): Omit<LlmEndpointConfig, "id"> => {
  const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
  if (!baseUrl || !modelId) throw new HttpError(400, "接口地址与模型 id 不能为空");
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new HttpError(400, "接口地址不是合法 URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "接口地址只支持 http / https");
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const modelName = typeof body.modelName === "string" ? body.modelName.trim() : "";
  return {
    baseUrl,
    modelId,
    ...(name ? { name } : {}),
    ...(modelName ? { modelName } : {}),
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

  /** 新增端点；`id` 省略时由名字生成，冲突自动加后缀。密钥只进 keys.json。 */
  app.post("/api/endpoints", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = parseEndpointBody(body);
      const settings = await settingsStore.read();
      const wanted = typeof body.id === "string" && body.id.trim() ? body.id.trim() : (endpoint.name ?? endpoint.modelId);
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
      return json({ endpoint: { ...endpoint, id, key: maskSecret(credential?.type === "api_key" ? credential.key : undefined) } satisfies EndpointInfo });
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
