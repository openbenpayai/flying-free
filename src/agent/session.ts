/**
 * Session：拥有 run 的生命周期——Agent、JSONL、事件总线、seq/revision、
 * 回合级重试与溢出恢复（agent-design-v1 §7.4、§10、§11.4）。
 *
 * 时序铁律：重试 / 溢出恢复 / 压缩都要在 run **落定之后**发起；
 * 运行中调 `prompt()` / `continue()` 会抛 "Agent is already processing"。
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { planSummary, shouldCompact, summarize } from "./compaction.ts";
import { SessionBus, toSessionEvent } from "./events.ts";
import { createKernel, type Kernel, type KernelCompaction, type ToolGuard } from "./kernel.ts";
import { buildStablePrefix, stageSectionMessage, type ProjectState } from "./prompt.ts";
import { DEFAULT_TURN_RETRY, planRecovery, retryDelayMs, sleep, type RecoveryPlan } from "./retry.ts";
import type { SkillIndex } from "./skills/index.ts";
import { createStreamFn, type StreamDefaults } from "./stream.ts";
import { dropFailedTail, repairTranscript, SessionStore } from "./store.ts";
import { ChoiceRegistry } from "./tools/choice.ts";
import { createTools, type SessionView, type StudioTool, type ToolDeps } from "./tools/index.ts";
import { webSearchConfigured } from "./tools/web.ts";
import {
  addUsage,
  convertToLlm,
  emptyUsageTotals,
  noteMessage,
  summaryMessage,
  type AgentEvent,
  type AgentMessage,
  type Api,
  type ClientIdentity,
  type Model,
  type Models,
  type RetryPolicy,
  type SimpleStreamOptions,
  type StopReason,
  type StreamFn,
  type SummaryMessage,
  type ThinkingLevel,
} from "./types.ts";

export const defaultSessionsDir = (projectId: string): string =>
  join(homedir(), ".flying-free", "projects", projectId, "sessions");

/**
 * 联网搜索是否已配置。
 *
 * 没注入 `appKeys` 的装配（CLI、单工具场景）拿不到密钥来源，就当没配：
 * 声明一个"一调就必然报未配置"的工具，只会让模型白跑一轮。
 */
const resolveWebSearch = async (options: SessionOptions): Promise<boolean> => {
  if (options.appKeys === undefined) return false;
  try {
    return webSearchConfigured(await options.appKeys());
  } catch {
    return false;
  }
};

export interface SessionOptions {
  sessionId: string;
  projectId: string;
  projectDir: string;
  /** 项目所在的工作目录（创作台顶栏那个）；会话只用来把项目和列表对上 */
  workCwd?: string | null;
  /** 默认 `~/.flying-free/projects/<projectId>/sessions` */
  sessionsDir?: string;
  model: Model<Api>;
  /** 摘要调用用；摘要模型默认与主模型相同，建议给便宜的 */
  models: Models;
  summaryModel?: Model<Api>;
  streamFn?: StreamFn;
  streamDefaults?: StreamDefaults;
  /** 不给就用 createTools()（fs 四个 + ask_choice + read_skill） */
  tools?: StudioTool<any>[];
  /** 停用的工具名（设置 › 常规 › 内置工具）；从默认工具集里剔掉 */
  disabledTools?: readonly string[];
  /** TTS / 联网搜索的密钥（每次工具调用时现读） */
  appKeys?: ToolDeps["appKeys"];
  /** 网络依赖，测试替换 */
  net?: ToolDeps["net"];
  skills?: SkillIndex;
  /** 不给就用 buildStablePrefix({ skills }) */
  systemPrompt?: string;
  thinkingLevel?: ThinkingLevel;
  identity?: ClientIdentity;
  maxTurns?: number;
  maxToolOutputChars?: number;
  /** 回合级重试预算；默认 3 次、base 1s、上限 60s */
  retry?: Partial<RetryPolicy>;
  /** 每轮渲染 `<project_state>`；默认只带阶段名。可以是异步的（读磁盘上的项目文件）。 */
  projectState?: () => ProjectState | Promise<ProjectState>;
  guard?: ToolGuard;
  busCapacity?: number;
  /** 录制 fixture / 排障用：请求体、响应头、厂商原始流事件 */
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
}

export type SendPolicy = "steer" | "followUp";

