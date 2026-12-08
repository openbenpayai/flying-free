/**
 * ask_choice：pi 没有挂起机制，我们自己搭（agent-design-v1 §9.4）。
 * 这是**模型问用户**，和权限无关——内核没有交互式权限确认。
 */
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { SessionBus } from "../events.ts";
import { abortError } from "./path-guard.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

export interface ChoiceOption {
  id: string;
  label: string;
  detail?: string;
}

export interface ChoiceRequest {
  question: string;
  allowMultiple?: boolean;
  options: ChoiceOption[];
}

export interface ChoiceAnswer {
  selectedIds: string[];
  /** 用户取消：工具返回 isError + terminate，本次 run 结束 */
  cancelled?: boolean;
}

interface PendingChoice {
  resolve: (answer: ChoiceAnswer) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

/** 登记 pending → 发 choice_requested 事件 → 等 REST 回答；abort 立即 reject。 */
export class ChoiceRegistry {
  private readonly pending = new Map<string, PendingChoice>();
  private readonly bus: SessionBus;

  constructor(bus: SessionBus) {
    this.bus = bus;
  }

  request(toolCallId: string, request: ChoiceRequest, signal?: AbortSignal): Promise<ChoiceAnswer> {
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise<ChoiceAnswer>((resolve, reject) => {
      const onAbort = (): void => {
        this.pending.delete(toolCallId);
        reject(abortError());
      };
      const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
      this.pending.set(toolCallId, { resolve, reject, cleanup });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.bus.publish({
        type: "choice_requested",
        toolCallId,
        question: request.question,
        allowMultiple: request.allowMultiple === true,
        options: request.options.map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.detail === undefined ? {} : { detail: option.detail }),
        })),
      });
    });
  }

  resolve(toolCallId: string, answer: ChoiceAnswer): boolean {
    const pending = this.pending.get(toolCallId);
    if (!pending) return false;
    this.pending.delete(toolCallId);
    pending.cleanup();
    this.bus.publish({ type: "choice_resolved", toolCallId });
    pending.resolve(answer);
    return true;
  }

  cancel(toolCallId: string): boolean {
    return this.resolve(toolCallId, { selectedIds: [], cancelled: true });
  }

  cancelAll(): void {
    for (const toolCallId of [...this.pending.keys()]) this.cancel(toolCallId);
  }

  pendingIds(): string[] {
    return [...this.pending.keys()];
  }
}

const askChoiceParams = obj({
  question: str({ description: "要用户决定的问题" }),
  allowMultiple: opt(bool({ description: "是否允许多选" })),
  options: arr(
    obj({
      id: str({ description: "选项 id" }),
      label: str({ description: "选项标题" }),
      detail: opt(str({ description: "选项补充说明" })),
    }),
    { minItems: 2, description: "至少两个选项" },
  ),
});

export const askChoiceTool = (deps: ToolDeps): StudioTool<typeof askChoiceParams> => ({
  name: "ask_choice",
  label: "向用户提问",
  description: "向用户提问并等待回答。只在需要用户做决定时用；用户取消时本次运行结束。",
  parameters: askChoiceParams,
  executionMode: "sequential",
  async execute(toolCallId, params, signal) {
    const answer = await deps.choices.request(toolCallId, params, signal);
    if (answer.cancelled) {
      return {
        content: [{ type: "text", text: "用户取消了选择。" }],
        details: { cancelled: true },
        isError: true,
        terminate: true,
      };
    }
    const labels = answer.selectedIds.map((id) => params.options.find((option) => option.id === id)?.label ?? id);
    return {
      content: [
        {
          type: "text",
          text: labels.length > 0 ? `用户选择：${labels.join("、")}` : "用户没有选择任何选项。",
        },
      ],
      details: { selectedIds: answer.selectedIds },
    };
  },
});
