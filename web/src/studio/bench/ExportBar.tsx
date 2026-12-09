/**
 * 导出卡（原型 `div.export-card`）：按钮 → 进度条 + 阶段文字 → 完成。
 * 后端还没有导出接口（front-design-v0 §6 `export_*` 事件），这里是原型演示；
 * 取消按钮按文档 §9「新增取消」预留，接上真实导出后启用。
 */
import { useEffect, type JSX } from "react";
import { IconCheck, IconDownload } from "../../common/icons.tsx";
import { exportPhases } from "../../data/demo.ts";
import { useUiStore } from "../../store/uiStore.ts";

const STEPS = ["截帧", "合成", "编码", "完成"];

export const ExportBar = ({ hidden = false }: { hidden?: boolean }): JSX.Element => {
  const phase = useUiStore((state) => state.exportPhase);
  const progress = useUiStore((state) => state.exportProgress);
  const startExport = useUiStore((state) => state.startExport);
  const tickExport = useUiStore((state) => state.tickExport);
  const resetExport = useUiStore((state) => state.resetExport);
  const showToast = useUiStore((state) => state.showToast);

  useEffect(() => {
    if (phase !== "busy") return;
    const timer = setInterval(tickExport, 140);
    return () => clearInterval(timer);
  }, [phase, tickExport]);

  let current = exportPhases[0]!;
  for (const candidate of exportPhases) {
    if (progress >= candidate.at) current = candidate;
  }

  return (
    <div className="export-card" id="exportCard" hidden={hidden}>
      <div className="export-row" id="exportRow">
        <b>导出成片</b>
        <span className="spacer" />
        <span className="export-meta" id="exportMeta">
          1280×720 · 30fps · 6s
        </span>
      </div>

      {phase === "idle" ? (
        <div id="exportIdle">
          <button className="btn btn-primary btn-lg" id="exportBtn" style={{ width: "100%" }} onClick={startExport}>
            <IconDownload size={14} />
            导出视频
          </button>
        </div>
      ) : null}

      {phase === "busy" ? (
        <div id="exportBusy">
          <div className="progress">
            <i id="exportBar" style={{ width: `${progress}%` }} />
          </div>
          <div className="export-steps" id="exportSteps">
            {STEPS.map((label, index) => (
              <span
                key={label}
                className={index < current.step ? "is-done" : index === current.step ? "is-current" : undefined}
              >
                {label}
              </span>
            ))}
          </div>
          <div className="export-meta" id="exportPhase">
            {current.label} · {progress}%
          </div>
        </div>
      ) : null}

      {phase === "done" ? (
        <div id="exportDone">
          <button
            className="btn btn-soft btn-lg"
            id="exportAgainBtn"
            style={{ width: "100%" }}
            onClick={() => {
              resetExport();
              showToast("已切回页面预览");
            }}
          >
            <IconCheck size={14} />
            导出完成 · index.mp4
          </button>
        </div>
      ) : null}
    </div>
  );
};
