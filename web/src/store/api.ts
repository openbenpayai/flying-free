/**
 * REST 客户端。所有请求都走同源 `/api`（dev 由 Vite 代理，生产由 Hono 自己托管）。
 *
 * 访问令牌（`token.ts`）：fetch 带请求头；不能设请求头的 URL（iframe / `<video>` / 下载）走 `withToken`。
 * 401 统一拦截（`setUnauthorizedHandler`）：本机服务要求令牌时由 `TokenGate` 提示用户粘贴。
 */
import type {
  AppSettings,
  Bootstrap,
  CreatedSession,
  DirListing,
  Drafts,
  EndpointInfo,
  LlmEndpointModel,
  LlmProtocol,
  MaskedAppKeys,
  ModelInfo,
  ProbeModelInfo,
  ProjectSnapshot,
  ProjectSummary,
  SessionSnapshot,
  UploadedAsset,
  WorkflowActionBody,
} from "./protocol.ts";
import { authHeaders, withToken } from "./token.ts";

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

const request = async <T>(path: string, init?: RequestInit): Promise<T> =>
  run<T>(path, {
    ...init,
    headers: { "content-type": "application/json", ...authHeaders(), ...(init?.headers ?? {}) },
  });

/** multipart 上传：content-type 交给浏览器（它要自己带 boundary）。 */
const requestForm = async <T>(path: string, body: FormData): Promise<T> =>
  run<T>(path, { method: "POST", body, headers: authHeaders() });

const run = async <T>(path: string, init?: RequestInit): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, init);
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
  /** 接回指定的会话（服务端从内存 / 磁盘 JSONL 打开；不属于这个项目或不存在 → 404） */
  sessionId?: string;
  /** 接回这个项目最近一次有对话的会话；一个都没有就新建 */
  resume?: boolean;
}

/** 端点表单：`apiKey` 省略 = 保留原密钥；`id` 只在新增时给（省略由服务端生成）。 */
export interface EndpointInput {
  id?: string;
  name?: string;
  protocol?: LlmProtocol;
  baseUrl: string;
  models: LlmEndpointModel[];
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  apiKey?: string;
}

/** 探测模型列表的请求体：`apiKey` 省略时用 `endpointId` 已保存的密钥。 */
export interface ProbeEndpointInput {
  baseUrl: string;
  protocol?: LlmProtocol;
  apiKey?: string;
  endpointId?: string;
}

/**
 * 项目内文件的 URL（iframe 预览 / 播放器 / 下载）。这些标签不能设请求头，令牌走查询参数。
 *
 * `version` 给预览用：同一个 `page.html` 改完之后路径不变，浏览器不会自己重新加载，
 * 所以把文件版本戳带进查询串——URL 变了，iframe / `<video>` 才会真的换内容。
 */
export const projectFileUrl = (projectId: string, path: string, download = false, version?: string | null): string => {
  const query: string[] = [];
  if (download) query.push("download=1");
  if (version) query.push(`v=${encodeURIComponent(version)}`);
  return withToken(
    `/api/projects/${encodeURIComponent(projectId)}/raw/${path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}${query.length > 0 ? `?${query.join("&")}` : ""}`,
  );
};

/**
 * 预览地址：`<previewBase>/<path>?v=<版本>`（见服务端 `preview.ts`）。
 * 页面里的相对路径会继承 `previewBase`，所以 CSS / 图片 / 音频都能带着凭据加载。
 */
