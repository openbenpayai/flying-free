/**
 * 前端侧的会话协议类型：与 `src/agent/events.ts`、`src/agent/types.ts`、`src/server/api-types.ts` 一一对应。
 *
 * 刻意不 import 服务端的类型——前端是独立 bundle，跨 tsconfig 引用会把 Node 类型带进来。
 * 代价是两边可能悄悄走样，所以 `src/protocol-parity.ts` 在类型层逐个核对这份镜像：
 * 事件 / 消息少认一种、前端要求一个服务端不发的字段、纯数据结构对不上，都会在
 * `npm run typecheck` 直接报出来。升级协议时两边一起改（服务端是权威）。
 */

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface TextContent {
  type: "text";
  text: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  redacted?: boolean;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type AssistantBlock = TextContent | ThinkingContent | ToolCall;

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantBlock[];
  model: string;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  details?: unknown;
  isError: boolean;
  timestamp: number;
}

export interface SystemMessage {
  role: "system";
  content: string | TextContent[];
  sections?: Record<string, string | null>;
  timestamp: number;
}

/** 只给 UI / 审计，不进模型。 */
export interface NoteMessage {
  role: "note";
  text: string;
  meta?: unknown;
  timestamp: number;
}

/** 压缩摘要，进模型（映射成 user 消息）。 */
export interface SummaryMessage {
  role: "summary";
  text: string;
  covers: { fromSeq: number; toSeq: number };
  keepTail: number;
  timestamp: number;
}

/** 每轮注入的易变状态，不落盘。 */
export interface ProjectStateMessage {
  role: "projectState";
  text: string;
  timestamp: number;
}

export type AgentMessage =
  | SystemMessage
  | UserMessage
  | AssistantMessage
  | ToolResultMessage
  | NoteMessage
  | SummaryMessage
  | ProjectStateMessage;

export interface ChoiceOptionView {
  id: string;
  label: string;
  detail?: string;
  /** 选中后由服务端执行的阶段动作（如 `confirm_brief`）；只用于界面提示 */
  action?: string;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

/** 我们的 SSE 协议载荷（`src/agent/events.ts` 的 `SessionEvent`）。 */
export type SessionEvent =
  | { type: "run_start"; sessionId: string; model: string }
  | { type: "turn_start"; turn: number }
  | { type: "message_start"; role: string }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "tool_call_start"; contentIndex: number }
  | { type: "tool_call_delta"; contentIndex: number; delta: string }
  | { type: "message_end"; message: AgentMessage; seq: number }
  | { type: "tool_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_update"; toolCallId: string; partialResult: unknown }
  | {
      type: "tool_end";
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
      durationMs?: number;
    }
  | { type: "turn_end"; turn: number }
  | { type: "run_end"; stopReason: StopReason; usage: UsageTotals }
  | { type: "summary"; covers: { fromSeq: number; toSeq: number }; keepTail: number }
  | { type: "stage_changed"; stage: string }
  /** 导出 job（UI 的「导出成片」与模型的 render_video 共用同一条管线） */
  | { type: "export_progress"; phase: string; done: number; total: number; text: string }
  | {
      type: "export_done";
      mp4: string;
      width: number;
      height: number;
      fps: number;
      durationMs: number;
      totalFrames: number;
      bytes: number;
      warnings: string[];
    }
  | { type: "export_error"; message: string }
  /** 子代理（spawn_subagents）：每个子任务一对事件，归属于父工具卡片 */
  | { type: "subagent_start"; parentToolCallId: string; index: number; label: string }
  | {
      type: "subagent_end";
      parentToolCallId: string;
      index: number;
      label: string;
      ok: boolean;
      durationMs: number;
      error?: string;
    }
  | { type: "model_changed"; provider: string; model: string }
  /** 项目目录里的文件变了（write_file / edit_file）→ 前端重拉项目快照。 */
  | { type: "project_changed" }
  | {
      type: "choice_requested";
      toolCallId: string;
      question: string;
      allowMultiple: boolean;
      options: ChoiceOptionView[];
    }
  | { type: "choice_resolved"; toolCallId: string }
  | { type: "skill_loaded"; name: string; hash: string; via: "read_skill" | "gate" }
  | { type: "retry_scheduled"; attempt: number; delayMs: number; errorMessage: string }
  | { type: "retry_started"; attempt: number }
  | { type: "error"; code: string; message: string };

