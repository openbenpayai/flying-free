/**
 * 预览舞台：浏览器外框 + iframe（页面 / 草稿）或 <video>（成片）。
 * 数据源是项目里真实存在的文件：`index.html` / `index.mp4` / `drafts/<id>.html`。
 * 页面按 1280×720 设计，按容器实际尺寸等比缩放（原型 `fitFrames`）。
 */
import { useEffect, useRef, type JSX } from "react";
import { IconCanvasEmpty } from "../../common/icons.tsx";
import { projectFileUrl } from "../../store/api.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

/** 按 1280×720 等比缩放 iframe，容器尺寸变化时重算。 */
const useFit = (): { viewRef: React.RefObject<HTMLDivElement | null>; scaleRef: React.RefObject<HTMLDivElement | null> } => {
  const viewRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const view = viewRef.current;
    const scale = scaleRef.current;
    if (!view || !scale) return;
    const fit = (): void => {
      const width = view.clientWidth;
      const height = view.clientHeight;
      if (!width || !height) return;
      scale.style.transform = `scale(${Math.min(width / 1280, height / 720)})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(view);
    return () => observer.disconnect();
  }, []);

  return { viewRef, scaleRef };
};

export const PreviewStage = (): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const page = useStudioStore((state) => state.project?.page ?? null);
  const video = useStudioStore((state) => state.project?.video ?? null);
  const loading = useStudioStore((state) => state.loading);

  const canvasMode = useUiStore((state) => state.canvasMode);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const canvas = useUiStore((state) => state.canvas);
  const setCanvas = useUiStore((state) => state.setCanvas);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);
  const showToast = useUiStore((state) => state.showToast);

  const { viewRef, scaleRef } = useFit();

  // 画布目标跟随项目产出：草稿页只在用户显式选它时保留，其余情况跟着成品走
  useEffect(() => {
    if (canvas?.kind === "draft") return;
    const wanted =
      canvasMode === "video" && video
        ? { kind: "video" as const, path: video }
        : page
          ? { kind: "page" as const, path: page }
          : video
            ? { kind: "video" as const, path: video }
            : null;
    if (!wanted) {
      if (canvas !== null) setCanvas(null);
      return;
    }
    // 只有成片没有页面时，自动切到成片
    if (wanted.kind === "video" && canvasMode !== "video") setCanvasMode("video");
    if (canvas?.path !== wanted.path || canvas.kind !== wanted.kind) setCanvas(wanted);
  }, [canvas, canvasMode, page, video, setCanvas, setCanvasMode]);

  const target =
    canvas ??
    (canvasMode === "video" && video
      ? { kind: "video" as const, path: video }
      : page
        ? { kind: "page" as const, path: page }
        : null);
  const isVideo = target?.kind === "video";
  const isEmpty = target === null || projectId === null;
  const src = projectId && target ? projectFileUrl(projectId, target.path) : "";
  const hasPage = page !== null;
  const hasVideo = video !== null;

  const title = isVideo ? "成片播放" : target?.kind === "draft" ? `草稿 ${(target.draftId ?? "").toUpperCase()} 预览` : "页面预览";

  return (
    <>
      <div className="canvas-head">
        <b id="canvasTitle">{isEmpty ? "成品预览" : title}</b>
        <span className="spacer" />
        <div className="seg" id="canvasSeg" hidden={isEmpty || (!hasPage && !hasVideo)}>
          <button
            data-canvas="page"
            disabled={!hasPage}
            className={canvasMode === "page" ? "is-active" : undefined}
            onClick={() => {
              setCanvasMode("page");
              if (page) setCanvas({ kind: "page", path: page });
            }}
          >
            页面
          </button>
          <button
            data-canvas="video"
            disabled={!hasVideo}
            className={canvasMode === "video" ? "is-active" : undefined}
            onClick={() => {
              setCanvasMode("video");
              if (video) setCanvas({ kind: "video", path: video });
            }}
          >
            成片
          </button>
        </div>
      </div>

      <div className="frame" id="previewBox" hidden={isEmpty}>
        <div className="frame-bar">
          <div className="frame-dots">
            <i />
            <i />
            <i />
          </div>
          <div className="frame-url" id="frameUrl">
            {target?.path ?? ""}
          </div>
        </div>
        <div className={`frame-view${isVideo ? "" : " is-page"}`} id="frameView" ref={viewRef}>
          <div className="frame-scale" id="previewScale" ref={scaleRef}>
            {isVideo ? (
              <video id="previewVideo" src={src} controls playsInline preload="metadata" />
            ) : (
              <iframe id="previewFrame" title="页面预览" scrolling="no" src={src} />
            )}
          </div>
        </div>
      </div>

      {/* 还没有作品时的占位 */}
      <div className="frame-empty" id="canvasEmpty" hidden={!isEmpty}>
        <div>
          <IconCanvasEmpty size={26} />
          {loading ? "正在读取项目…" : "成品会出现在这里"}
          <br />
          {loading ? "" : "先在左侧描述想法，生成草稿后即可预览；导出成片后会出现在这里。"}
        </div>
      </div>

      {/* 成片：用 <video> 自带控件定位；这里只提供"改这帧"把问题带进输入框 */}
      <div className="player" id="player" hidden={isEmpty || !isVideo}>
        <span className="player-count" id="playerCount">
          {target?.path ?? ""}
        </span>
        <span className="spacer" />
        <button
          className="btn btn-sm btn-soft"
          id="askFrameBtn"
          onClick={() => {
            setDraftPrompt("关于这一帧：");
            showToast("已填入输入框");
          }}
        >
          改这帧
        </button>
      </div>
    </>
  );
};
