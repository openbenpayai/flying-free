/**
 * 测试辅助：store 复位、假 EventSource、常用构造器。
 *
 * 三个 store 都是模块级单例（zustand `create`），用例之间必须手动复位；
 * `setup.ts` 的 afterEach 已经统一调了 `resetSessionStore()` / `resetStudioStore()` / `resetUiStore()`。
 */
import { vi } from "vitest";
import type { ChatItem, SessionViewState, ToolCard } from "../store/eventReducer.ts";
import type {
  AppSettings,
  AssistantBlock,
  EndpointInfo,
  ProjectFile,
  ProjectSnapshot,
  ProjectSummary,
  SessionEvent,
  SessionEventEnvelope,
  TemplateInfo,
} from "../store/protocol.ts";
import { useSessionStore } from "../store/sessionStore.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore } from "../store/uiStore.ts";

/* ───────── store 复位 ───────── */

/** 初始快照（含全部 action）。`replace: true` 整体换掉：被用例换过的 action / 改脏的状态一起复原。 */
const sessionInitial = { ...useSessionStore.getState() };
const studioInitial = { ...useStudioStore.getState() };
const uiInitial = { ...useUiStore.getState() };

export const resetSessionStore = (): void => {
  // dispose 先跑：关掉模块级的 SSE 连接（否则上一个用例的假流还在往 store 推事件）
  useSessionStore.getState().dispose();
  useSessionStore.setState(sessionInitial, true);
};

export const resetStudioStore = (): void => {
  useStudioStore.setState(studioInitial, true);
};

export const resetUiStore = (): void => {
  useUiStore.setState(uiInitial, true);
};

/** 只改会话视图（组件测试里造数据用），不动 sessionId 之类。 */
export const setView = (patch: Partial<SessionViewState>): void => {
  useSessionStore.setState(patch);
};

/** 把 sessionStore 摆成"已连接、可以发消息"的样子。 */
export const connectSession = (id = "s1"): void => {
  useSessionStore.setState({ sessionId: id, loading: false, connection: "open", bootError: null });
};

/* ───────── 构造器 ───────── */

let nextId = 1;

export const envelope = (event: SessionEvent, ts = 1_700_000_000_000): SessionEventEnvelope => ({
  id: nextId++,
  sessionId: "s1",
  ts,
  event,
});

export const assistantMessage = (content: AssistantBlock[]) => ({
  role: "assistant" as const,
  content,
  model: "m",
  stopReason: "stop" as const,
  timestamp: 1_700_000_000_000,
});

export const userItem = (text: string, patch: Partial<ChatItem> = {}): ChatItem => ({
  key: `user-${nextId++}`,
  kind: "user",
  text,
  timestamp: 1_700_000_000_000,
  ...patch,
});

export const assistantItem = (blocks: { kind: "text" | "thinking"; text: string }[], patch: Partial<ChatItem> = {}): ChatItem => ({
  key: `assistant-${nextId++}`,
  kind: "assistant",
  blocks,
  message: assistantMessage(blocks.map((block) => (block.kind === "text" ? { type: "text", text: block.text } : { type: "thinking", thinking: block.text }))),
  timestamp: 1_700_000_000_000,
  ...patch,
});

export const toolItem = (toolCallId: string): ChatItem => ({ key: `tool-${toolCallId}`, kind: "tool", toolCallId });

export const choiceItem = (toolCallId: string): ChatItem => ({ key: `choice-${toolCallId}`, kind: "choice", toolCallId });

export const noteItem = (text: string, kind: "note" | "summary" = "note"): ChatItem => ({
  key: `${kind}-${nextId++}`,
  kind,
  text,
  timestamp: 1_700_000_000_000,
});

export const toolCard = (patch: Partial<ToolCard> = {}): ToolCard => ({
  toolCallId: "t1",
  toolName: "write_file",
  args: { path: "page.html" },
  state: "done",
  argsText: "",
  startedAt: 1_700_000_000_000,
  ...patch,
});

/* ───────── 项目数据构造器 ───────── */

export const projectSummary = (patch: Partial<ProjectSummary> = {}): ProjectSummary => ({
  ...projectSummaryBase(),
  ...patch,
});

const projectSummaryBase = (): ProjectSummary => ({
  id: "p1",
  title: "咖啡新品上市页",
  dir: "/work/p1",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  archived: false,
  running: false,
  stage: "brief",
  hasPage: false,
  hasVideo: false,
});