export interface SessionEventEnvelope {
  id: number;
  sessionId: string;
  ts: number;
  event: SessionEvent;
}

export interface SessionSnapshot {
  id: string;
  projectId: string;
  projectDir: string;
  revision: number;
  running: boolean;
  messages: AgentMessage[];
  pendingChoices: string[];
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

export interface CreatedSession {
  id: string;
  projectId: string;
  projectDir: string;
  workCwd: string | null;
  model: string;
  provider: string;
  revision: number;
  /** 这次是接回了磁盘上已有的会话（而不是新建的空会话）；服务端总会给 */
  resumed: boolean;
}

/* ───────── 项目（服务端 `src/server/project.ts` 的前端镜像）───────── */

export interface ProjectFile {
  /** 相对项目根的路径，`/` 分隔 */
  path: string;
  name: string;
  type: "file" | "dir";
  bytes?: number;
  mtime: number;
}

export interface ResearchFact {
  claim: string;
  source?: string;
  detail?: string;
}

export interface ResearchLane {
  id: string;
  title: string;
  status?: "running" | "done" | "failed";
  summary?: string;
  facts?: ResearchFact[];
}

export interface Research {
  lanes: ResearchLane[];
  cautions?: string[];
}

export interface DraftVersion {
  id: string;
  name: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  highlights?: Record<string, string>;
  /** 草稿页面相对路径；缺省按 `drafts/<id>.html` 找 */
  file?: string;
}

export interface Drafts {
  comparisonDimensions?: string[];
  versions: DraftVersion[];
  selected?: string;
}

export interface WorkflowState {
  stage: StageKey;
  completed: StageKey[];
  artifacts: Partial<Record<StageKey, string[]>>;
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  dir: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  running: boolean;
  stage: StageKey;
  hasPage: boolean;
  hasVideo: boolean;
  /** 建项目时选的模板 id（没有就是 undefined） */
  template?: string;
  /** 项目画幅（`16:9` / `9:16` / `1:1` / `4:5`）；预览与导出的默认值 */
  canvas?: string;
}

export interface ProjectSnapshot {
  project: ProjectSummary;
  workflow: WorkflowState;
  research: Research | null;
  drafts: Drafts | null;
  files: ProjectFile[];
  truncated: boolean;
  /** 成品页面 / 成片的相对路径（没有就是 null） */
  page: string | null;
  video: string | null;
  /** 页面 / 成片的版本戳（修改时间-字节数，没有文件为 null）：预览据此决定是否重新加载 */
  pageVersion: string | null;
  videoVersion: string | null;
  /**
   * 预览地址前缀 `/preview/<key>/<projectId>`：iframe 用它拼地址，
   * 页面里的相对路径（CSS / 图片）会继承前缀，不会因为缺令牌 401。
   */
  previewBase: string | null;
}

/* ───────── 设置（服务端 `src/server/settings.ts` 的前端镜像）───────── */

export interface AppSettings {
  workCwd: string | null;
  projectId: string | null;
  defaultModel: { provider: string; model: string } | null;
  disabledTools: string[];
  /** 单次运行的最大回合数（超过就停；默认 60，设置 › 常规可改） */
  maxTurns: number;
  /** 用户自己配的 LLM 端点（设置 › 模型）；密钥在 keys.json 里 */
  endpoints: LlmEndpoint[];
}

export type LlmProtocol = "openai-completions" | "openai-responses" | "anthropic-messages";

export interface LlmEndpointModel {
  id: string;
  name?: string;
}

export interface LlmEndpoint {
  id: string;
  name?: string;
  protocol: LlmProtocol;
  baseUrl: string;
  models: LlmEndpointModel[];
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
}

/** 探测接口返回的一个候选模型（`POST /api/endpoints/probe`）。 */
export interface ProbeModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  /** 网关声明的原生协议路径（如 `/v1/chat/completions`） */
  endpoints?: string[];
}

