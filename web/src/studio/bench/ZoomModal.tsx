/**
 * 放大预览（原型 `div.modal`）：同一份项目文件，放大到浮层里再看。
 */
import { useEffect, useRef, type JSX } from "react";
import { IconClose } from "../../common/icons.tsx";
import { projectFileUrl } from "../../store/api.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

export const ZoomModal = (): JSX.Element => {
  const open = useUiStore((state) => state.modalOpen);
  const closeModal = useUiStore((state) => state.closeModal);
  const canvasMode = useUiStore((state) => state.canvasMode);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const canvas = useUiStore((state) => state.canvas);
  const setCanvas = useUiStore((state) => state.setCanvas);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);
  const showToast = useUiStore((state) => state.showToast);

  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const page = useStudioStore((state) => state.project?.page ?? null);
  const video = useStudioStore((state) => state.project?.video ?? null);

  const viewRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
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
  }, [open, canvasMode, canvas?.path]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closeModal]);

  const target =
    canvas ??
    (canvasMode === "video" && video
      ? { kind: "video" as const, path: video }
      : page
        ? { kind: "page" as const, path: page }
        : null);
  const isVideo = target?.kind === "video";
  const src = projectId && target ? projectFileUrl(projectId, target.path) : "";

  return (
    <div className={`modal${open ? " is-open" : ""}`} id="modal" role="dialog" aria-modal="true" aria-label="放大预览">
      <div className="modal-backdrop" id="modalBackdrop" onClick={closeModal} />
      <div className="modal-panel">
        <div className="modal-head">
          <b id="modalTitle">{target?.path ?? "放大预览"}</b>
          <span className="spacer" />
          <div className="seg" id="modalSeg">
            <button
              data-canvas="page"
              disabled={!page}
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
              disabled={!video}
              className={canvasMode === "video" ? "is-active" : undefined}
              onClick={() => {
                setCanvasMode("video");
                if (video) setCanvas({ kind: "video", path: video });
              }}
            >
              成片
            </button>
          </div>
          <button className="icon-btn" id="modalClose" aria-label="关闭" onClick={closeModal}>
            <IconClose />
          </button>
        </div>
        <div className="modal-hint">
          网页音频受浏览器自动播放限制，需要在页面上点一下才会出声；要直接有声请播放成片 mp4。
        </div>
        <div className="modal-body">
          <div className="frame">
            <div className="frame-bar">
              <div className="frame-dots">
                <i />
                <i />
                <i />
              </div>
              <div className="frame-url" id="modalUrl">
                {target?.path ?? ""}
              </div>
            </div>
            <div className={`frame-view${isVideo ? "" : " is-page"}`} id="modalFrameView" ref={viewRef}>
              <div className="frame-scale" id="modalScale" ref={scaleRef}>
                {open && target ? (
                  isVideo ? (
                    <video id="modalVideo" src={src} controls playsInline preload="metadata" />
                  ) : (
                    <iframe id="modalFrame" title="放大预览" scrolling="no" src={src} />
                  )
                ) : null}
              </div>
            </div>
          </div>
          <div className="player" id="modalPlayer">
            <span className="player-count" id="modalCount">
              {target?.path ?? ""}
            </span>
            <span className="spacer" />
            <button
              className="btn btn-sm btn-soft"
              id="modalAskBtn"
              onClick={() => {
                setDraftPrompt("关于这一帧：");
                closeModal();
                showToast("已填入输入框");
              }}
            >
              改这帧
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