export class Session {
  readonly bus: SessionBus;
  readonly choices: ChoiceRegistry;
  /**
   * 每轮开始前执行一次（服务可用性刷新之后、真正发请求之前）。
   * 阶段指令靠它跟上"密钥刚填 / 刚撤"：不然那一轮的指令会和服务可用性对不上。
   */
  prepareRun?: () => Promise<void>;
  private readonly kernel: Kernel;
  private readonly options: SessionOptions;
  private readonly store: SessionStore;
  private readonly readFiles = new Set<string>();
  private readonly seqOf = new WeakMap<AgentMessage, number>();
  private readonly retryPolicy: RetryPolicy;
  /** 全量工具（含 web_search）：真正交给模型的集合由 `activeTools()` 每轮算 */
  private readonly allTools: StudioTool<any>[];
  private readonly disabledTools: ReadonlySet<string>;
  /** 服务可用性：联网搜索没配就不声明 web_search（设置里改完下一轮生效） */
  private services: { webSearch: boolean };
  private turn = 0;
  private busy = false;
  private postRunAbort: AbortController | undefined;
  private recovery: RecoveryPlan | undefined;
  private retryAttempt = 0;
  private overflowRetried = false;

  private constructor(options: SessionOptions, store: SessionStore, services: { webSearch: boolean }) {
    this.options = options;
    this.store = store;
    this.bus = new SessionBus(options.sessionId, options.busCapacity ?? 2000);
    this.choices = new ChoiceRegistry(this.bus);
    this.retryPolicy = { ...DEFAULT_TURN_RETRY, ...options.retry };
    this.disabledTools = new Set(options.disabledTools ?? []);
    this.services = services;
    const streamFn = options.streamFn ?? createStreamFn(options.models, { providerRetries: 1, ...options.streamDefaults });
    this.allTools = options.tools ?? createTools(this.toolDeps(streamFn));
    this.kernel = createKernel({
      sessionId: options.sessionId,
      model: options.model,
      tools: this.activeTools(),
      systemPrompt: options.systemPrompt ?? buildStablePrefix({ skills: options.skills?.list() ?? [] }),
      streamFn,
      bus: this.bus,
      projectState: options.projectState ?? (() => ({ stage: "brief" })),
      ...(options.guard === undefined ? {} : { guard: options.guard }),
      ...(options.skills === undefined ? {} : { skills: options.skills }),
      compaction: this.compaction,
      ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
      ...(options.maxToolOutputChars === undefined ? {} : { maxToolOutputChars: options.maxToolOutputChars }),
      ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
      ...(options.identity === undefined ? {} : { identity: options.identity }),
      ...(options.onPayload === undefined ? {} : { onPayload: options.onPayload }),
      ...(options.onResponse === undefined ? {} : { onResponse: options.onResponse }),
      ...(options.onProviderStreamEvent === undefined
        ? {}
        : { onProviderStreamEvent: options.onProviderStreamEvent }),
    });
    // 只有一个订阅者：先落盘，再推 UI
    this.agent.subscribe(this.onAgentEvent);
  }

  static async open(options: SessionOptions): Promise<Session> {
    const dir = options.sessionsDir ?? defaultSessionsDir(options.projectId);
    const store = await SessionStore.open(join(dir, `${options.sessionId}.jsonl`), {
      sessionId: options.sessionId,
      projectId: options.projectId,
    });
    const session = new Session(options, store, { webSearch: await resolveWebSearch(options) });
    await session.restore();
    return session;
  }

  /** 模型能不能看到 web_search：服务配好了、且没在「内置工具」里被停用（阶段指令与子代理都用它）。 */
  get webSearchReady(): boolean {
    return this.services.webSearch && !this.disabledTools.has("web_search");
  }

  /** 真正交给模型的工具：设置里停用的、以及没配好服务的不在里面。 */
  private activeTools(): StudioTool<any>[] {
    return this.allTools.filter(
      (tool) =>
        !this.disabledTools.has(tool.name) && (tool.name !== "web_search" || this.services.webSearch),
    );
  }

  /**
   * 密钥是"改完立刻生效"的：每轮开始前重新判断一次，变了就换工具声明。
   * pi 会把声明差异写成一条 toolsAdded / toolsRemoved 的系统消息，模型下一轮就知道能用 / 不能用了。
   */
  private async refreshServices(): Promise<void> {
    const webSearch = await resolveWebSearch(this.options);
    if (webSearch === this.services.webSearch) return;
    this.services = { webSearch };
    this.agent.state.tools = this.activeTools();
  }

  get agent() {
    return this.kernel.agent;
  }

  get sessionId(): string {
    return this.options.sessionId;
  }

  get projectDir(): string {
    return this.options.projectDir;
  }

  get projectId(): string {
    return this.options.projectId;
  }

  get workCwd(): string | null {
    return this.options.workCwd ?? null;
  }