export const projectSnapshot = (patch: Partial<ProjectSnapshot> = {}): ProjectSnapshot => ({
  project: projectSummary(),
  workflow: { stage: "brief", completed: [], artifacts: {}, updatedAt: "2025-03-12T09:41:22.000Z" },
  research: null,
  drafts: null,
  files: [],
  truncated: false,
  page: null,
  video: null,
  pageVersion: null,
  videoVersion: null,
  previewBase: null,
  ...patch,
});

export const projectFile = (path: string, type: "file" | "dir" = "file", bytes = 1024): ProjectFile => ({
  path,
  name: path.split("/").pop() ?? path,
  type,
  ...(type === "file" ? { bytes } : {}),
  mtime: 1_700_000_000_000,
});

export const settings = (patch: Partial<AppSettings> = {}): AppSettings => ({
  workCwd: "/work",
  projectId: "p1",
  defaultModel: null,
  disabledTools: [],
  maxTurns: 60,
  endpoints: [],
  ...patch,
});

/** 一个已配好的 LLM 端点（设置 › 模型）。 */
export const endpoint = (patch: Partial<EndpointInfo> = {}): EndpointInfo => ({
  id: "deepseek",
  name: "DeepSeek",
  protocol: "openai-completions",
  baseUrl: "https://api.deepseek.com/v1",
  models: [{ id: "deepseek-chat" }],
  contextWindow: 128_000,
  maxTokens: 8192,
  reasoning: false,
  key: { set: true, hint: "abcd" },
  ...patch,
});

/** 首屏模板库的一张卡（服务端由随包技能的 frontmatter 派生）。 */
export const template = (patch: Partial<TemplateInfo> = {}): TemplateInfo => ({
  id: "event-invite",
  title: "活动邀请卡",
  summary: "时间地点加报名入口，方形可直接发群",
  category: "生活",
  icon: "image",
  prompt: "做一张周末市集的活动邀请页：要有活动名、时间、地点和报名入口，方形，可以直接发到群里。",
  canvas: "1:1",
  durationMs: 5000,
  length: "short",
  domain: "life",
  format: "poster",
  tags: ["活动", "邀请"],
  ...patch,
});

/* ───────── 假 EventSource ───────── */

type Listener = (event: Event | MessageEvent<string>) => void;

/** 记录每一次 `new EventSource(url)`，并允许测试手动推帧。 */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static last(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1);
    if (!instance) throw new Error("还没有创建 EventSource");
    return instance;
  }
  static reset(): void {
    FakeEventSource.instances = [];
  }

  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readonly url: string;
  readyState = FakeEventSource.CONNECTING;
  closed = false;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener));
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  /* ── 手动推帧 ── */

  private emit(type: string, event: Event | MessageEvent<string>): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  /** 服务端首帧 `event: open`（带 revision）。 */
  open(revision = 3): void {
    this.readyState = FakeEventSource.OPEN;
    this.emit("open", new MessageEvent("open", { data: JSON.stringify({ revision }) }));
  }

  /** 普通的 `data:` 帧。 */
  push(envelopeToPush: SessionEventEnvelope): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(envelopeToPush) }));
  }

  reset(reason = "buffer_gap", after = 0): void {
    this.emit("reset", new MessageEvent("reset", { data: JSON.stringify({ reason, after }) }));
  }

  ping(): void {
    this.emit("ping", new MessageEvent("ping", { data: "" }));
  }

  /** 断线：`readyState` 决定 sse.ts 判成"重连中"还是"彻底断开"。 */
  fail(closed = false): void {
    this.readyState = closed ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.onerror?.();
  }
}

/** 装上假 EventSource（`vi.stubGlobal`，`restoreMocks` 会在用例结束后还原）。 */
export const stubEventSource = (): typeof FakeEventSource => {
  FakeEventSource.reset();
  vi.stubGlobal("EventSource", FakeEventSource);
  return FakeEventSource;
};

/** 假 fetch：按路径返回预设响应。 */
export const stubFetch = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal("fetch", mock);
  return mock;
};

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** `/api/bootstrap` 的默认应答（组件测试里只需要它不炸）。 */
export const bootstrapBody = (patch: Record<string, unknown> = {}) => ({
  settings: settings(),
  projects: [projectSummary()],
  project: projectSnapshot(),
  models: [{ provider: "deepseek", providerName: "DeepSeek", id: "deepseek-chat", name: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", contextWindow: 128_000, maxTokens: 8192 }],
  endpoints: [endpoint()],
  appKeys: { ttsKey: { set: false }, ttsUrl: "", webSearchKey: { set: false }, webSearchUrl: "" },
  tools: [
    { name: "read_file", label: "读取文件", description: "读文本或图片" },
    { name: "write_file", label: "写入文件", description: "写文件" },
  ],
  templates: [],
  render: { ok: true, missing: [] },
  sessionId: null,
  ...patch,
});
