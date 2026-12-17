/**
 * 前后端协议类型的一致性检查（纯类型，不产生任何运行时代码）。
 *
 * `web/src/store/protocol.ts` 是手工镜像：前端是独立 bundle，刻意不 import 服务端类型。
 * 代价是两边会悄悄走样，而走样在运行时只表现为"事件被 reducer 静默丢掉""字段是 undefined"，
 * 测试很难撞上。这个文件让走样在 `npm run typecheck` 就报出来，和 `pi-contract.test.ts`
 * 对 pi 的作用一样——只是这里防的是我们自己的协议。
 *
 * 规则（服务端是权威）：
 *
 * - **判别联合**（事件 `type`、消息 `role`、动作 `type`）：成员集合两边必须对得上，
 *   且每个成员都要能赋给对侧同名成员。
 *   - 响应方向（服务端 → 前端）：前端少认一种事件 = reducer 静默丢事件；前端要求一个服务端不发的字段 = 读到 undefined。
 *   - 请求方向（前端 → 服务端）：前端发一个服务端不认的动作 = 400。
 * - **纯数据镜像**（项目、设置、目录、端点、模型信息）：两边互相可赋值——多一个字段、少一个字段、改一个类型都算漂移。
 *
 * 前端的镜像**有意只写 UI 读得到的字段**（pi 的 `AssistantMessage` 还有 `api` / `usage` / `diagnostics` 等），
 * 所以消息与事件只查"服务端 → 前端"，不反过来要求"前端 → 服务端"。
 *
 * 新增一个跨端类型时在这里加一行；`AssertNever` 的报错就是漂移点（报的是出问题的那个判别值）。
 */
import type * as Web from "../web/src/store/protocol.ts";
import type {
  ChoiceOptionView as ServerChoiceOption,
  SessionEvent as ServerEvent,
  SessionEventEnvelope as ServerEnvelope,
} from "./agent/events.ts";
import type { LlmEndpointConfig as ServerEndpoint, ModelInfo as ServerModelInfo } from "./agent/models.ts";
import type {
  AgentMessage as ServerMessage,
  ImageContent as ServerImageContent,
  NoteMessage as ServerNote,
  ProjectStateMessage as ServerProjectState,
  StopReason as ServerStopReason,
  SummaryMessage as ServerSummary,
  TextContent as ServerTextContent,
  ThinkingContent as ServerThinkingContent,
  ToolCall as ServerToolCall,
  UsageTotals as ServerUsage,
} from "./agent/types.ts";
import type {
  Bootstrap as ServerBootstrap,
  CreatedSession as ServerCreatedSession,
  EndpointInfo as ServerEndpointInfo,
  ProbeModelInfo as ServerProbeModelInfo,
  RenderDepsInfo as ServerRenderDepsInfo,
  SessionSnapshot as ServerSessionSnapshot,
  TemplateInfo as ServerTemplateInfo,
  UploadedAsset as ServerUploadedAsset,
} from "./server/api-types.ts";
import type { DirEntry as ServerDirEntry, DirListing as ServerDirListing } from "./server/dirs.ts";
import type {
  DraftVersion as ServerDraftVersion,
  Drafts as ServerDrafts,
  ProjectFile as ServerProjectFile,
  ProjectSnapshot as ServerProjectSnapshot,
  ProjectSummary as ServerProjectSummary,
  Research as ServerResearch,
  ResearchFact as ServerResearchFact,
  ResearchLane as ServerResearchLane,
  WorkflowState as ServerWorkflowState,
} from "./server/project.ts";
import type {
  AppSettings as ServerSettings,
  MaskedAppKeys as ServerMaskedAppKeys,
  MaskedSecret as ServerMaskedSecret,
} from "./server/settings.ts";
import type { Stage as ServerStage, WorkflowAction as ServerWorkflowAction } from "./studio/workflow.ts";

/* ───────── 工具类型 ───────── */

type Assert<T extends true> = T;
type AssertNever<T extends never> = T;
type Extends<A, B> = [A] extends [B] ? true : false;
/** 互相可赋值 = 结构上等价（多 / 少 / 改字段都会让某一方向不成立）。 */
type Same<A, B> = Extends<A, B> extends true ? Extends<B, A> : false;

/** 判别联合里某个成员（判别值 V）。 */
type Variant<U, K extends string, V extends string> = Extract<U, Record<K, V>>;
/** 联合的判别值集合。 */
type Tags<U, K extends string> = U extends Record<K, infer V> ? (V extends string ? V : never) : never;

/**
 * 逐成员检查 `From` 的每个成员都能赋给 `To` 的同名成员。
 * 返回出问题的判别值（没有就 `never`）：`From` 有而 `To` 没有，或字段对不上。
 */
type Unfit<From, To, K extends string> = From extends Record<K, infer V>
  ? V extends string
    ? [Variant<To, K, V>] extends [never]
      ? V
      : Variant<From, K, V> extends Variant<To, K, V>
        ? never
        : V
    : never
  : never;

/* ───────── 事件（服务端 → 前端）───────── */

