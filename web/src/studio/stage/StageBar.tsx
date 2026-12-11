/**
 * 中栏头部：项目名 · 运行状态 · 阶段条（原型 `div.work-head`）。
 *
 * 阶段来自项目快照里的 `workflow`（权威是服务端状态机，见 docs/workflow-design.md），
 * 运行状态来自会话（`running` / 挂起的选择 / 连接状态）。
 * 阶段停点上的"确认需求 / 选定方向 / 再来一批 / 导出"不在这里放按钮：
 * 由 agent 在停点调用 `ask_choice`，用户在对话流的选择卡里选（选项带 action 时服务端自动推进阶段）。
 */
import { useEffect, useState, type JSX } from "react";
import { IconPencil, IconStepCheck } from "../../common/icons.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import { STAGES, type StageKey } from "../../store/protocol.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_COMPLETED: StageKey[] = [];

const elapsed = (startedAt: number | null, now: number): string => {
  if (startedAt === null) return "0s";
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const relativeTime = (timestamp: number, now: number): string => {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return `${Math.floor(seconds / 86400)} 天前`;
};

export const StageBar = (): JSX.Element => {
  const project = useStudioStore((state) => state.project?.project ?? null);
  const workflow = useStudioStore((state) => state.project?.workflow ?? null);
  const renameProject = useStudioStore((state) => state.renameProject);
  const showToast = useStudioStore((state) => state.showToast);
  const loading = useStudioStore((state) => state.loading);
  const error = useStudioStore((state) => state.error);
  const setTab = useUiStore((state) => state.setTab);

  const running = useSessionStore((state) => state.running);
  const runStartedAt = useSessionStore((state) => state.runStartedAt);
  const connection = useSessionStore((state) => state.connection);
  const abort = useSessionStore((state) => state.abort);
  const bootError = useSessionStore((state) => state.bootError);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const current = workflow ? STAGES.findIndex((candidate) => candidate.key === workflow.stage) : -1;
  const completed = workflow?.completed ?? NO_COMPLETED;

  const pendingChoice = useSessionStore((state) => Object.values(state.choices).some((card) => !card.resolved));
  const status = running
    ? { kind: "running" as const, text: `正在生成 · ${elapsed(runStartedAt, now)}` }
    : pendingChoice
      ? { kind: "waiting" as const, text: "等待选择" }
      : bootError
        ? { kind: "warn" as const, text: "未连接后端" }
        : connection === "reconnecting"
          ? { kind: "warn" as const, text: "重连中…" }
          : error
            ? { kind: "warn" as const, text: "读取项目失败" }
            : { kind: "idle" as const, text: loading ? "正在读取…" : project ? "就绪" : "未选择项目" };

  const title = project?.title ?? "未命名项目";
  const meta = project
    ? running
      ? "正在生成"
      : relativeTime(project.updatedAt, now)
    : error
      ? "读取失败"
      : loading
        ? "正在读取…"
        : "还没有项目";

  return (
    <div className="work-head">
      <div className="work-head-top">
        <div className="work-title">
          <button
            className="title-btn"
            id="titleBtn"
            title="重命名项目"
            disabled={!project}
            onClick={() => {
              const next = window.prompt("重命名项目", title);
              if (next && next.trim() && project) {
                void renameProject(project.id, next.trim())
                  .then(() => showToast("已重命名"))
                  .catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "重命名失败"));
              }
            }}
          >
            <span id="titleText">{title}</span>
            <IconPencil size={13} />
          </button>
          <span
            className={`status-pill${status.kind === "running" ? " is-running" : ""}${status.kind === "waiting" || status.kind === "warn" ? " is-warn" : ""}`}
            id="statusPill"
          >
            <i />
            <span id="statusText">{status.text}</span>
          </span>
          {running ? (
            <button className="btn btn-sm" id="headStopBtn" onClick={() => void abort()}>
              停止
            </button>
          ) : null}
        </div>
        <div className="work-meta">
          <span id="metaState">{meta}</span>
        </div>
      </div>

      <ol className="stepper" id="stepper" aria-label="创作阶段">
        {STAGES.map((item, index) => {
          const state =
            index === current ? "current" : index < current || completed.includes(item.key) ? "done" : "pending";
          return (
            <li key={item.key}>
              <button
                className={`step is-${state}`}
                data-stage={item.key}
                data-tab={item.tab}
                title="回看这一阶段"
                onClick={() => {
                  setTab(item.tab);
                  // 点到还没有产出的阶段时，用提示说明
                  if (index > current) showToast("这一阶段还没开始");
                }}
              >
                <span className="step-dot">{state === "done" ? <IconStepCheck size={11} /> : index + 1}</span>
                <span className="step-label">{item.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
