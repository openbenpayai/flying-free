/**
 * 探测上游端点的模型列表（设置 › 模型 › 添加端点 →「探测模型」）。
 *
 * 放服务端的原因：密钥不能发回浏览器 / 塞进 query，且要复用 keys.json 里已存的密钥；
 * 由服务端起请求不受浏览器 CORS 限制。这里不发 chat 请求，只读 `GET /models`，
 * 所以探测只能证明「这个密钥能列出这些模型」，不代表模型可用——最终由用户勾选。
 */
import type { LlmProtocol } from "../agent/models.ts";
import type { ProbeModelInfo } from "./api-types.ts";
import { HttpError } from "./registry.ts";

export const PROBE_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** 各协议对应的原生路径后缀：网关返回 `native_endpoints` 时用它按所选协议过滤。 */
const PROTOCOL_PATH_SUFFIX: Record<LlmProtocol, string> = {
  "openai-completions": "/chat/completions",
  "openai-responses": "/responses",
  "anthropic-messages": "/messages",
};

/**
 * 探测地址：OpenAI 系端点的 `baseUrl` 带 `/v1`（`.../v1/models`）；
 * Anthropic SDK 自己拼 `/v1/messages`，`baseUrl` 是根，所以这里补 `/v1/models`
 * （误填了尾部 `/v1` 也能兼容，不会拼出 `/v1/v1/models`）。
 */
export const modelsUrlOf = (baseUrl: string, protocol: LlmProtocol): string => {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "anthropic-messages") return /\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`;
  return `${base}/models`;
};

/** 探测请求头：OpenAI 系走 Bearer，Anthropic 走 `x-api-key` + `anthropic-version`。 */
export const probeHeaders = (protocol: LlmProtocol, apiKey: string): Record<string, string> => {
  const headers: Record<string, string> = { accept: "application/json" };
  if (protocol === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
};

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

const stringList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
  return list.length > 0 ? list : undefined;
};

/** 从 `/models` 响应体里取出候选数组：支持 `{ data: [...] }`、`{ models: [...] }` 与裸数组。 */
const modelArrayOf = (parsed: unknown): unknown[] => {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.data)) return record.data;
    if (Array.isArray(record.models)) return record.models;
  }
  return [];
};

const displayNameOf = (record: Record<string, unknown>, id: string): string => {
  for (const key of ["display_name", "name"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim() && value.trim() !== id) return value.trim();
  }
  return "";
};

/**
 * 解析并归一模型列表：
 * - id 去重、按 id 排序；
 * - 网关给了 `native_endpoints` / `supported_endpoints` 时，按所选协议过滤掉不支持的模型
 *   （聚合网关里常见只支持 `/v1/responses` 或只支持 `/v1/messages` 的模型）。
 */
export const parseModelList = (parsed: unknown, protocol: LlmProtocol): ProbeModelInfo[] => {
  const models: ProbeModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of modelArrayOf(parsed)) {
    let id = "";
    let name = "";
    let contextWindow: number | undefined;
    let maxTokens: number | undefined;
    let reasoning: boolean | undefined;
    let endpoints: string[] | undefined;
    if (typeof item === "string") {
      id = item.trim();
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const rawId = record.id ?? record.model ?? record.name;
      if (typeof rawId === "string") id = rawId.trim();
      name = displayNameOf(record, id);
      contextWindow =
        positiveNumber(record.context_window) ?? positiveNumber(record.context_length) ?? positiveNumber(record.max_input_tokens);
      maxTokens = positiveNumber(record.max_output_tokens);
      if (typeof record.reasoning === "boolean") reasoning = record.reasoning;
      endpoints = stringList(record.native_endpoints) ?? stringList(record.supported_endpoints);
    }
    if (!id || seen.has(id)) continue;
    if (endpoints) {
      const suffix = PROTOCOL_PATH_SUFFIX[protocol];
      if (!endpoints.some((path) => path.endsWith(suffix))) continue;
    }
    seen.add(id);
    models.push({
      id,
      ...(name ? { name } : {}),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(endpoints === undefined ? {} : { endpoints }),
    });
  }
  models.sort((left, right) => left.id.localeCompare(right.id));
  return models;
};

const messageOf = (parsed: unknown): string | undefined => {
  if (typeof parsed === "string") return parsed;
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  const error = record.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return typeof record.message === "string" ? record.message : undefined;
};

/** 上游错误摘要：截断、去掉可能被回显的密钥。 */
const upstreamDetail = (response: Response, body: string, apiKey: string): string => {
  let detail = "";
  try {
    detail = messageOf(JSON.parse(body) as unknown) ?? body;
  } catch {
    detail = body;
  }
  detail = detail.trim().slice(0, 300);
  if (apiKey) detail = detail.split(apiKey).join("***");
  return detail;
};

export interface ProbeEndpointRequest {
  baseUrl: string;
  protocol: LlmProtocol;
  apiKey: string;
  timeoutMs?: number;
}

/** 向上游端点发 `GET /models`，返回归一后的候选模型。失败一律 502（带可读原因，不含密钥）。 */
export const probeModels = async (request: ProbeEndpointRequest): Promise<ProbeModelInfo[]> => {
  const url = modelsUrlOf(request.baseUrl, request.protocol);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: probeHeaders(request.protocol, request.apiKey),
      signal: AbortSignal.timeout(request.timeoutMs ?? PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const reason = timedOut ? "请求超时" : error instanceof Error ? error.message : String(error);
    throw new HttpError(502, `探测模型列表失败：${reason}`);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const detail = upstreamDetail(response, body, request.apiKey);
    throw new HttpError(502, `探测模型列表失败：HTTP ${response.status}${detail ? `（${detail}）` : ""}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(502, "探测模型列表失败：返回内容过大");
  }
  const body = await response.text().catch(() => "");
  if (body.length > MAX_BODY_BYTES) throw new HttpError(502, "探测模型列表失败：返回内容过大");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    throw new HttpError(502, "探测模型列表失败：返回的不是合法 JSON");
  }
  return parseModelList(parsed, request.protocol);
};
