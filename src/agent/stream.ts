/**
 * 我们唯一的 provider 侧代码：包一层 `streamFn`，补 pi 的 `Agent` 没有入口的那几项。
 *
 * 契约（升级 pi 时先看这里）：**不得抛错、不得 reject**；失败必须编码进返回的流
 * （最终 AssistantMessage 的 stopReason 为 "error" / "aborted" 且带 errorMessage）。
 *
 * 不在这一层做重试：流一旦开始往外推增量，失败那次尝试的增量就收不回来了。
 * 重试在回合级（session.ts）。
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  CacheRetention,
  FetchFunction,
  Model,
  Models,
  ProviderHeaders,
  SimpleStreamOptions,
  StreamFn,
  Usage,
} from "./types.ts";

export interface StreamDefaults {
  temperature?: number;
  maxTokens?: number;
  cacheRetention?: CacheRetention;
  timeoutMs?: number;
  /** SDK 自带重试（Anthropic / OpenAI 默认 2），与回合级重试分层，不要两层都设很大 */
  providerRetries?: number;
  maxRetryDelayMs?: number;
  headers?: ProviderHeaders;
  metadata?: Record<string, unknown>;
  /** 换掉 provider 的 fetch 实现：抓请求头、走代理、跑本地假端点 */
  fetch?: FetchFunction;
}

export const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const errorStream = (model: Model<any>, error: unknown) => {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage(),
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "error", reason: "error", error: message });
  stream.end(message);
  return stream;
};

export const createStreamFn = (models: Models, defaults: StreamDefaults = {}): StreamFn =>
  async (model, context, options) => {
    try {
      const streamOptions: SimpleStreamOptions = {
        ...(options as SimpleStreamOptions | undefined),
        ...(defaults.temperature === undefined ? {} : { temperature: defaults.temperature }),
        maxTokens: defaults.maxTokens ?? options?.maxTokens ?? model.maxTokens,
        cacheRetention: defaults.cacheRetention ?? options?.cacheRetention ?? "short",
        ...(defaults.timeoutMs === undefined ? {} : { timeoutMs: defaults.timeoutMs }),
        ...(defaults.providerRetries === undefined ? {} : { maxRetries: defaults.providerRetries }),
        maxRetryDelayMs: options?.maxRetryDelayMs ?? defaults.maxRetryDelayMs ?? 60_000,
        ...(defaults.headers === undefined ? {} : { headers: defaults.headers }),
        ...(defaults.metadata === undefined ? {} : { metadata: defaults.metadata }),
        ...(defaults.fetch === undefined ? {} : { fetch: defaults.fetch }),
      };
      return await models.streamSimple(model, context, streamOptions);
    } catch (error) {
      return errorStream(model, error);
    }
  };
