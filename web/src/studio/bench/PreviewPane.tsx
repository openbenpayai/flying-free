/**
 * 预览舞台：浏览器外框 + iframe + 逐帧播放器（原型 `div.canvas`）。
 * 草稿按 1280×720 设计，按容器实际尺寸等比缩放（原型 `fitFrames`）。
 */
import { useEffect, useRef, type JSX } from "react";
import { IconCanvasEmpty, IconPause, IconPlay } from "../../common/icons.tsx";
import { demoDrafts, videoFrameHtml } from "../../data/demo.ts";
import { FRAMES, useUiStore } from "../../store/uiStore.ts";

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
  const demoState = useUiStore((state) => state.demoState);
  const canvasMode = useUiStore((state) => state.canvasMode);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const previewDraft = useUiStore((state) => state.previewDraft);
  const picked = useUiStore((state) => state.picked);
  const frameIndex = useUiStore((state) => state.frameIndex);
  const setFrame = useUiStore((state) => state.setFrame);
  const playing = useUiStore((state) => state.playing);
  const togglePlay = useUiStore((state) => state.togglePlay);
  const stopPlay = useUiStore((state) => state.stopPlay);
  const tickPlay = useUiStore((state) => state.tickPlay);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);
  const showToast = useUiStore((state) => state.showToast);

  const { viewRef, scaleRef } = useFit();

  // 播放：900ms 一帧（原型 `startPlay`）
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(tickPlay, 900);
    return () => clearInterval(timer);
  }, [playing, tickPlay]);

  const isEmpty = demoState === "empty";
  const isVideo = canvasMode === "video";
  const draft = demoDrafts[previewDraft] ?? demoDrafts.a ?? "";
  const srcDoc = isVideo ? videoFrameHtml() : draft;

  const title = isVideo ? "成片播放" : picked === null || picked === "a" ? "页面预览" : `草稿 ${picked.toUpperCase()} 预览`;
  const url = isVideo ? "index.mp4" : picked === null || picked === "a" ? "index.html" : `drafts/${previewDraft}.html`;

  const askAboutFrame = (): void => {
    const text = `关于第 ${frameIndex + 1} 帧：`;
    setDraftPrompt(text);
    showToast("已填入输入框");
  };

  return (
    <>
      <div className="canvas-head">
        <b id="canvasTitle">{isEmpty ? "成品预览" : title}</b>
        <span className="spacer" />
        <div className="seg" id="canvasSeg" hidden={isEmpty}>
          <button data-canvas="page" className={canvasMode === "page" ? "is-active" : undefined} onClick={() => setCanvasMode("page")}>
            页面
          </button>
          <button data-canvas="video" className={canvasMode === "video" ? "is-active" : undefined} onClick={() => setCanvasMode("video")}>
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
            {url}
          </div>
        </div>
        <div className={`frame-view${isVideo ? "" : " is-page"}`} id="frameView" ref={viewRef}>
          <div className="frame-scale" id="previewScale" ref={scaleRef}>
            <iframe id="previewFrame" title="页面预览" scrolling="no" srcDoc={srcDoc} />
          </div>
        </div>
      </div>

      {/* 首屏：还没有作品时的占位 */}
      <div className="frame-empty" id="canvasEmpty" hidden={!isEmpty}>
        <div>
          <IconCanvasEmpty size={26} />
          成品会出现在这里
          <br />
          先在左侧描述想法，生成草稿后即可预览、逐帧检查并导出成片。
        </div>
      </div>

      <div className="player" id="player" hidden={isEmpty}>
        <button
          className="player-btn is-play"
          id="playBtn"
          title="播放 / 暂停"
          aria-label="播放或暂停"
          onClick={togglePlay}
        >
          {playing ? <IconPause size={13} /> : <IconPlay size={13} />}
        </button>
        <div className="player-track" id="playerTrack">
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
        <span className="player-count" id="playerCount">
          帧 {frameIndex + 1} / {FRAMES}
        </span>
        <button className="btn btn-sm btn-soft" id="askFrameBtn" onClick={askAboutFrame}>
          改这帧
        </button>
      </div>
    </>
  );
};
