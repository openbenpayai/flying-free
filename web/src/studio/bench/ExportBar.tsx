/**
 * 导出卡：headless Chrome 逐帧渲染 index.html + ffmpeg 编码（`render/export.ts`）。
 * 进度来自 `export_progress` 事件；完成后项目快照会刷新（`project_changed`），给出下载入口。
 * 画幅默认跟着项目走（建项目时随模板定下的那个），用户手动选过就按手动选的。
 */
import { useEffect, useState, type JSX } from "react";
import { IconDownload } from "../../common/icons.tsx";
import { projectFileUrl } from "../../store/api.ts";
import { isCanvasRatio, type CanvasRatio } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";

/** 画幅：`w` / `h` 是按钮里那个比例小方框的像素尺寸（长边 14）。 */
const CANVASES = [
  { value: "16:9", label: "16:9 横屏", w: 14, h: 8 },
  { value: "9:16", label: "9:16 竖屏", w: 8, h: 14 },
  { value: "1:1", label: "1:1 方形", w: 11, h: 11 },
  { value: "4:5", label: "4:5 竖版", w: 10, h: 12.5 },
] as const;

const formatBytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const ExportBar = ({ hidden = false }: { hidden?: boolean }): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const video = useStudioStore((state) => state.project?.video ?? null);
  const page = useStudioStore((state) => state.project?.page ?? null);
  const stage = useStudioStore((state) => state.project?.workflow.stage ?? null);
  const projectCanvas = useStudioStore((state) => state.project?.project.canvas ?? null);
  const sessionId = useSessionStore((state) => state.sessionId);
  const job = useSessionStore((state) => state.exportJob);
  const result = useSessionStore((state) => state.exportResult);
  const error = useSessionStore((state) => state.exportError);
  const startExport = useSessionStore((state) => state.startExport);
  const cancelExport = useSessionStore((state) => state.cancelExport);
  // 导出依赖（ffmpeg / ffprobe / Chrome）由服务端启动时自检；`null` = 还没拿到 bootstrap，不当作缺失
  const render = useStudioStore((state) => state.render);
  const missing = render?.missing ?? [];
  const depsOk = render === null || render.ok;

  /** 用户手动选过的画幅（`null` = 还没选，用项目自己的） */
  const [picked, setPicked] = useState<CanvasRatio | null>(null);
  // 换项目时回到新项目自己的画幅：上一个项目里手动选的画幅不该带过来
  useEffect(() => setPicked(null), [projectId]);
  const canvas: CanvasRatio = picked ?? (isCanvasRatio(projectCanvas) ? projectCanvas : "16:9");
  const exporting = job !== null;
  // 状态机只在「生成 / 修改」阶段放行导出；这里提前禁用并说明原因
  const stageOk = stage === "generate" || stage === "revise";
  const canExport = Boolean(sessionId && page && stageOk && !exporting && depsOk);
  const hint = !page
    ? "先生成 index.html"
    : !stageOk
      ? "先确认需求、选定方向，进入「生成」或「预览」阶段后再导出"
      : !depsOk
        ? `导出成片需要本机装好 ${missing.map((item) => item.name).join("、")}。${missing[0]?.hint ?? ""}`
        : undefined;

  const meta = exporting
    ? job.text
    : video
      ? "index.mp4 已生成"
      : page
        ? "可以导出"
        : "还没有页面";

  return (
    <div className="export-card" id="exportCard" hidden={hidden}>
      <div className="export-row" id="exportRow">
        <b>导出成片</b>
        <span className="spacer" />
        <span className="export-meta" id="exportMeta">
          {meta}
        </span>
      </div>

      {video && projectId && !exporting ? (
        <a
          className="btn btn-primary btn-lg"
          id="exportDownload"
          style={{ width: "100%" }}
          href={projectFileUrl(projectId, video, true)}
          download="index.mp4"
        >
          <IconDownload size={14} />
          下载 index.mp4
        </a>
      ) : null}

      <div id="exportIdle">
        <div className="export-canvas" id="exportCanvas" role="radiogroup" aria-label="画幅">
          <span className="export-canvas-label">画幅</span>
          <div className="seg">
            {CANVASES.map((item) => (
              <button
                key={item.value}
                type="button"
                role="radio"
                aria-checked={canvas === item.value}
                aria-label={item.label}
                title={item.label}
                data-canvas-ratio={item.value}
                className={canvas === item.value ? "is-active" : undefined}
                disabled={exporting}
                onClick={() => setPicked(item.value)}
              >
                <span className="ratio-box">
                  <i style={{ width: item.w, height: item.h }} />
                </span>
                {item.value}
              </button>
            ))}
          </div>
        </div>

        {exporting ? (
          <>
            <progress
              className="progress"
              id="exportProgress"
              value={job.total > 0 ? job.done : undefined}
              max={job.total > 0 ? job.total : undefined}
            />
            <button className="btn btn-soft btn-lg" id="exportCancel" style={{ width: "100%" }} onClick={() => void cancelExport()}>
              取消导出
            </button>
          </>
        ) : (
          <button
            className="btn btn-soft btn-lg"
            id="exportBtn"
            style={{ width: "100%" }}
            disabled={!canExport}
            title={hint}
            onClick={() => void startExport(canvas)}
          >
            导出成片
          </button>
        )}

        {hint && !exporting ? <p className="export-note">{hint}</p> : null}
        {error ? (
          <p className="export-note" id="exportError">
            {error}
          </p>
        ) : null}
        {result && !exporting ? (
          <p className="export-note" id="exportSpec">
            {`${result.width}×${result.height} · ${(result.durationMs / 1000).toFixed(1)} 秒 · ${result.totalFrames} 帧 · ${formatBytes(result.bytes)}`}
            {result.warnings.length > 0 ? `。注意：${result.warnings.join("；")}` : ""}
          </p>
        ) : null}
      </div>
    </div>
  );
};
