/**
 * 回合级重试与溢出恢复的**判定**（agent-design-v1 §11.4）。
 * 时序在 Session：标记在订阅者里做，真正的重试在 run 落定之后。
 */
import { isContextOverflow, isRetryableAssistantError, retryDelayMs } from "@earendil-works/pi-ai";
import type { AssistantMessage, RetryPolicy } from "./types.ts";

/** 回合级重试预算：3 次，指数退避 base 1s、上限 60s。SDK 层 maxRetries 另设，别两层都设很大。 */
export const DEFAULT_TURN_RETRY: RetryPolicy = {
  enabled: true,
  maxRetries: 3,
  baseDelayMs: 1000,
  maxAgentDelayMs: 60_000,
};

export type RecoveryPlan =
  | { kind: "overflow" }
  | { kind: "retry"; errorMessage: string }
  | { kind: "fatal"; errorMessage: string };

/** 只对 stopReason === "error" 的 assistant 消息做判定；其余返回 undefined。 */
export const planRecovery = (message: AssistantMessage, contextWindow?: number): RecoveryPlan | undefined => {
  if (message.stopReason !== "error") return undefined;
  const errorMessage = message.errorMessage ?? "未知错误";
  if (isContextOverflow(message, contextWindow)) return { kind: "overflow" };
  if (isRetryableAssistantError(message)) return { kind: "retry", errorMessage };
  return { kind: "fatal", errorMessage };
};

export { retryDelayMs };

/** 可被 abort 打断的等待：正常到点返回 true，被 abort 返回 false。 */
export const sleep = (ms: number, signal?: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
