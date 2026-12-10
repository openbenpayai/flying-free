/**
 * 会话 store：每个会话一个 zustand store；流式状态放 React 之外，组件用 selector 精确订阅。
 *
 * 时序约定：
 * - 乐观发送：用户消息立即上屏（pending），POST 202 后由 SSE 的 `message_end` 替换为正式消息；
 * - POST 结果不明（网络层失败）时标"未确认"，给手动重试，**绝不自动重发**（front-design-v0 §9）；
 * - `reset` / 对账发现 revision 不一致时，用 transcript 快照整体重建。
 *
 * 会话与项目：会话由 `/api/bootstrap` 给出（服务端按当前项目找），没有就现建；
 * 换项目时先 `dispose` 再 `boot`。项目数据在 `studioStore`，这里只管对话。
 */
import { create } from "zustand";
import { api, ApiError } from "./api.ts";
import {
  appendOptimisticUser,
  applyEvent,
  fromTranscript,
  initialViewState,
  markChoiceSubmitting,
  markOptimisticFailed,
  mergeChoiceCards,
  type SessionViewState,
} from "./eventReducer.ts";
import type { ConnectionState, SessionStream } from "./sse.ts";
import { SessionStream as Stream } from "./sse.ts";
import type { SessionEventEnvelope } from "./protocol.ts";

export interface SessionStore extends SessionViewState {
  sessionId: string | null;
  projectId: string | null;
  projectDir: string | null;
  revision: number;
  connection: ConnectionState;
  /** 首屏加载 transcript 中 */
  loading: boolean;
  /** 启动失败（后端没起 / 没配 key） */
  bootError: string | null;
  /** 界面级提示（Toast） */
  toast: string | null;

  /** 接上服务端给的项目会话；没有就新建。`sessionId` 来自 `/api/bootstrap`。 */
  boot: (options?: { sessionId?: string | null; projectId?: string }) => Promise<void>;
  /**
   * 进入草稿态：断开当前会话、清空对话，但**不**向后端建会话 / 建项目。
   * 首次发送时再由组合层（Composer）建项目 + 建会话。
   */
  startDraft: () => void;
  /** 手动重连 + 全量对账 */
  reconcile: () => Promise<void>;
  send: (text: string, policy?: "steer" | "followUp") => Promise<void>;
  abort: () => Promise<void>;
  answerChoice: (toolCallId: string, selectedIds: string[]) => Promise<void>;
  cancelChoice: (toolCallId: string) => Promise<void>;
  compact: () => Promise<void>;
  /** 导出成片：立刻进入"导出中"，进度由 `export_progress` 事件推进 */
  startExport: (canvas?: string) => Promise<void>;
  cancelExport: () => Promise<void>;
  retryFailed: (text: string) => Promise<void>;
  showToast: (text: string) => void;
  dispose: () => void;
}

let stream: SessionStream | null = null;
/** 单飞：并发 reconcile 只跑一次 */
let reconciling: Promise<void> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 会话 id 存 localStorage：刷新页面后接着同一个会话（服务端空闲 30 分钟才回收）。
 * 后端已有"按项目找会话"的能力（bootstrap 的 sessionId），这里只是少一次新建；
 * 会话被回收（404）就自动新建。
 */
