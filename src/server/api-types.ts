/**
 * REST 响应的服务端权威类型。
 *
 * `app.ts` 里那些直接 `json({...})` 的响应没有具名类型：前端 `web/src/store/protocol.ts`
 * 只能照着实现手抄一份，两边走样时没有任何东西会报。这里把这些形状写出来，
 * 路由里用 `satisfies` 钉住，`src/protocol-parity.ts` 再拿它和前端镜像逐个核对。
 *
 * 只描述线上 JSON 的形状（前端拿到的就是这个），不描述服务端内部结构。
 */
import type { LlmEndpointConfig, ModelInfo } from "../agent/models.ts";
import type { TemplateInfo } from "../agent/skills/index.ts";
import type { AgentMessage } from "../agent/types.ts";
import type { MissingDep } from "../render/deps.ts";
import type { ProjectSnapshot, ProjectSummary } from "./project.ts";
import type { AppSettings, MaskedAppKeys, MaskedSecret } from "./settings.ts";

/** 端点 + 密钥状态（只回 `set` + 末四位）。 */
export interface EndpointInfo extends LlmEndpointConfig {
  key: MaskedSecret;
}

/**
 * 探测接口返回的一个候选模型（`POST /api/endpoints/probe`）。
 * `name` / 上下文 / 推理 / 协议路径是网关额外给的提示信息；标准 OpenAI `/models` 只有 `id`。
 */
export interface ProbeModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  /** 网关声明的原生协议路径（如 `/v1/chat/completions`） */
  endpoints?: string[];
}

/** 导出依赖自检（启动时探测一次）：缺什么、怎么装。 */
export interface RenderDepsInfo {
  ok: boolean;
  missing: MissingDep[];
}

/** 内置工具目录（设置 › 常规 › 内置工具）。 */
export interface ToolInfo {
  name: string;
  label: string;
  description: string;
}

/** 首屏模板库的一张卡片：与 `src/agent/skills/index.ts` 的 `TemplateInfo` 同源（不另抄一份，免得两边走样）。 */
export type { TemplateInfo };

/** `GET /api/sessions/:id`：transcript 快照（重连对账用）。 */
export interface SessionSnapshot {
  id: string;
  projectId: string;
  projectDir: string;
  revision: number;
  running: boolean;
  messages: AgentMessage[];
  pendingChoices: string[];
}

/** `POST /api/sessions`：新建或接回会话。 */
export interface CreatedSession {
  id: string;
  projectId: string;
  projectDir: string;
  workCwd: string | null;
  model: string;
  provider: string;
  revision: number;
  /** 这次是接回了磁盘上已有的会话（而不是新建的空会话） */
  resumed: boolean;
}

/** `POST /api/studio/assets` 返回的一项：附件落在项目 `assets/` 下。 */
export interface UploadedAsset {
  /** 项目内相对路径，如 `assets/logo.png` */
  path: string;
  name: string;
  bytes: number;
  mime: string;
  /** 可直接预览 / 下载的同源 URL（走 `/api/projects/:id/raw/*`） */
  url: string;
}

/** `GET /api/bootstrap`：首屏一次性给全量。 */
export interface Bootstrap {
  settings: AppSettings;
  projects: ProjectSummary[];
  project: ProjectSnapshot | null;
  models: ModelInfo[];
  /** 用户自己配的 LLM 端点 + 密钥掩码 */
  endpoints: EndpointInfo[];
  appKeys: MaskedAppKeys;
  tools: ToolInfo[];
  /** 首屏模板库（由随包技能派生；没有模板就是空数组） */
  templates: TemplateInfo[];
  render: RenderDepsInfo;
  sessionId: string | null;
}