/** 端点 + 密钥状态（只回 `set` + 末四位）。 */
export interface EndpointInfo extends LlmEndpoint {
  key: MaskedSecret;
}

export interface MaskedSecret {
  set: boolean;
  hint?: string;
}

export interface MaskedAppKeys {
  ttsKey: MaskedSecret;
  ttsUrl: string;
  webSearchKey: MaskedSecret;
  webSearchUrl: string;
}

export interface ModelInfo {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
}

export interface Bootstrap {
  settings: AppSettings;
  projects: ProjectSummary[];
  project: ProjectSnapshot | null;
  models: ModelInfo[];
  /** 用户自己配的 LLM 端点 + 密钥掩码 */
  endpoints: EndpointInfo[];
  appKeys: MaskedAppKeys;
  /** 内置工具目录（设置 › 常规 › 内置工具） */
  tools: { name: string; label: string; description: string }[];
  /** 首屏模板库（由随包技能派生；没有模板就是空数组） */
  templates: TemplateInfo[];
  /** 导出依赖自检（服务端启动时探测一次）：缺什么、怎么装 */
  render: RenderDepsInfo;
  sessionId: string | null;
}

/** 首屏模板库的一张卡片（服务端 `src/agent/skills/index.ts` 的镜像）。 */
export interface TemplateInfo {
  /** 模板 id = 技能名 */
  id: string;
  title: string;
  summary: string;
  /** 创作场景（教学 / 科研 / 数据 / 商业 / 营销 / 创意 / 生活 …） */
  category: string;
  icon: "spark" | "image" | "play" | "code";
  /** 点模板时预填进输入框的示例需求 */
  prompt: string;
  /** 默认画幅（`16:9` / `9:16` / `1:1` / `4:5`） */
  canvas: string;
  /** 建议时长（毫秒） */
  durationMs?: number;
  /** 篇幅分组：`short` 短视频（单屏）/ `long` 长视频（多幕时间线） */
  length: "short" | "long";
  /** 领域技能 id（education / research / business …）；没写表示不绑定领域规范 */
  domain?: string;
  /** 表现形式（explainer / interactive / dataviz / presentation / poster / story / landing …） */
  format: string;
  /** 场景 / 主题标签 */
  tags: string[];
}

/** 画幅（导出与预览共用；服务端 `render/export.ts` 的 `Canvas`）。 */
export type CanvasRatio = "16:9" | "9:16" | "1:1" | "4:5";

/** 画幅 → 设计稿尺寸：预览按它等比缩放，导出按它出片。 */
export const CANVAS_SIZES: Record<CanvasRatio, { width: number; height: number }> = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 720, height: 1280 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

export const isCanvasRatio = (value: unknown): value is CanvasRatio =>
  typeof value === "string" && value in CANVAS_SIZES;

export interface RenderDepsInfo {
  ok: boolean;
  missing: { name: "ffmpeg" | "ffprobe" | "chrome"; hint: string }[];
}

export interface DirEntry {
  name: string;
  note?: string;
  project?: boolean;
}

export interface DirListing {
  path: string;
  parent: string | null;
  dirs: DirEntry[];
}

/* ───────── 五个阶段（workflow-design-v0 §2）───────── */

export const STAGES = [
  { key: "brief", label: "需求", tab: "stage" },
  { key: "directions", label: "选稿", tab: "drafts" },
  { key: "generate", label: "生成", tab: "stage" },
  { key: "revise", label: "预览", tab: "stage" },
  { key: "deliver", label: "导出", tab: "stage" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];

/** 阶段状态机的 UI 动作（docs/workflow-design.md §7；`start_export` / `revert` 暂未实现）。 */
export type WorkflowActionBody =
  | { type: "confirm_brief" }
  | { type: "skip_brief" }
  | { type: "select_draft"; draftId: string }
  | { type: "request_more_directions" };
export type PanelTab = "stage" | "research" | "drafts" | "files";

export const stageIndex = (stage: string | undefined): number => {
  const index = STAGES.findIndex((candidate) => candidate.key === stage);
  return index;
};