const SESSION_KEY = "studio:session";
const readSessionId = (): string | null => {
  try {
    return window.localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
};
const writeSessionId = (id: string | null): void => {
  try {
    if (id === null) window.localStorage.removeItem(SESSION_KEY);
    else window.localStorage.setItem(SESSION_KEY, id);
  } catch {
    // 存储不可用：退化成"每次刷新新开会话"
  }
};

export const useSessionStore = create<SessionStore>((set, get) => {
  const applyEnvelope = (envelope: SessionEventEnvelope): void => {
    set((state) => applyEvent(state, envelope));
  };

  const connect = (id: string): void => {
    stream?.close();
    stream = new Stream(id, {
      onOpen: (info) => {
        set({ revision: info.revision, connection: "open" });
      },
      onEvent: applyEnvelope,
      onReset: () => {
        void get().reconcile();
      },
      onStateChange: (connection) => set({ connection }),
      onError: (message) => set({ toast: message }),
    });
    stream.connect();
  };

  return {
    ...initialViewState(),
    sessionId: null,
    projectId: null,
    projectDir: null,
    revision: 0,
    connection: "connecting",
    loading: true,
    bootError: null,
    toast: null,

    boot: async (options = {}) => {
      set({ loading: true, bootError: null });
      try {
        // 先试着续上次的会话；被回收（404）就新建
        const remembered = options.sessionId ?? readSessionId();
        if (remembered) {
          try {
            const snapshot = await api.getSession(remembered);
            set({
              sessionId: remembered,
              projectId: snapshot.projectId,
              projectDir: snapshot.projectDir,
              ...fromTranscript(snapshot.messages, {
                pendingChoices: snapshot.pendingChoices,
                running: snapshot.running,
              }),
              revision: snapshot.revision,
              loading: false,
            });
            writeSessionId(remembered);
            connect(remembered);
            return;
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
            writeSessionId(null);
          }
        }

        const created = await api.createSession(
          options.projectId === undefined ? {} : { projectId: options.projectId },
        );
        writeSessionId(created.id);
        set({
          sessionId: created.id,
          projectId: created.projectId,
          projectDir: created.projectDir,
          revision: created.revision,
        });
        // 先接流再拉快照：快照负责历史，流负责增量（seq 幂等保证不重复）
        connect(created.id);
        const snapshot = await api.getSession(created.id);
        set((state) => ({
          ...fromTranscript(snapshot.messages, {
            pendingChoices: snapshot.pendingChoices,
            running: snapshot.running,
          }),
          // 快照之后到的事件不能丢：保留更大的 lastSeq
          lastSeq: state.lastSeq,
          revision: snapshot.revision,
          loading: false,
        }));
      } catch (error) {
        const message = error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);
        set({ bootError: message, loading: false, running: false });
      }
    },

    reconcile: async () => {
      const id = get().sessionId;
      if (!id) return;
      if (reconciling) return reconciling;
      reconciling = (async () => {
        try {
          const snapshot = await api.getSession(id);
          set((state) => {
            // 只有 revision 变了才整体重建，避免无谓的重排
            if (snapshot.revision === state.revision && state.items.length > 0) {
              return { running: snapshot.running };
            }
            const rebuilt = fromTranscript(snapshot.messages, {
              pendingChoices: snapshot.pendingChoices,
              running: snapshot.running,
            });
            return {
              ...rebuilt,
              // 选择卡不能被对账降级：重建拿不到题干 / 选项时保留原来那张
              choices: mergeChoiceCards(state.choices, rebuilt.choices),
              // 项目快照的刷新计数不归零：它和 transcript 无关
              projectVersion: state.projectVersion,
              // 导出 job 与 transcript 无关：对账不能把进度冲掉
              exportJob: state.exportJob,
              exportResult: state.exportResult,
              exportError: state.exportError,
              lastSeq: Math.max(state.lastSeq, rebuilt.lastSeq),
              revision: snapshot.revision,
              loading: false,
            };
          });
        } catch (error) {
          set({ toast: error instanceof Error ? error.message : String(error) });
        } finally {
          reconciling = null;
        }
      })();
      return reconciling;
    },

    send: async (text, policy = "followUp") => {
      const id = get().sessionId;
      const trimmed = text.trim();
      if (!id || trimmed.length === 0) return;
      set((state) => appendOptimisticUser(state, trimmed));
      try {
        await api.sendMessage(id, trimmed, policy);
      } catch (error) {
        // 明确被拒（4xx/5xx）：丢弃 + Toast；结果不明（网络层）：标"未确认"，等用户手动重试
        const status = error instanceof ApiError ? error.status : 0;
        if (status === 0) {
          set((state) => markOptimisticFailed(state, trimmed));
          set({ toast: "发送结果未确认，可手动重试" });
        } else {
          set((state) => ({
            ...state,
            items: state.items.filter((item) => !(item.kind === "user" && item.pending && item.text === trimmed)),
          }));
          set({ toast: error instanceof Error ? error.message : "发送失败" });
        }
      }
    },

    abort: async () => {
      const id = get().sessionId;
      if (!id) return;
      try {
        await api.abort(id);
      } catch (error) {
        set({ toast: error instanceof Error ? error.message : "停止失败" });
      }
    },

    answerChoice: async (toolCallId, selectedIds) => {
      const id = get().sessionId;
      if (!id) return;
      set((state) => markChoiceSubmitting(state, toolCallId, selectedIds));
      try {
        await api.answerChoice(id, toolCallId, { selectedIds });
      } catch (error) {
        set((state) => ({
          ...state,
          choices: {
            ...state.choices,
            [toolCallId]: { ...state.choices[toolCallId]!, submitting: false },
          },
        }));
        set({ toast: error instanceof Error ? error.message : "提交选择失败" });
      }
    },

    cancelChoice: async (toolCallId) => {
      const id = get().sessionId;
      if (!id) return;
      set((state) => markChoiceSubmitting(state, toolCallId, [], true));
      try {
        await api.answerChoice(id, toolCallId, { cancel: true });
      } catch (error) {
        set({ toast: error instanceof Error ? error.message : "取消失败" });
      }
    },

    compact: async () => {
      const id = get().sessionId;
      if (!id) return;
      try {
        const result = await api.compact(id);
        set({ toast: result.compacted ? "已压缩对话" : "对话还不需要压缩" });
      } catch (error) {
        set({ toast: error instanceof Error ? error.message : "压缩失败" });
      }
    },

    retryFailed: async (text) => {
      // 手动重试：把失败的这条清掉，再走一遍正常发送（不自动重发）
      set((state) => ({
        ...state,
        items: state.items.filter((item) => !(item.kind === "user" && item.failed && item.text === text)),
      }));
      await get().send(text);
    },

    startExport: async (canvas) => {
      const id = get().sessionId;
      if (!id) return;
      set({ exportJob: { phase: "preflight", done: 0, total: 0, text: "准备导出…" }, exportError: null, exportResult: null });
      try {
        await api.startExport(id, canvas);
      } catch (error) {
        const message = error instanceof Error ? error.message : "导出失败";
        set({ exportJob: null, exportError: message });
        get().showToast(message);
      }
    },

    cancelExport: async () => {
      const id = get().sessionId;
      if (!id) return;
      try {
        await api.cancelExport(id);
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : "取消失败");
      }
    },

    showToast: (text) => {
      set({ toast: text });
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => set({ toast: null }), 2200);
    },

    dispose: () => {
      stream?.close();
      stream = null;
      writeSessionId(null);
      set({ ...initialViewState(), sessionId: null, projectId: null, projectDir: null, loading: true, bootError: null });
    },

    startDraft: () => {
      stream?.close();
      stream = null;
      writeSessionId(null);
      set({ ...initialViewState(), sessionId: null, projectId: null, projectDir: null, loading: false, bootError: null });
    },
  };
});

/* ───────── 对账触发：标签页重新可见 / 网络恢复 ───────── */

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void useSessionStore.getState().reconcile();
  });
  window.addEventListener("online", () => void useSessionStore.getState().reconcile());
}