export const previewFileUrl = (base: string, path: string, version?: string | null): string => {
  const url = `${base}/${path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
  return version ? `${url}?v=${encodeURIComponent(version)}` : url;
};

/**
 * 快照里某个文件的版本戳（mtime + 字节数）。草稿页没有单独的版本字段，
 * 用它来判断"这个 drafts/a.html 换过没有"，换过才重新加载缩略图。
 */
export const fileStampOf = (files: readonly { path: string; mtime: number; bytes?: number }[], path: string): string | null => {
  const hit = files.find((file) => file.path === path);
  return hit ? `${Math.round(hit.mtime)}-${hit.bytes ?? 0}` : null;
};

export const api = {
  /* ───────── 会话 ───────── */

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

  /** 导出成片（headless Chrome + ffmpeg）。阶段不对 409、正在导出 409、没有 page.html 404；进度走 SSE。 */
  startExport: (id: string, canvas?: string): Promise<{ ok: boolean; jobId: string; stage: string }> =>
    request(`/api/sessions/${id}/actions`, { method: "POST", body: JSON.stringify({ type: "start_export", ...(canvas ? { canvas } : {}) }) }),

  cancelExport: (id: string): Promise<{ ok: boolean }> =>
    request(`/api/sessions/${id}/actions`, { method: "POST", body: JSON.stringify({ type: "cancel_export" }) }),

  /** 阶段动作：确认需求 / 选定方向 / 再来一批。阶段不对返回 409（`request` 会抛带服务端文案的错）。 */
  workflowAction: (id: string, action: WorkflowActionBody): Promise<{ ok: boolean; stage: string }> =>
    request(`/api/sessions/${id}/actions`, { method: "POST", body: JSON.stringify(action) }),

  setSessionModel: (id: string, provider: string, model: string): Promise<{ ok: boolean; provider: string; model: string }> =>
    request(`/api/sessions/${id}/actions`, {
      method: "POST",
      body: JSON.stringify({ type: "set_model", provider, model }),
    }),

  deleteSession: (id: string): Promise<{ ok: boolean }> => request(`/api/sessions/${id}`, { method: "DELETE" }),

  /* ───────── 首屏与设置 ───────── */

  bootstrap: (): Promise<Bootstrap> => request<Bootstrap>("/api/bootstrap"),

  getSettings: (): Promise<AppSettings> => request<AppSettings>("/api/settings"),

  patchSettings: (patch: Record<string, unknown>): Promise<AppSettings> =>
    request<AppSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),

  listDirs: (path?: string): Promise<DirListing> =>
    request<DirListing>(`/api/fs/dirs${path === undefined || path === "" ? "" : `?path=${encodeURIComponent(path)}`}`),

  createDir: (path: string, name: string): Promise<{ path: string }> =>
    request<{ path: string }>("/api/fs/dirs", { method: "POST", body: JSON.stringify({ path, name }) }),

  /* ───────── 模型与密钥 ───────── */

  listModels: (): Promise<{ models: ModelInfo[] }> => request<{ models: ModelInfo[] }>("/api/models"),

  listEndpoints: (): Promise<{ endpoints: EndpointInfo[] }> => request<{ endpoints: EndpointInfo[] }>("/api/endpoints"),

  /** 新增端点；`id` 由服务端按名字生成。密钥只发不收。 */
  createEndpoint: (input: EndpointInput): Promise<{ endpoint: EndpointInfo }> =>
    request("/api/endpoints", { method: "POST", body: JSON.stringify(input) }),

  /** 探测上游 `/models` 列表（服务端发请求，密钥不回传）；只读不写。 */
  probeEndpoint: (input: ProbeEndpointInput): Promise<{ models: ProbeModelInfo[] }> =>
    request("/api/endpoints/probe", { method: "POST", body: JSON.stringify(input) }),

  /** 改端点；`apiKey` 省略 = 保留原密钥，给空串 = 清除密钥。 */
  updateEndpoint: (id: string, input: EndpointInput): Promise<{ endpoint: EndpointInfo }> =>
    request(`/api/endpoints/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) }),

  /** 删端点（连 keys.json 里的密钥一起清）；返回更新后的设置。 */
  deleteEndpoint: (id: string): Promise<AppSettings> =>
    request(`/api/endpoints/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getAppKeys: (): Promise<MaskedAppKeys> => request<MaskedAppKeys>("/api/settings/keys"),

  updateAppKeys: (patch: Record<string, unknown>): Promise<MaskedAppKeys> =>
    request<MaskedAppKeys>("/api/settings/keys", { method: "PUT", body: JSON.stringify(patch) }),

  /* ───────── 项目 ───────── */

  listProjects: (includeArchived = false): Promise<{ projects: ProjectSummary[] }> =>
    request<{ projects: ProjectSummary[] }>(`/api/projects${includeArchived ? "?archived=1" : ""}`),

  /**
   * 新建项目。`template` / `canvas` 只在用户从首屏模板库选了模板时带：
   * 服务端把它们写进 `.project.json`，模型每轮从 `<project_state>` 读到就会先读模板、按画幅出页。
   */
  createProject: (input: { title?: string; template?: string; canvas?: string } = {}): Promise<{ id: string; dir: string; createdAt: number }> =>
    request("/api/projects", { method: "POST", body: JSON.stringify(input) }),

  getProject: (id: string): Promise<ProjectSnapshot> => request<ProjectSnapshot>(`/api/projects/${encodeURIComponent(id)}`),

  patchProject: (id: string, patch: { title?: string; archived?: boolean }): Promise<{ id: string; title: string | null; archived: boolean }> =>
    request(`/api/projects/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),

  selectDraft: (id: string, selected: string): Promise<{ drafts: Drafts }> =>
    request(`/api/projects/${encodeURIComponent(id)}/drafts/select`, {
      method: "POST",
      body: JSON.stringify({ selected }),
    }),

  readProjectFile: (id: string, path: string): Promise<{ path: string; content: string; truncated: boolean; bytes: number }> =>
    request(`/api/projects/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(path)}`),

  /* ───────── 附件 ───────── */

  /** 上传附件到项目 `assets/`；`projectId` 省略时服务端用设置里的当前项目。 */
  uploadAssets: (files: File[], projectId?: string): Promise<{ assets: UploadedAsset[] }> => {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    if (projectId !== undefined) form.append("projectId", projectId);
    return requestForm<{ assets: UploadedAsset[] }>("/api/studio/assets", form);
  },
};
