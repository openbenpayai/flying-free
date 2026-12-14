/**
 * 阶段状态机与导出 job 的接线（逻辑在 `studio/binding.ts`、`studio/workflow.ts`、`server/export.ts`）。
 *
 * 服务端持有的状态只有三样，都在这里：
 * - `workflows`：同一个项目目录共用一个 `Workflow`（状态是项目级的，多个会话各持一份会互相覆盖）；
 * - `bindings`：会话 → `WorkflowBinding`；
 * - `exports`：导出 job 管理器（项目级互斥）。
 *
 * 路由层（`routes/sessions.ts`）只负责把 HTTP 映射成这里的调用、把异常映射成响应。
 */
import type { Session } from "../agent/session.ts";
import { WorkflowBinding } from "../studio/binding.ts";
import { Workflow, type WorkflowAction } from "../studio/workflow.ts";
import type { RouteContext } from "./context.ts";
import { ExportManager } from "./export.ts";
import { HttpError } from "./registry.ts";
import { inferReachedStage, readDrafts, selectDraft } from "./project.ts";

export interface WorkflowHub {
  /** 给会话挂上状态机（并发请求同一个会话只挂一次：挂两遍会重复落 note / 阶段 section）。 */
  attachOnce: (session: Session, projectDir: string) => Promise<WorkflowBinding>;
  /** 已挂接的绑定；没挂接返回 undefined。 */
  bindingOf: (session: Session) => WorkflowBinding | undefined;
  /**
   * 选择卡选项上的阶段动作。和 UI 动作的差别：`silent`——工具结果已经告诉模型用户选了什么，
   * 不再补一条 user 消息；导出直接起 job。校验不过抛错，选择保持挂起，用户可以改选别的。
   */
  runChoiceAction: (session: Session, action: WorkflowAction, key: string) => Promise<void>;
  /** 起导出 job：阶段不对 409、正在导出 409、没有 index.html 404；进度走 SSE。 */
  startExport: (session: Session, options?: { canvas?: string }) => Promise<{ jobId: string; stage: string }>;
  /** 取消某个会话发起的导出；没有在跑就返回 false。 */
  cancelExport: (sessionId: string) => boolean;
  /**
   * 把"导出到一半进程没了"的项目捞回来：状态停在「交付」但没有任何 job 会来收尾，
   * 用户再点导出只会拿到 409。读项目时调一次，把阶段退回「修改」。
   */
  recover: (projectDir: string) => Promise<void>;
}

export const createWorkflowHub = (ctx: RouteContext): WorkflowHub => {
  const bindings = new WeakMap<Session, WorkflowBinding>();
  const workflows = new Map<string, Workflow>();
  const exports = new ExportManager({ ...(ctx.options.exportVideo === undefined ? {} : { run: ctx.options.exportVideo }) });

  const attachWorkflow = async (session: Session, projectDir: string): Promise<WorkflowBinding> => {
    let workflow = workflows.get(projectDir);
    if (!workflow) {
      workflow = await Workflow.load(projectDir, {
        transcript: session.messages,
        infer: () => inferReachedStage(projectDir),
      });
      workflows.set(projectDir, workflow);
    }
    const binding = new WorkflowBinding(session, workflow);
    bindings.set(session, binding);
    await binding.start();
    return binding;
  };

  /** 正在挂接状态机的会话：并发请求同一个会话时只挂一次。 */
  const attaching = new Map<string, Promise<WorkflowBinding>>();
  const attachOnce = async (session: Session, projectDir: string): Promise<WorkflowBinding> => {
    const bound = bindings.get(session);
    if (bound) return bound;
    const pending = attaching.get(session.sessionId);
    if (pending) return pending;
    const task = attachWorkflow(session, projectDir).finally(() => attaching.delete(session.sessionId));
    attaching.set(session.sessionId, task);
    return task;
  };

  const bindingOf = (session: Session): WorkflowBinding | undefined => bindings.get(session);

  const runChoiceAction = async (session: Session, action: WorkflowAction, key: string): Promise<void> => {
    const binding = bindings.get(session);
    if (!binding) throw new HttpError(500, "会话没有挂接阶段状态机");
    if (action.type === "start_export") {
      await exports.start(session, binding);
      return;
    }
    await binding.runAction(action, {
      key,
      silent: true,
      // 选稿同时写回 drafts.json（agent 下一轮读它）；没有草稿 / 没有这个方向就不迁移
      ...(action.type === "select_draft"
        ? {
            beforeApply: async () => {
              const drafts = await readDrafts(session.projectDir);
              if (!drafts) throw new HttpError(404, "这个项目还没有草稿可选");
              if (!drafts.versions.some((version) => version.id === action.draftId)) {
                throw new HttpError(400, `drafts.json 里没有这个方向：${action.draftId}`);
              }
              await selectDraft(session.projectDir, action.draftId);
            },
          }
        : {}),
    });
  };

  const startExport = async (session: Session, options: { canvas?: string } = {}): Promise<{ jobId: string; stage: string }> => {
    const binding = bindings.get(session);
    if (!binding) throw new HttpError(500, "会话没有挂接阶段状态机");
    return exports.start(session, binding, options);
  };

  const recover = async (projectDir: string): Promise<void> => {
    let workflow = workflows.get(projectDir);
    if (!workflow) {
      workflow = await Workflow.load(projectDir, { infer: () => inferReachedStage(projectDir) });
      workflows.set(projectDir, workflow);
    }
    // 只在「交付」阶段且确实没有 job 在跑时回退：真在导出的项目不能被踩掉
    if (workflow.state.stage !== "deliver" || exports.isBusy(projectDir)) return;
    await workflow.observe(
      { kind: "export_error", key: `recover:${workflow.state.enteredAt}` },
    );
    await workflow.flush();
  };

  return {
    attachOnce,
    bindingOf,
    runChoiceAction,
    startExport,
    cancelExport: (sessionId: string): boolean => exports.cancel(sessionId),
    recover,
  };
};