type _EventKindsMissingInWeb = AssertNever<Exclude<Tags<ServerEvent, "type">, Tags<Web.SessionEvent, "type">>>;
type _EventKindsMissingInServer = AssertNever<Exclude<Tags<Web.SessionEvent, "type">, Tags<ServerEvent, "type">>>;
type _EventPayloads = AssertNever<Unfit<ServerEvent, Web.SessionEvent, "type">>;
type _Envelope = Assert<Extends<ServerEnvelope, Web.SessionEventEnvelope>>;

/* ───────── 消息（服务端 → 前端）───────── */

type _MessageRolesMissingInWeb = AssertNever<Exclude<Tags<ServerMessage, "role">, Tags<Web.AgentMessage, "role">>>;
type _MessageRolesMissingInServer = AssertNever<Exclude<Tags<Web.AgentMessage, "role">, Tags<ServerMessage, "role">>>;
type _MessagePayloads = AssertNever<Unfit<ServerMessage, Web.AgentMessage, "role">>;

/** 内容块：前端的镜像只写 UI 读得到的字段，所以只查一个方向。 */
type _TextContent = Assert<Extends<ServerTextContent, Web.TextContent>>;
type _ThinkingContent = Assert<Extends<ServerThinkingContent, Web.ThinkingContent>>;
type _ImageContent = Assert<Extends<ServerImageContent, Web.ImageContent>>;
type _ToolCall = Assert<Extends<ServerToolCall, Web.ToolCall>>;

/* ───────── 阶段动作（前端 → 服务端，请求体）─────────
   服务端还认 `start_export`（UI 的导出按钮走它），前端的 `WorkflowActionBody` 有意不带，
   所以这里只要求"前端发的服务端都认"。 */

type _ActionKindsUnknownToServer = AssertNever<Exclude<Tags<Web.WorkflowActionBody, "type">, Tags<ServerWorkflowAction, "type">>>;
type _ActionPayloads = AssertNever<Unfit<Web.WorkflowActionBody, ServerWorkflowAction, "type">>;

/* ───────── 纯数据镜像（两边互相可赋值）───────── */

type _Stage = Assert<Same<ServerStage, Web.StageKey>>;
type _ChoiceOption = Assert<Same<ServerChoiceOption, Web.ChoiceOptionView>>;
type _UsageTotals = Assert<Same<ServerUsage, Web.UsageTotals>>;
type _StopReason = Assert<Same<ServerStopReason, Web.StopReason>>;
type _NoteMessage = Assert<Same<ServerNote, Web.NoteMessage>>;
type _SummaryMessage = Assert<Same<ServerSummary, Web.SummaryMessage>>;
type _ProjectStateMessage = Assert<Same<ServerProjectState, Web.ProjectStateMessage>>;

type _ProjectFile = Assert<Same<ServerProjectFile, Web.ProjectFile>>;
type _ResearchFact = Assert<Same<ServerResearchFact, Web.ResearchFact>>;
type _ResearchLane = Assert<Same<ServerResearchLane, Web.ResearchLane>>;
type _Research = Assert<Same<ServerResearch, Web.Research>>;
type _DraftVersion = Assert<Same<ServerDraftVersion, Web.DraftVersion>>;
type _Drafts = Assert<Same<ServerDrafts, Web.Drafts>>;
type _WorkflowState = Assert<Same<ServerWorkflowState, Web.WorkflowState>>;
type _ProjectSummary = Assert<Same<ServerProjectSummary, Web.ProjectSummary>>;
type _ProjectSnapshot = Assert<Same<ServerProjectSnapshot, Web.ProjectSnapshot>>;

type _Settings = Assert<Same<ServerSettings, Web.AppSettings>>;
type _Endpoint = Assert<Same<ServerEndpoint, Web.LlmEndpoint>>;
type _EndpointInfo = Assert<Same<ServerEndpointInfo, Web.EndpointInfo>>;
type _ProbeModelInfo = Assert<Same<ServerProbeModelInfo, Web.ProbeModelInfo>>;
type _MaskedSecret = Assert<Same<ServerMaskedSecret, Web.MaskedSecret>>;
type _MaskedAppKeys = Assert<Same<ServerMaskedAppKeys, Web.MaskedAppKeys>>;
type _ModelInfo = Assert<Same<ServerModelInfo, Web.ModelInfo>>;
type _DirEntry = Assert<Same<ServerDirEntry, Web.DirEntry>>;
type _DirListing = Assert<Same<ServerDirListing, Web.DirListing>>;
type _RenderDeps = Assert<Same<ServerRenderDepsInfo, Web.RenderDepsInfo>>;
type _TemplateInfo = Assert<Same<ServerTemplateInfo, Web.TemplateInfo>>;

/* ───────── 具名响应（`src/server/api-types.ts` ↔ 前端镜像）───────── */

/** `messages` 里装的是消息（前端镜像只写 UI 读得到的字段），所以这里只查响应方向。 */
type _SessionSnapshot = Assert<Extends<ServerSessionSnapshot, Web.SessionSnapshot>>;
type _CreatedSession = Assert<Same<ServerCreatedSession, Web.CreatedSession>>;
type _UploadedAsset = Assert<Same<ServerUploadedAsset, Web.UploadedAsset>>;
type _Bootstrap = Assert<Same<ServerBootstrap, Web.Bootstrap>>;
