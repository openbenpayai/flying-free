/**
 * 把 Workflow 接到一个 Session 上：
 * - 订阅总线的 `tool_end`（唯一的工具信号源）→ `observe`；
 * - 迁移 → 落一条 `stage_changed` note（崩溃后重建阶段用）+ 替换 system section `stage` + `project_changed`；
 * - UI 动作 → 校验 → 迁移 → 落动作 note → 把"用户做了什么"作为 user 消息交给模型。
 *
 * 迁移的副作用排成一条链按序执行（运行中走 steer 队列，仍会落盘），避免交错。
 */
import type { Session } from "../agent/session.ts";
import { Workflow, type Transition, type WorkflowAction, type WorkflowSignal } from "./workflow.ts";

export class WorkflowBinding {
  readonly workflow: Workflow;
  private readonly session: Session;
  private chain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | undefined;

  constructor(session: Session, workflow: Workflow) {
    this.session = session;
    this.workflow = workflow;
  }

  /** 新会话的 system 里还没有阶段指令：补一份（按名替换，不会越积越多），再开始监听。 */
  async start(): Promise<void> {
    await this.ensureSection();
    // 每轮开始前重新对齐一次：联网搜索配好 / 撤掉之后，指令里那句「可以做」要跟着变
    this.session.prepareRun = () => this.ensureSection();
    this.unsubscribe = this.session.bus.subscribe(({ event }) => {
      if (event.type === "tool_end") {
        const details = (event.result as { details?: unknown } | undefined)?.details;
        const transition = this.workflow.observe({
          kind: "tool_end",
          key: `tool:${this.session.sessionId}:${event.toolCallId}`,
          toolName: event.toolName,
          isError: event.isError,
          ...(details === undefined ? {} : { details }),
        });
        if (transition) void this.enqueue(() => this.syncTransition(transition));
      } else if (event.type === "run_end") {
        // run 结束时（尤其被中止时）steer 队列里的阶段 section 可能没落盘：按当前状态补齐
        void this.enqueue(() => this.ensureSection());
      }
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.session.prepareRun !== undefined) this.session.prepareRun = undefined;
  }

  /** 等所有已排队的副作用做完（测试与关闭会话时用）。 */
  async settled(): Promise<void> {
    await this.chain;
    await this.workflow.flush();
  }

  /**
   * UI 动作。`beforeApply` 在校验通过之后、状态变更之前执行（如把选稿写回 drafts.json），
   * 它抛错就不迁移。校验失败抛 `WorkflowError`，**不改状态**。
   * `silent`：不再把"用户做了什么"作为 user 消息发给模型——选择卡驱动的动作走这条
   * （工具结果本身已经告诉模型用户选了什么，再补一条 user 消息会多跑一轮）。
   */
  async runAction(
    action: WorkflowAction,
    options: { beforeApply?: () => Promise<void>; key?: string; silent?: boolean } = {},
  ): Promise<{ transition: Transition | null; stage: string }> {
    this.workflow.validate(action);
    await options.beforeApply?.();
    const result = this.workflow.apply(action, options.key ?? `action:${Date.now()}:${Math.random().toString(36).slice(2)}`);
    await this.enqueue(async () => {
      await this.session.appendNote(result.note.text, result.note.meta);
      await this.syncTransition(result.transition);
    });
    // 模型需要知道用户做了什么；运行中排进 followUp 队列，不打断当前回合。空串 = 动作不过模型（如导出）
    if (result.userText && !options.silent) void this.session.send(result.userText, "followUp").catch(() => undefined);
    return { transition: result.transition, stage: this.workflow.state.stage };
  }

  /** 状态机之外的信号（导出完成 / 失败）：处理后把迁移同步到 transcript。 */
  async observe(signal: WorkflowSignal): Promise<Transition | null> {
    const transition = this.workflow.observe(signal);
    if (transition) await this.enqueue(() => this.syncTransition(transition));
    return transition;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(task).catch((error) => {
      console.error("[workflow]", error instanceof Error ? error.message : error);
    });
    return this.chain;
  }

  /** transcript 里最后一份 `stage` section 与当前阶段不一致就补一份。 */
  private async ensureSection(): Promise<void> {
    // 联网搜索配好 / 撤掉之后指令文本会变：这里跟着补一份新的，模型下一轮就知道还能不能搜
    const instruction = this.workflow.instruction({ webSearch: this.session.webSearchReady });
    const sections = this.session.messages.flatMap((message) => {
      if (message.role !== "system") return [];
      const section = (message as { sections?: Record<string, string> }).sections?.stage;
      return section === undefined ? [] : [section];
    });
    if (sections[sections.length - 1] === instruction) return;
    await this.session.setStageSection(instruction, this.workflow.state.stage);
  }

  private async syncTransition(transition: Transition | null): Promise<void> {
    if (!transition) return;
    const note = Workflow.transitionNote(transition);
    await this.session.appendNote(note.text, note.meta);
    await this.ensureSection();
    this.session.bus.publish({ type: "project_changed" });
  }
}
