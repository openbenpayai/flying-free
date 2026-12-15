/**
 * 放大预览（原型 `div.modal`）：同一份项目文件，放大到浮层里再看。
 */
import { useEffect, useRef, type JSX } from "react";
import { canvasSizeOf, frameVars } from "../../common/canvas.ts";
import { IconClose } from "../../common/icons.tsx";
import { fileStampOf, previewFileUrl, projectFileUrl } from "../../store/api.ts";
import type { ProjectFile } from "../../store/protocol.ts";

/** 没有快照时的空列表：稳定的引用，别在 selector 里 `?? []`。 */
const EMPTY_FILES: ProjectFile[] = [];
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
  const pageVersion = useStudioStore((state) => state.project?.pageVersion ?? null);
  const videoVersion = useStudioStore((state) => state.project?.videoVersion ?? null);
  const previewBase = useStudioStore((state) => state.project?.previewBase ?? null);
  // 选择器必须返回稳定引用：每次新建数组会让 useSyncExternalStore 反复重渲染
  const files = useStudioStore((state) => state.project?.files) ?? EMPTY_FILES;
  // 画幅跟着项目走：卡片贴着这个比例的画面留白边，页面按它的设计稿尺寸缩放
  const size = canvasSizeOf(useStudioStore((state) => state.project?.project.canvas ?? null));

  const stageRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);

  // 外框卡片贴着项目画幅的画面走（宽度由可用空间算），画面区不留白边；再按卡片宽度等比缩放设计稿
  useEffect(() => {
    if (!open) return;
    const stage = stageRef.current;
    const card = cardRef.current;
    const bar = barRef.current;
    const view = viewRef.current;
    const scale = scaleRef.current;
    if (!stage || !card || !bar || !view || !scale) return;
    const fit = (): void => {
      const availableWidth = stage.clientWidth;
      // 卡片 = 外框条 + 画面 + 上下边框；画面区要正好 16:9
      const availableHeight = stage.clientHeight - bar.offsetHeight - 2;
      if (!availableWidth || availableHeight <= 0) return;
      card.style.width = `${Math.floor(Math.min(availableWidth, (availableHeight * size.width) / size.height))}px`;
      const width = view.clientWidth;
      const height = view.clientHeight;
      if (!width || !height) return;
      scale.style.transform = `scale(${Math.min(width / size.width, height / size.height)})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [open, canvasMode, canvas?.path, size.width, size.height]);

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
  // 和主画布同一套版本戳：文件改过，放大视图也跟着换内容
  const version =
    isVideo ? videoVersion : target?.kind === "draft" ? fileStampOf(files, target.path) : pageVersion;
  const src =
    projectId && target
      ? previewBase
        ? previewFileUrl(previewBase, target.path, version)
        : projectFileUrl(projectId, target.path, false, version)
      : "";

  return (
    <div className={`modal${open ? " is-open" : ""}`} id="modal" role="dialog" aria-modal="true" aria-label="放大预览">
      <div className="modal-backdrop" id="modalBackdrop" onClick={closeModal} />
      <div className="modal-panel">
        <div className="modal-head">
          <b id="modalTitle">{target?.path ?? "放大预览"}</b>
          <span className="spacer" />
          <div className="seg" id="modalSeg">
            <span className="seg-item" title={page ? undefined : "还没有页面"}>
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
            </span>
            <span className="seg-item" title={video ? undefined : "还没有成片，先在画布下方导出"}>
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
            </span>
          </div>
          <button className="icon-btn" id="modalClose" aria-label="关闭" onClick={closeModal}>
            <IconClose />
          </button>
        </div>
        <div className="modal-hint">
          网页音频受浏览器自动播放限制，需要在页面上点一下才会出声；要直接有声请播放成片 mp4。
        </div>
        <div className="modal-body">
          <div className="modal-stage" id="modalStage" ref={stageRef}>
            <div className="frame" id="modalCard" ref={cardRef} style={frameVars(size)}>
              <div className="frame-bar" ref={barRef}>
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
