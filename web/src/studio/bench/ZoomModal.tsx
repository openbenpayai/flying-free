/**
 * 放大预览（原型 `div.modal`）：同一套舞台 + 播放器，浮层里再放一份。
 */
import { useEffect, useRef, type JSX } from "react";
import { IconClose, IconPause, IconPlay } from "../../common/icons.tsx";
import { demoDrafts, videoFrameHtml } from "../../data/demo.ts";
import { FRAMES, useUiStore } from "../../store/uiStore.ts";

export const ZoomModal = (): JSX.Element => {
  const open = useUiStore((state) => state.modalOpen);
  const closeModal = useUiStore((state) => state.closeModal);
  const canvasMode = useUiStore((state) => state.canvasMode);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const previewDraft = useUiStore((state) => state.previewDraft);
  const frameIndex = useUiStore((state) => state.frameIndex);
  const setFrame = useUiStore((state) => state.setFrame);
  const playing = useUiStore((state) => state.playing);
  const togglePlay = useUiStore((state) => state.togglePlay);
  const stopPlay = useUiStore((state) => state.stopPlay);
  const tickPlay = useUiStore((state) => state.tickPlay);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);
  const showToast = useUiStore((state) => state.showToast);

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
  }, [open, canvasMode, previewDraft]);

  useEffect(() => {
    if (!playing || !open) return;
    const timer = setInterval(tickPlay, 900);
    return () => clearInterval(timer);
  }, [playing, open, tickPlay]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closeModal]);

  const isVideo = canvasMode === "video";
  const srcDoc = isVideo ? videoFrameHtml() : (demoDrafts[previewDraft] ?? demoDrafts.a ?? "");
  const title = isVideo ? "index.mp4" : "index.html";

  const askAboutFrame = (): void => {
    setDraftPrompt(`关于第 ${frameIndex + 1} 帧：`);
    closeModal();
    showToast("已填入输入框");
  };

  return (
    <div className={`modal${open ? " is-open" : ""}`} id="modal" role="dialog" aria-modal="true" aria-label="放大预览">
      <div className="modal-backdrop" id="modalBackdrop" onClick={closeModal} />
      <div className="modal-panel">
        <div className="modal-head">
          <b id="modalTitle">{title}</b>
          <span className="spacer" />
          <div className="seg" id="modalSeg">
            <button data-canvas="page" className={canvasMode === "page" ? "is-active" : undefined} onClick={() => setCanvasMode("page")}>
              页面
            </button>
            <button data-canvas="video" className={canvasMode === "video" ? "is-active" : undefined} onClick={() => setCanvasMode("video")}>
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
                {title}
              </div>
            </div>
            <div className={`frame-view${isVideo ? "" : " is-page"}`} id="modalFrameView" ref={viewRef}>
              <div className="frame-scale" id="modalScale" ref={scaleRef}>
                {open ? <iframe id="modalFrame" title="放大预览" scrolling="no" srcDoc={srcDoc} /> : null}
              </div>
            </div>
          </div>
          <div className="player" id="modalPlayer">
            <button className="player-btn is-play" id="modalPlayBtn" aria-label="播放或暂停" onClick={togglePlay}>
              {playing ? <IconPause size={13} /> : <IconPlay size={13} />}
            </button>
            <div className="player-track" id="modalTrack">
              {Array.from({ length: FRAMES }, (_, index) => (
                <button
                  key={index}
                  className={`player-tick${index <= frameIndex ? " is-current" : ""}`}
                  data-frame={index}
                  title={`第 ${index + 1} 帧`}
                  aria-label={`第 ${index + 1} 帧`}
                  onClick={() => {
                    stopPlay();
                    setFrame(index);
                  }}
                />
              ))}
            </div>
            <span className="player-count" id="modalCount">
              帧 {frameIndex + 1} / {FRAMES}
            </span>
            <button className="btn btn-sm btn-soft" id="modalAskBtn" onClick={askAboutFrame}>
              改这帧
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