  /** 当前模型（`agent.state.model` 可能被换过，options 里那份是构造时的）。 */
  get model(): Model<Api> {
    return this.agent.state.model;
  }

  /**
   * 换模型。运行中不允许：正在流式的那一轮已经按旧模型发出请求了。
   * 只改 `agent.state.model`，不改已落盘的 transcript（历史消息里的 model 字段保持原样）。
   */
  setModel(model: Model<Api>): void {
    if (this.busy) throw new Error("运行中不能切换模型");
    this.agent.state.model = model;
    this.bus.publish({ type: "model_changed", provider: model.provider, model: model.id });
  }

  /** 改单次运行的回合上限：下一回合计数就按新值判；正在跑也可以改（设置改完不用重开会话）。 */
  setMaxTurns(limit: number): void {
    this.kernel.setMaxTurns(limit);
  }

  get revision(): number {
    return this.store.revision;
  }

  /** run 进行中（含落定后的重试 / 溢出恢复） */
  get isRunning(): boolean {
    return this.busy;
  }

  get messages(): readonly AgentMessage[] {
    return this.agent.state.messages;
  }

  private toolDeps(streamFn: StreamFn) {
    const view: SessionView = {
      projectDir: this.options.projectDir,
      markRead: (absolutePath) => this.readFiles.add(absolutePath),
      hasRead: (absolutePath) => this.readFiles.has(absolutePath),
    };
    return {
      projectDir: this.options.projectDir,
      session: view,
      bus: this.bus,
      choices: this.choices,
      ...(this.options.appKeys === undefined ? {} : { appKeys: this.options.appKeys }),
      ...(this.options.net === undefined ? {} : { net: this.options.net }),
      subagents: {
        // 惰性取：会话中途换模型，子代理跟着换
        model: () => this.agent.state.model,
        streamFn,
        // 惰性取：设置里刚填完搜索密钥，下一批子代理就能搜
        webSearchAvailable: () => this.webSearchReady,
        ...(this.options.identity === undefined ? {} : { identity: this.options.identity }),
        dir: join(this.options.sessionsDir ?? defaultSessionsDir(this.options.projectId), "sub", this.options.sessionId),
        ...(this.options.disabledTools === undefined ? {} : { disabledTools: this.options.disabledTools }),
      },
      skills: this.options.skills ?? { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
    };
  }

  private readonly compaction: KernelCompaction = {
    shouldCompact: (turn) =>
      shouldCompact({
        messages: turn.context.messages,
        contextWindow: this.agent.state.model.contextWindow,
        ...(turn.message.role === "assistant" ? { lastAssistant: turn.message } : {}),
      }),
    createSummary: (messages, signal) => this.createSummary(messages, signal),
  };

  private async restore(): Promise<void> {
    for (const record of this.store.records) {
      if (record.type === "message") this.seqOf.set(record.message, record.seq);
    }
    // 构造 Agent 时生成的 leading system message（稳定前缀 + 初始工具声明）。
    // 循环不会为它发事件，所以新会话要自己落盘一次，文件才自描述。
    const current = this.agent.state.messages;
    const leading = current[0]?.role === "system" ? current[0] : undefined;

    const { messages, synthesized } = repairTranscript(this.store.messages());
    for (const message of synthesized) await this.persist(message);
    // 尾部是失败 / 被中断的 assistant：只在内存里弹出，磁盘保留（Q15）
    const restored = dropFailedTail(messages);

    if (restored.length === 0) {
      if (leading) await this.persist(leading);
      return;
    }
    // 盘上缺 leading system（异常情况）：在内存里补，不改写历史；下次加载同样处理，幂等
    this.agent.state.messages = restored[0]?.role === "system" || !leading ? restored : [leading, ...restored];
  }

  private async persist(message: AgentMessage): Promise<number | undefined> {
    const seq = await this.store.appendMessage(message);
    if (seq !== undefined) this.seqOf.set(message, seq);
    return seq;
  }

  private publishMessageEnd(message: AgentMessage, seq: number | undefined): void {
    this.bus.publish({ type: "message_end", message, seq: seq ?? -1 });
    if (message.role === "summary") {
      this.bus.publish({ type: "summary", covers: message.covers, keepTail: message.keepTail });
    }
  }

  private readonly onAgentEvent = async (event: AgentEvent): Promise<void> => {
    switch (event.type) {
      case "agent_start":
        this.turn = 0;
        break;
      case "turn_start":
        this.turn++;
        break;
      case "message_end": {
        const message = event.message;
        const seq = await this.persist(message); // ① 先落盘并 flush
        if (message.role === "assistant" && message.stopReason === "error") {
          // 只做标记；真正的重试在 run 落定之后
          this.recovery = planRecovery(message, this.agent.state.model.contextWindow);
        }
        this.publishMessageEnd(message, seq); // ② 再推 UI
        return;
      }
      case "agent_end": {
        let usage = emptyUsageTotals();
        let stopReason: StopReason = "stop";
        for (const message of event.messages) {
          if (message.role !== "assistant") continue;
          usage = addUsage(usage, message.usage);
          stopReason = message.stopReason;
        }
        this.bus.publish({ type: "run_end", stopReason, usage });
        return;
      }
      default:
        break;
    }
    const mapped = toSessionEvent(event, {
      sessionId: this.options.sessionId,
      model: this.agent.state.model.id,
      turn: this.turn,
    });
    if (mapped) this.bus.publish(mapped);
  };

  /** 空闲时追加一条消息：push + 落盘 + 发事件。运行中请用 send(..., "steer")。 */
  async append(message: AgentMessage): Promise<void> {
    if (this.agent.state.isStreaming) throw new Error("运行中不能直接追加消息，请用 send(…, \"steer\")");
    this.agent.state.messages = [...this.agent.state.messages, message];
    const seq = await this.persist(message);
    this.publishMessageEnd(message, seq);
  }

  /**
   * 追加一条 note（只给 UI / 审计，不进模型）。
   *
   * **运行中也立刻落盘**，不走 steer 队列：steer 队列在 run 被中止时会丢消息，
   * 而 note 是状态机重建阶段的依据，丢了状态文件与 transcript 就对不上了。
   * note 不进模型（`convertToLlm` 过滤），直接追加对正在跑的循环没有影响
   * （pi 在 run 开始时对 `state.messages` 做了快照）。
   */
  async appendNote(text: string, meta?: unknown): Promise<void> {
    const message = noteMessage(text, meta);
    this.agent.state.messages.push(message);
    const seq = await this.persist(message);
    this.publishMessageEnd(message, seq);
  }

  /** 阶段切换：按名替换 system section；运行中排进 steer 队列（带正常事件 → 自动落盘）。 */
  async setStageSection(text: string, stage?: string): Promise<void> {
    const message = stageSectionMessage(text);
    if (this.agent.state.isStreaming) this.agent.steer(message);
    else await this.append(message);
    if (stage !== undefined) this.bus.publish({ type: "stage_changed", stage });
  }

  async send(input: string | AgentMessage[], policy: SendPolicy = "followUp"): Promise<void> {
    const messages: AgentMessage[] =
      typeof input === "string" ? [{ role: "user", content: input, timestamp: Date.now() }] : input;
    if (this.busy) {
      // 运行中：prompt() 会抛错，只能排队
      for (const message of messages) {
        if (policy === "steer") this.agent.steer(message);
        else this.agent.followUp(message);
      }
      return;
    }
    await this.run(() => this.agent.prompt(messages));
  }

  /** 手动压缩（UI 动作 `compact`）：与自动压缩走同一条 summarize 路径。 */
  async compact(signal?: AbortSignal): Promise<SummaryMessage | undefined> {
    if (this.busy) throw new Error("运行中不能手动压缩");
    const summary = await this.createSummary(this.agent.state.messages, signal);
    if (summary) await this.append(summary);
    return summary;
  }

  abort(): void {
    this.agent.abort();
    this.postRunAbort?.abort();
    this.choices.cancelAll();
  }

  async waitForIdle(): Promise<void> {
    await this.agent.waitForIdle();
  }

  async close(): Promise<void> {
    await this.store.close();
  }

  private async run(start: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.recovery = undefined;
    this.retryAttempt = 0;
    this.overflowRetried = false;
    const controller = new AbortController();
    this.postRunAbort = controller;
    try {
      await this.refreshServices();
      await this.prepareRun?.();
      this.kernel.beginRun();
      await start();
      await this.agent.waitForIdle();
      for (;;) {
        const plan = this.recovery;
        this.recovery = undefined;
        if (!plan || controller.signal.aborted) break;
        if (!(await this.recover(plan, controller.signal))) break;
        await this.agent.waitForIdle();
      }
      if (!controller.signal.aborted) await this.compactAfterRun(controller.signal);
    } finally {
      this.busy = false;
      this.postRunAbort = undefined;
    }
  }

  /** 返回 true 表示又起了一次 run，需要继续等它落定。 */
  private async recover(plan: RecoveryPlan, signal: AbortSignal): Promise<boolean> {
    if (plan.kind === "fatal") {
      this.bus.publish({ type: "error", code: "provider_error", message: plan.errorMessage });
      return false;
    }

    if (plan.kind === "overflow") {
      if (this.overflowRetried) {
        this.bus.publish({ type: "error", code: "context_overflow", message: "压缩后仍然溢出，停止重试" });
        return false;
      }
      this.overflowRetried = true;
      this.dropFailedAssistant();
      try {
        const summary = await this.createSummary(this.agent.state.messages, signal);
        if (summary) await this.append(summary);
      } catch (error) {
        this.bus.publish({
          type: "error",
          code: "compaction_failed",
          message: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
      await this.append(noteMessage("上一次请求因上下文溢出失败，已压缩"));
      return this.continueRun(signal);
    }

    if (this.retryAttempt >= this.retryPolicy.maxRetries) {
      this.bus.publish({
        type: "error",
        code: "retry_exhausted",
        message: `重试 ${this.retryAttempt} 次后仍然失败：${plan.errorMessage}`,
      });
      return false;
    }
    this.retryAttempt++;
    const delayMs = retryDelayMs(this.retryPolicy, this.retryAttempt);
    this.bus.publish({ type: "retry_scheduled", attempt: this.retryAttempt, delayMs, errorMessage: plan.errorMessage });
    if (!(await sleep(delayMs, signal))) return false;
    this.dropFailedAssistant();
    this.bus.publish({ type: "retry_started", attempt: this.retryAttempt });
    return this.continueRun(signal, plan.errorMessage);
  }

  private async continueRun(signal: AbortSignal, cause?: string): Promise<boolean> {
    if (signal.aborted) return false;
    if (!this.canContinue()) {
      const tail = convertToLlm(this.agent.state.messages).at(-1)?.role ?? "空";
      this.bus.publish({
        type: "error",
        code: "cannot_continue",
        message: `transcript 尾部是 ${tail}，无法续跑${cause === undefined ? "" : `（原始错误：${cause}）`}`,
      });
      return false;
    }
    try {
      await this.agent.continue();
      return true;
    } catch (error) {
      this.bus.publish({
        type: "error",
        code: "continue_failed",
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * `agent.continue()` 的前置条件，**与 pi 的实际约束对齐**（`pi-agent-core/dist/agent.js` 的 `continue()`）：
   * 只在"没有可续的消息"（空 / 全是 system）或"尾部是 assistant"时拒绝。
   *
   * 尾部是 `system` / `note` / `summary` / `projectState` 都放行：发给模型的视图由
   * `transformContext`（`buildView`：system 全部提到最前 + 尾部追加 `<project_state>` → user）
   * 决定，请求尾部不会停在 system 上；provider 侧 `resolveTranscript` 还会再折一次。
   */
  private canContinue(): boolean {
    const messages = this.agent.state.messages;
    if (messages.length === 0) return false;
    if (messages.every((message) => message.role === "system")) return false;
    return messages[messages.length - 1]?.role !== "assistant";
  }

  /** 失败的 assistant 消息留盘、只在内存里弹出（尾部有 note / system 噪声时也照样找得到）。 */
  private dropFailedAssistant(): void {
    this.agent.state.messages = dropFailedTail(this.agent.state.messages);
  }

  private async createSummary(
    messages: readonly AgentMessage[],
    signal?: AbortSignal,
  ): Promise<SummaryMessage | undefined> {
    const plan = planSummary(messages, this.agent.state.model.contextWindow);
    if (!plan) return undefined;
    const text = await summarize(
      { models: this.options.models, model: this.options.summaryModel ?? this.options.model },
      plan.toSummarize,
      signal,
    );
    const first = plan.toSummarize[0];
    const last = plan.toSummarize[plan.toSummarize.length - 1];
    const fromSeq = (first && this.seqOf.get(first)) ?? 0;
    const toSeq = (last && this.seqOf.get(last)) ?? fromSeq;
    return summaryMessage(text, { fromSeq, toSeq }, plan.keepTail);
  }

  /** run 结束时超阈值不会触发 prepareNextTurn，这里补一次检查。 */
  private async compactAfterRun(signal: AbortSignal): Promise<void> {
    const messages = this.agent.state.messages;
    const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
    const over = shouldCompact({
      messages,
      contextWindow: this.agent.state.model.contextWindow,
      ...(lastAssistant?.role === "assistant" ? { lastAssistant } : {}),
    });
    if (!over) return;
    try {
      const summary = await this.createSummary(messages, signal);
      if (summary) await this.append(summary);
    } catch (error) {
      this.bus.publish({
        type: "error",
        code: "compaction_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
