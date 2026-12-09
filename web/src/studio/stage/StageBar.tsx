/**
 * 中栏头部：项目名 · 运行状态 · 阶段条（原型 `div.work-head`）。
 *
 * 阶段条在原型里可点（点了切右侧页签），按"以原型为准"保留。
 * 运行状态 / 停止按钮接真实会话；阶段本身还没有状态机（`stage_changed` 事件未接），
 * 演示状态下用 `DEMO_STATE_CONFIG` 的阶段。
 */
import { useEffect, useState, type JSX } from "react";
import { IconPencil, IconStepCheck } from "../../common/icons.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import { STAGES } from "../../store/protocol.ts";
import { DEMO_STATE_CONFIG, useUiStore } from "../../store/uiStore.ts";

const elapsed = (startedAt: number | null, now: number): string => {
  if (startedAt === null) return "0s";
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export const StageBar = (): JSX.Element => {
  const title = useUiStore((state) => state.title);
  const renameTitle = useUiStore((state) => state.renameTitle);
  const demoState = useUiStore((state) => state.demoState);
  const setTab = useUiStore((state) => state.setTab);
  const showToast = useUiStore((state) => state.showToast);

  const running = useSessionStore((state) => state.running);
  const runStartedAt = useSessionStore((state) => state.runStartedAt);
  const connection = useSessionStore((state) => state.connection);
  const stage = useSessionStore((state) => state.stage);
  const abort = useSessionStore((state) => state.abort);
  const bootError = useSessionStore((state) => state.bootError);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  // 真实会话有阶段就用真实的，否则退回演示状态里的阶段
  const liveStage = stage === undefined ? -1 : STAGES.findIndex((candidate) => candidate.key === stage);
  const current = liveStage >= 0 ? liveStage : DEMO_STATE_CONFIG[demoState].stage;
  const demo = DEMO_STATE_CONFIG[demoState];

  // 真实会话在跑 / 有挂起的选择时，状态以会话为准；否则跟随演示状态（原型 STATE 表）
  const pendingChoice = useSessionStore((state) => Object.values(state.choices).some((card) => !card.resolved));
  const status = running
    ? { kind: "running" as const, text: `正在生成 · ${elapsed(runStartedAt, now)}` }
    : pendingChoice
      ? { kind: "waiting" as const, text: "等待选择" }
      : bootError
        ? { kind: "warn" as const, text: "未连接后端" }
        : connection === "reconnecting"
          ? { kind: "warn" as const, text: "重连中…" }
          : { kind: demo.status === "running" ? ("running" as const) : demo.status === "waiting" ? ("waiting" as const) : ("idle" as const), text: demo.statusText };

  const meta = running ? "正在生成" : bootError ? "演示模式" : demo.meta;

  return (
    <div className="work-head">
      <div className="work-head-top">
        <div className="work-title">
          <button
            className="title-btn"
            id="titleBtn"
            title="重命名项目"
            onClick={() => {
              const next = window.prompt("重命名项目", title);
              if (next && next.trim()) {
                renameTitle(next.trim());
                showToast("已重命名");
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
        </div>
        <div className="work-meta">
          <span id="metaState">{meta}</span>
          <span className="dot" />
          <span id="metaTime">刚刚</span>
        </div>
      </div>

      <ol className="stepper" id="stepper" aria-label="创作阶段">
        {STAGES.map((item, index) => {
          const state = index === current ? "current" : index < current ? "done" : "pending";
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
