/**
 * REST 客户端。所有请求都走同源 `/api`（dev 由 Vite 代理，生产由 Hono 自己托管）。
 *
 * 401 统一拦截跳登录（front-design-v0 §6）——当前后端没有鉴权，这里只是留好口子。
 */
import type { CreatedSession, SessionSnapshot } from "./protocol.ts";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

let onUnauthorized: (() => void) | undefined;

/** 注册 401 的统一处理（App 里跳登录）。 */
export const setUnauthorizedHandler = (handler: (() => void) | undefined): void => {
  onUnauthorized = handler;
};

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (error) {
    // 网络层失败：结果不明，不能当成功也不能自动重发
    throw new ApiError(0, error instanceof Error ? error.message : "网络请求失败");
  }
  if (response.status === 401) {
    onUnauthorized?.();
    throw new ApiError(401, "未登录");
  }
  const text = await response.text();
  const body: unknown = text ? safeParse(text) : undefined;
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error
        : `请求失败（${response.status}）`;
    throw new ApiError(response.status, message);
  }
  return body as T;
};

const safeParse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export interface CreateSessionInput {
  projectId?: string;
  projectDir?: string;
  provider?: string;
  model?: string;
}

export const api = {
  createSession: (input: CreateSessionInput = {}): Promise<CreatedSession> =>
    request<CreatedSession>("/api/sessions", { method: "POST", body: JSON.stringify(input) }),

  getSession: (id: string): Promise<SessionSnapshot> => request<SessionSnapshot>(`/api/sessions/${id}`),

  sendMessage: (id: string, text: string, policy: "steer" | "followUp" = "followUp"): Promise<{ ok: boolean; running: boolean }> =>
    request(`/api/sessions/${id}/messages`, { method: "POST", body: JSON.stringify({ text, policy }) }),

  abort: (id: string): Promise<{ ok: boolean }> => request(`/api/sessions/${id}/abort`, { method: "POST" }),

  answerChoice: (
    id: string,
    toolCallId: string,
    answer: { selectedIds?: string[]; cancel?: boolean },
  ): Promise<{ ok: boolean }> =>
    request(`/api/sessions/${id}/choices/${toolCallId}`, { method: "POST", body: JSON.stringify(answer) }),

  compact: (id: string): Promise<{ ok: boolean; compacted: boolean }> =>
    request(`/api/sessions/${id}/actions`, { method: "POST", body: JSON.stringify({ type: "compact" }) }),

  setStage: (id: string, stage: string, instruction: string): Promise<{ ok: boolean }> =>
    request(`/api/sessions/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ type: "set_stage", stage, instruction }),
    }),

  deleteSession: (id: string): Promise<{ ok: boolean }> => request(`/api/sessions/${id}`, { method: "DELETE" }),
};
