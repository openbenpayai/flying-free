/**
 * 中央画布（作品预览、播放与交付）。
 *
 * 布局：标题 + 交付操作（下载 HTML / 导出 MP4 / 文件）+ 规格下拉（比例 × 分辨率）
 * + 点阵背景上按所选规格居中的预览舞台；简介 / 刷新 / 全屏浮在预览区右上角；
 * 画布底部是作品播放器（时间线控制 / 分页翻页 / 自由交互重置 + 分镜条）。
 *
 * 播放：
 * - HTML 预览：页面运行时通过 postMessage 上报播放协议（mode / durationMs / scenes / capabilities），
 *   Viewer 统一管理播放时钟并按帧发送 seek；分页模式发送 goToScene；自由交互模式不驱动时钟。
 * - MP4 成片：使用同一套控制栏与章节（页面协议里的 scenes），驱动原生 video 元素。
 *
 * 尺寸规则：
 * - 页面 / 草稿默认按舞台尺寸 × 最高 2 倍 DPR 生成快速预览（长边不超过 1920px），需要像素级检查时可切到
 *   「原尺寸」按目标规格真实像素渲染；导出始终使用所选目标规格，不受预览模式影响；
 * - 成片按实际宽高显示（匹配当前规格的成片就是该规格尺寸），竖屏就居中显示竖屏。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from "react";
import {
  IconCanvasEmpty,
  IconColumns,
  IconExpand,
  IconRefresh,
} from "../common/icons.tsx";
import { downloadUrl, fileUrl, requestExport } from "./api.ts";
import { frameInfoText } from "./frame-info.ts";
import { stampOfPath } from "./format.ts";
import { PlayerControls } from "./PlayerControls.tsx";
import {
  EMPTY_PROTOCOL,
  clampMs,
  parsePlayerProtocol,
  sameProtocol,
  sceneIndexAt,
  videoScenesOf,
  type PlayerProtocol,
} from "./player.ts";
import {
  RATIOS,
  RATIO_LABELS,
  RESOLUTIONS,
  RESOLUTION_LABELS,
  isRatio,
  isResolution,
  type Ratio,
  type Resolution,
  type ViewerSpec,
} from "./specs.ts";
import type { ViewerDraft, ViewerSize, ViewerState } from "./types.ts";

export type ViewMode = "auto" | "page" | "video" | "draft";

export type ActiveView =
  | { kind: "video"; mp4?: string; version?: string | null }
  | { kind: "page" }
  | { kind: "draft"; draft: ViewerDraft };

export interface PreviewCanvasProps {
  projectId: string;
  state: ViewerState | null;
  loading: boolean;
  /** 根页面且一个项目都没有：显示引导文案 */
  rootEmpty?: boolean;
  view: ActiveView | null;
  mode: ViewMode;
  spec: ViewerSpec;
  onSelectSpec: (spec: { ratio: Ratio; resolution: Resolution }) => void;
  onSelectMode: (mode: "page" | "video") => void;
  onPreviewDraft: (draftId: string) => void;
  onBackToWork: () => void;
  onOpenFiles: () => void;
  filesOpen: boolean;
}

const viewSizeOf = (state: ViewerState, view: ActiveView | null, spec: ViewerSpec): ViewerSize => {
  if (view?.kind === "video") {
    if (view.mp4 !== undefined) {
      const exported = (state.exports ?? []).find((item) => item.mp4 === view.mp4);
      if (exported) return { width: exported.width, height: exported.height };
    }
    return state.videoSize ?? { width: state.width, height: state.height };
  }
  return { width: spec.width, height: spec.height };
};

/** 测量舞台可用区域，按作品宽高比算出居中的实际像素尺寸（不拉伸、不留黑边）。 */
const useFittedStage = (
  innerRef: React.RefObject<HTMLDivElement | null>,
  size: ViewerSize | null,
): { width: number; height: number } => {
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = innerRef.current;
    if (!element) return;
    const measure = (): void => setAvailable({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [innerRef]);

  if (!size || size.width <= 0 || size.height <= 0 || available.width <= 0 || available.height <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(available.width / size.width, available.height / size.height);
  return {
    width: Math.max(1, Math.floor(size.width * scale)),
    height: Math.max(1, Math.floor(size.height * scale)),
  };
};

const fastPreviewSize = (target: ViewerSize, fitted: ViewerSize): ViewerSize => {
  if (target.width <= 0 || target.height <= 0) return target;
  const pixelRatio =
    typeof window === "undefined" ? 1 : Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1));
  let scale = Math.min(1, 1920 / Math.max(target.width, target.height));
  if (fitted.width > 0 && fitted.height > 0) {
    scale = Math.min(
      scale,
      (fitted.width * pixelRatio) / target.width,
      (fitted.height * pixelRatio) / target.height,
    );
  }
  if (scale >= 1) return target;
  return {
    width: Math.max(1, Math.round(target.width * scale)),
    height: Math.max(1, Math.round(target.height * scale)),
  };
};

const DraftCompare = ({
  state,
  projectId,
  activeDraftId,
  size,
  onPreviewDraft,
  onClose,
}: {
  state: ViewerState;
  projectId: string;
  activeDraftId: string | null;
  size: ViewerSize;
  onPreviewDraft: (draftId: string) => void;
  onClose: () => void;
}): JSX.Element => {
  return (
    <div className="v-compare-wrap">
      <div className="v-compare-head">
        <b>方案对比</b>
        <span className="v-muted">{state.drafts.length} 个方向 · 点击卡片切到画布预览</span>
        <span className="spacer" />
        <button type="button" className="v-link-btn" onClick={onClose}>
          收起对比
        </button>
      </div>
      <div className="v-compare">
        {state.drafts.map((draft, index) => {
          const letter = /^[a-z]$/i.test(draft.id) ? draft.id.toUpperCase() : String.fromCharCode(65 + (index % 26));
          const active = draft.id === activeDraftId;
          const stamp = stampOfPath(state.files, draft.file);
          return (
            <button
              type="button"
              key={draft.id}
              className={`v-draft${active ? " is-active" : ""}`}
              data-draft={draft.id}
              onClick={() => onPreviewDraft(draft.id)}
            >
              <span
                className="v-draft-shot"
                style={{ aspectRatio: `${size.width} / ${size.height}` }}
              >
                <iframe
                  title={draft.name}
                  tabIndex={-1}
                  scrolling="no"
                  src={fileUrl(projectId, draft.file, stamp)}
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                />
              </span>
              <span className="v-draft-body">
                <span className="v-draft-title">
                  <span className="v-draft-letter">{letter}</span>
                  <b>{draft.name}</b>
                  {draft.recommended ? <span className="v-badge is-recommend">推荐</span> : null}
                  {draft.selected ? <span className="v-badge is-selected">已选择</span> : null}
                  {active ? <span className="v-badge is-preview">预览中</span> : null}
                </span>
                {draft.description ? <span className="v-draft-desc">{draft.description}</span> : null}
                {draft.recommendReason ? <span className="v-draft-desc">推荐：{draft.recommendReason}</span> : null}
                {draft.highlights
                  ? Object.entries(draft.highlights).map(([key, value]) => (
                      <span className="v-draft-hl" key={key}>
                        <span>{key}</span>
                        <span>{value}</span>
                      </span>
                    ))
                  : null}
                {draft.tags && draft.tags.length > 0 ? (
                  <span className="v-tags">
                    {draft.tags.map((tag) => (
                      <span className="v-tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const PreviewCanvas = ({
  projectId,
  state,
  loading,
  rootEmpty = false,
  view,
  spec,
  onSelectSpec,
  onSelectMode,
  onPreviewDraft,
  onBackToWork,
  onOpenFiles,
  filesOpen,
}: PreviewCanvasProps): JSX.Element => {
  const [reloadTick, setReloadTick] = useState(0);
  const [briefOpen, setBriefOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"fast" | "original">("fast");
  const [pendingExport, setPendingExport] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const probeRef = useRef<HTMLIFrameElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  /* ───────── 作品播放器状态（时间轴 / 分页 / 自由交互）───────── */
  const [protocolEntry, setProtocolEntry] = useState<{ key: string; protocol: PlayerProtocol } | null>(null);
  const [timeMs, setTimeMs] = useState(0);
  const timeRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const rateRef = useRef(1);
  const [loop, setLoop] = useState(false);
  const loopRef = useRef(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(100);
  const [scenesOpen, setScenesOpen] = useState(true);
  const [htmlMode, setHtmlMode] = useState<"demo" | "interactive">("demo");
  const [pageIndex, setPageIndex] = useState(0);
  const [videoDurationMs, setVideoDurationMs] = useState(0);
  const [copyNote, setCopyNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const autoPlayedRef = useRef(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const isPageView = view?.kind === "page" || view?.kind === "draft";
  const isVideoView = view?.kind === "video";
  const pageKey = state?.pageVersion ? `page:${state.pageVersion}` : "";
  const draftKey = view?.kind === "draft" ? `draft:${view.draft.id}` : "";
  const activeProtocolKey = isPageView ? (view?.kind === "draft" ? draftKey : pageKey) : pageKey;
  const activeProtocol =
    protocolEntry !== null && protocolEntry.key === activeProtocolKey ? protocolEntry.protocol : null;
  const pageProtocol = protocolEntry !== null && protocolEntry.key === pageKey ? protocolEntry.protocol : null;
  const activeKeyRef = useRef(activeProtocolKey);
  const pageKeyRef = useRef(pageKey);
  const mediaKey = !view || !state
    ? ""
    : view.kind === "video"
      ? `video|${view.mp4 ?? state.video ?? ""}|${view.version ?? ""}|${reloadTick}`
      : view.kind === "draft"
        ? `draft|${view.draft.id}|${reloadTick}`
        : `page|${state.pageVersion ?? ""}|${reloadTick}`;

  useEffect(() => {
    activeKeyRef.current = activeProtocolKey;
    pageKeyRef.current = pageKey;
  }, [activeProtocolKey, pageKey]);

  /** 页面运行时上报的协议（ready 消息）：只接受来自当前预览 iframe 或协议探测 iframe 的消息。 */
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { source?: unknown; type?: unknown; protocol?: unknown } | null;
      if (!data || typeof data !== "object" || data.source !== "ff-player" || data.type !== "ready") return;
      const activeFrame = iframeRef.current;
      const probe = probeRef.current;
      const fromActive = activeFrame !== null && event.source === activeFrame.contentWindow;
      const fromProbe = probe !== null && event.source === probe.contentWindow;
      if (!fromActive && !fromProbe) return;
      const incoming = parsePlayerProtocol(data.protocol);
      if (!incoming) return;
      const key = fromProbe ? pageKeyRef.current : activeKeyRef.current;
      if (!key) return;
      setProtocolEntry((prev) =>
        prev !== null && prev.key === key && sameProtocol(prev.protocol, incoming) ? prev : { key, protocol: incoming },
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const postToFrame = useCallback(
    (
      type: "seek" | "goToScene" | "reset" | "hello" | "play" | "pause" | "rate" | "volume" | "mute",
      extra?: { ms?: number; index?: number; value?: number; muted?: boolean; clock?: boolean },
    ): void => {
      const target = iframeRef.current?.contentWindow;
      if (!target || typeof target.postMessage !== "function") return;
      try {
        target.postMessage({ source: "ff-viewer", type, ...(extra ?? {}) }, "*");
      } catch {
        // iframe 已卸载
      }
    },
    [],
  );

  const commitTime = useCallback(
    (ms: number, clock = false): void => {
      const next = Math.max(0, ms);
      timeRef.current = next;
      setTimeMs(next);
      postToFrame("seek", { ms: Math.round(next), ...(clock ? { clock: true } : {}) });
    },
    [postToFrame],
  );

  // 换画面（改稿 / 切草稿 / 切成片 / 刷新）：播放头归零、暂停，等待新画面就绪
  useEffect(() => {
    timeRef.current = 0;
    setTimeMs(0);
    setPlaying(false);
    setVideoDurationMs(0);
    setPageIndex(0);
    autoPlayedRef.current = false;
  }, [mediaKey]);

  // 页面协议到达或变化：按展示模式初始化（时间线自动播放 / 分页从第一页开始 / 自由交互不驱动时钟）
  const protocolKey =
    activeProtocol === null
      ? ""
      : `${activeProtocolKey}|${activeProtocol.mode}|${activeProtocol.durationMs}|${activeProtocol.capabilities.timeline ? 1 : 0}${activeProtocol.capabilities.interactive ? 1 : 0}|${activeProtocol.scenes.length}`;
  useEffect(() => {
    if (activeProtocol === null || !isPageView) return;
    const proto = activeProtocol;
    timeRef.current = 0;
    setTimeMs(0);
    setPageIndex(0);
    if (proto.mode === "pages") {
      setHtmlMode("demo");
      setPlaying(false);
      postToFrame("goToScene", { index: 0 });
      return;
    }
    if (proto.mode === "interactive") {
      // 默认自由交互：不驱动时钟、不覆盖页面初始状态；切到「自动演示」时再从 0 开始 seek
      setHtmlMode("interactive");
      setPlaying(false);
      return;
    }
    setHtmlMode("demo");
    if (proto.capabilities.timeline) {
      postToFrame("seek", { ms: 0 });
      setPlaying(proto.durationMs > 0);
    } else {
      setPlaying(false);
    }
    // 只在协议摘要变化时初始化（运行时重复上报相同协议不会重播）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [protocolKey]);

  const pageDuration = activeProtocol !== null ? activeProtocol.durationMs : 0;
  const pageClockAllowed =
    isPageView &&
    activeProtocol !== null &&
    activeProtocol.mode !== "pages" &&
    activeProtocol.capabilities.timeline &&
    !(activeProtocol.capabilities.interactive && htmlMode === "interactive");
  const clockRunning = pageClockAllowed && playing && pageDuration > 0;

  useEffect(() => {
    rateRef.current = rate;
    loopRef.current = loop;
  }, [rate, loop]);

  // HTML 播放时钟：Viewer 管理时间，按帧通过 postMessage 让页面 seek（暂停时不发消息）
  useEffect(() => {
    if (!clockRunning) return;
    let raf = 0;
    let last: number | null = null;
    const step = (now: number): void => {
      if (last === null) last = now;
      const delta = (now - last) * rateRef.current;
      last = now;
      let next = timeRef.current + delta;
      if (next >= pageDuration) {
        if (loopRef.current) {
          next = pageDuration > 0 ? next % pageDuration : 0;
        } else {
          commitTime(pageDuration, true);
          setPlaying(false);
          return;
        }
      }
      commitTime(next, true);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [clockRunning, pageDuration, activeProtocolKey, mediaKey, commitTime]);

  // MP4 成片：播放状态、进度、尺寸、音量与 HTML 时钟统一到同一套控制栏
  useEffect(() => {
    if (!isVideoView) return;
    const video = videoRef.current;
    if (!video) return;
    const syncTime = (): void => {
      const next = (video.currentTime || 0) * 1000;
      timeRef.current = next;
      setTimeMs(next);
    };
    const onPlay = (): void => setPlaying(true);
    const onPause = (): void => setPlaying(false);
    const onEnded = (): void => setPlaying(false);
    const onDuration = (): void => {
      const seconds = Number(video.duration);
      if (Number.isFinite(seconds) && seconds > 0) setVideoDurationMs(seconds * 1000);
    };
    const onCanPlay = (): void => {
      if (autoPlayedRef.current) return;
      autoPlayedRef.current = true;
      if (typeof video.play !== "function") return;
      try {
        const result = video.play();
        if (result && typeof result.catch === "function") result.catch(() => setPlaying(false));
      } catch {
        setPlaying(false);
      }
    };
    video.playbackRate = rateRef.current;
    video.loop = loopRef.current;
    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume / 100));
    video.addEventListener("timeupdate", syncTime);
    video.addEventListener("seeking", syncTime);
    video.addEventListener("seeked", syncTime);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onEnded);
    video.addEventListener("loadedmetadata", onDuration);
    video.addEventListener("durationchange", onDuration);
    video.addEventListener("canplay", onCanPlay);
    onDuration();
    return () => {
      video.removeEventListener("timeupdate", syncTime);
      video.removeEventListener("seeking", syncTime);
      video.removeEventListener("seeked", syncTime);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("loadedmetadata", onDuration);
      video.removeEventListener("durationchange", onDuration);
      video.removeEventListener("canplay", onCanPlay);
    };
    // 音量 / 静音在控件回调里直接同步到 video 元素；这里只绑定媒体切换
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVideoView, mediaKey]);

  const exportForView =
    view?.kind === "video" && state
      ? (state.exports ?? []).find((item) => item.mp4 === (view.mp4 ?? state.video))
      : undefined;
  const fallbackDurationMs = exportForView?.durationMs ?? (state?.durationSec ? state.durationSec * 1000 : 0);
  const videoDuration =
    videoDurationMs > 0
      ? videoDurationMs
      : fallbackDurationMs > 0
        ? fallbackDurationMs
        : (pageProtocol?.durationMs ?? 0);
  const scenes = useMemo(
    () => (isVideoView ? videoScenesOf(pageProtocol, videoDuration) : (activeProtocol?.scenes ?? [])),
    [isVideoView, pageProtocol, videoDuration, activeProtocol],
  );
  const durationMs = isVideoView ? videoDuration : pageDuration;
  const timelineTime =
    isVideoView || (activeProtocol !== null && activeProtocol.mode !== "pages") ? timeMs : 0;
  const activeScene =
    isPageView && activeProtocol?.mode === "pages" ? pageIndex : sceneIndexAt(scenes, timelineTime);
  const playerMode: "timeline" | "pages" | "interactive" = isVideoView
    ? "timeline"
    : activeProtocol !== null
      ? activeProtocol.mode
      : "interactive";
  const playerCapabilities = isVideoView
    ? { timeline: true, pages: false, interactive: false, reset: false }
    : (activeProtocol?.capabilities ?? EMPTY_PROTOCOL.capabilities);
  const interactiveOnly =
    (playerMode === "interactive" && !playerCapabilities.timeline) ||
    (isPageView && activeProtocol?.capabilities.interactive === true && activeProtocol.capabilities.timeline && htmlMode === "interactive");
  const dockVisible = !!state && !!view && (isVideoView || (isPageView && activeProtocol !== null));

  // HTML 页面由 Viewer 管理时钟后，播放 / 暂停、倍速、音量与静音都必须显式同步给页面运行时。
  useEffect(() => {
    if (isPageView && activeProtocol?.mode !== "pages" && activeProtocol?.capabilities.timeline) {
      postToFrame(interactiveOnly || !playing ? "pause" : "play");
    }
  }, [isPageView, activeProtocolKey, activeProtocol, interactiveOnly, playing, postToFrame]);

  useEffect(() => {
    if (!isPageView || activeProtocol === null || activeProtocol.mode === "pages") return;
    postToFrame("rate", { value: rate });
  }, [isPageView, activeProtocolKey, activeProtocol, rate, postToFrame]);

  useEffect(() => {
    if (!isPageView || activeProtocol === null || activeProtocol.mode === "pages") return;
    postToFrame("volume", { value: volume / 100 });
  }, [isPageView, activeProtocolKey, activeProtocol, volume, postToFrame]);

  useEffect(() => {
    if (!isPageView || activeProtocol === null || activeProtocol.mode === "pages") return;
    postToFrame("mute", { muted });
  }, [isPageView, activeProtocolKey, activeProtocol, muted, postToFrame]);

  const togglePlay = useCallback((): void => {
    if (isVideoView) {
      const video = videoRef.current;
      if (!video) return;
      if (video.paused) {
        try {
          const result = video.play();
          if (result && typeof result.catch === "function") result.catch(() => setPlaying(false));
        } catch {
          setPlaying(false);
        }
      } else {
        video.pause();
      }
      return;
    }
    if (activeProtocol === null || activeProtocol.mode === "pages" || !activeProtocol.capabilities.timeline) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (activeProtocol.durationMs > 0 && timeRef.current >= activeProtocol.durationMs) commitTime(0);
    setPlaying(true);
  }, [isVideoView, activeProtocol, playing, commitTime]);

  const seekTo = useCallback(
    (ms: number): void => {
      if (isVideoView) {
        const video = videoRef.current;
        const clamped = clampMs(ms, videoDuration);
        timeRef.current = clamped;
        setTimeMs(clamped);
        if (video && Number.isFinite(video.duration)) video.currentTime = clamped / 1000;
        return;
      }
      commitTime(clampMs(ms, pageDuration));
    },
    [isVideoView, videoDuration, pageDuration, commitTime],
  );

  const selectScene = useCallback(
    (index: number): void => {
      if (scenes.length === 0) return;
      const target = Math.max(0, Math.min(scenes.length - 1, index));
      if (isPageView && activeProtocol?.mode === "pages") {
        setPageIndex(target);
        postToFrame("goToScene", { index: target });
        return;
      }
      const scene = scenes[target];
      if (!scene) return;
      if (isVideoView) {
        const video = videoRef.current;
        const ms = clampMs(scene.startMs, videoDuration);
        timeRef.current = ms;
        setTimeMs(ms);
        if (video && Number.isFinite(video.duration)) video.currentTime = ms / 1000;
        return;
      }
      commitTime(clampMs(scene.previewAtMs, pageDuration));
    },
    [scenes, isPageView, isVideoView, activeProtocol, postToFrame, videoDuration, pageDuration, commitTime],
  );

  const stepScene = useCallback(
    (direction: -1 | 1): void => {
      if (scenes.length === 0) return;
      const base = activeScene < 0 ? (direction > 0 ? -1 : 0) : activeScene;
      selectScene(base + direction);
    },
    [scenes.length, activeScene, selectScene],
  );

  const changeRate = useCallback((next: number): void => {
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  }, []);

  const toggleLoop = useCallback((): void => {
    setLoop((prev) => {
      const next = !prev;
      if (videoRef.current) videoRef.current.loop = next;
      return next;
    });
  }, []);

  const toggleMute = useCallback((): void => {
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current) videoRef.current.muted = next;
      return next;
    });
  }, []);

  const changeVolume = useCallback(
    (next: number): void => {
      const value = Math.max(0, Math.min(100, next));
      setVolume(value);
      if (value > 0 && muted) {
        setMuted(false);
        if (videoRef.current) videoRef.current.muted = false;
      }
      if (videoRef.current) videoRef.current.volume = value / 100;
    },
    [muted],
  );

  const resetInteractive = useCallback((): void => {
    if (isVideoView) return;
    if (activeProtocol?.mode === "pages") {
      setPageIndex(0);
      postToFrame("goToScene", { index: 0 });
      return;
    }
    if (activeProtocol?.capabilities.reset) postToFrame("reset");
    timeRef.current = 0;
    setTimeMs(0);
    if (htmlMode === "interactive") setPlaying(false);
  }, [isVideoView, activeProtocol, htmlMode, postToFrame]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const changeHtmlMode = useCallback(
    (next: "demo" | "interactive"): void => {
      setHtmlMode(next);
      if (next === "interactive") {
        setPlaying(false);
        return;
      }
      if (activeProtocol === null || !activeProtocol.capabilities.timeline) return;
      if (activeProtocol.durationMs > 0 && timeRef.current >= activeProtocol.durationMs) commitTime(0);
      else commitTime(timeRef.current);
      setPlaying(true);
    },
    [activeProtocol, commitTime],
  );

  // 快捷键：空格 播放 / 暂停，← → 上一幕 / 下一幕（无分镜时按 5 秒步进）；输入框内不拦截
  useEffect(() => {
    if (!dockVisible) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true) return;
      if (event.code === "Space") {
        if (playerMode === "pages" || interactiveOnly) return;
        event.preventDefault();
        togglePlay();
      } else if (event.code === "ArrowLeft") {
        if (scenes.length > 0) stepScene(-1);
        else if (playerMode === "timeline" && !interactiveOnly) seekTo(timelineTime - 5000);
      } else if (event.code === "ArrowRight") {
        if (scenes.length > 0) stepScene(1);
        else if (playerMode === "timeline" && !interactiveOnly) seekTo(timelineTime + 5000);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dockVisible, playerMode, interactiveOnly, scenes.length, togglePlay, stepScene, seekTo, timelineTime]);

  // 换规格时清掉上一次的本地报错；页面换了也收起简介 / 对比，避免错位
  useEffect(() => {
    setLocalError(null);
  }, [spec.key]);
  useEffect(() => {
    setBriefOpen(false);
    setCompareOpen(false);
  }, [projectId]);

  // 本地下单标记：等轮询看到 busy 或新成片 / 报错后交还给服务端状态
  useEffect(() => {
    if (pendingExport === null) return;
    if (state?.busy) {
      setPendingExport(null);
      return;
    }
    if (state?.exportError?.specKey === pendingExport) {
      setPendingExport(null);
      return;
    }
    if ((state?.exports ?? []).some((item) => item.specKey === pendingExport && !item.stale)) {
      setPendingExport(null);
    }
  }, [state, pendingExport]);

  const size = state ? viewSizeOf(state, view, spec) : null;
  const fitted = useFittedStage(innerRef, size);
  const previewSize = size && isPageView && previewMode === "fast" ? fastPreviewSize(size, fitted) : size;

  const hasPage = !!state?.page;
  const hasVideo = !!state?.video;
  const hasWork = hasPage || hasVideo;
  const draftsCount = state?.drafts.length ?? 0;
  const hasBrief = !!state?.brief && Object.keys(state.brief).length > 0;

  const toggleFullscreen = useCallback((): void => {
    const element = viewportRef.current;
    if (!element) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    } else {
      void element.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  const specExport = (state?.exports ?? []).find((item) => item.specKey === spec.key) ?? null;
  const freshExport = specExport !== null && !specExport.stale ? specExport : null;
  const serverBusy = state?.busy ?? null;
  const busy =
    serverBusy ??
    (pendingExport === null
      ? null
      : { kind: "export", progress: 1, text: "准备导出…", specKey: pendingExport });
  const busyPct = Math.max(0, Math.min(100, Math.round(Number(busy?.progress) || 0)));
  const exportError =
    localError ??
    (state?.exportError && (state.exportError.specKey === undefined || state.exportError.specKey === spec.key)
      ? state.exportError.message
      : null);

  const startExport = async (): Promise<void> => {
    if (!state?.page || busy) return;
    setLocalError(null);
    setPendingExport(spec.key);
    try {
      await requestExport(projectId, { ratio: spec.ratio, resolution: spec.resolution });
    } catch (error) {
      setPendingExport(null);
      setLocalError(error instanceof Error ? error.message : String(error));
    }
  };

  const stageStyle: CSSProperties = {
    ...(fitted.width > 0 && fitted.height > 0
      ? { width: `${fitted.width}px`, height: `${fitted.height}px` }
      : { width: "100%", maxWidth: "100%", maxHeight: "100%" }),
    ...(size ? { aspectRatio: `${size.width} / ${size.height}` } : {}),
  };

  // 快速预览按舞台尺寸降采样；原尺寸使用目标规格真实像素，两种模式都再缩放适配舞台
  const scale = previewSize && fitted.width > 0 ? fitted.width / previewSize.width : 1;
  const iframeStyle: CSSProperties | undefined = previewSize
    ? {
        width: `${previewSize.width}px`,
        height: `${previewSize.height}px`,
        transform: `scale(${scale})`,
        transformOrigin: "top left",
      }
    : undefined;

  const liveCompare = compareOpen && draftsCount > 1 && state !== null;
  const stale = !!state && hasPage && hasVideo && state.videoStale;

  const copyCurrentFrameInfo = (): void => {
    if (!state) return;
    const scene =
      activeScene >= 0 && activeScene < scenes.length
        ? { ...scenes[activeScene], index: activeScene, total: scenes.length }
        : null;
    const text = frameInfoText({
      projectId,
      title: state.title,
      revision: state.revision,
      fingerprint: state.fingerprint ?? null,
      width: size?.width ?? spec.width,
      height: size?.height ?? spec.height,
      specKey: spec.key,
      canvas: state.canvas,
      mode: isVideoView ? "video" : playerMode,
      timeMs: timelineTime,
      durationMs: isVideoView ? videoDuration : pageDuration,
      scene,
      hasAudio: isPageView ? (activeProtocol?.hasAudio ?? false) : false,
    });

    const fallbackCopy = (): boolean => {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
        document.body.appendChild(area);
        area.select();
        const copied = typeof document.execCommand === "function" && document.execCommand("copy");
        document.body.removeChild(area);
        return copied;
      } catch {
        return false;
      }
    };
    const finish = (copied: boolean): void => {
      setCopyNote(
        copied
          ? { tone: "ok", text: "已复制当前画面信息" }
          : { tone: "error", text: "复制失败：浏览器不允许访问剪贴板，请检查权限后重试" },
      );
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyNote(null), 3200);
    };

    const write = navigator.clipboard?.writeText;
    if (typeof write === "function") {
      void navigator.clipboard
        .writeText(text)
        .then(() => finish(true))
        .catch(() => finish(fallbackCopy()));
    } else {
      finish(fallbackCopy());
    }
  };

  const renderMedia = (): JSX.Element | null => {
    if (!state || !view) return null;
    if (view.kind === "video") {
      const mp4 = view.mp4 ?? state.video;
      if (!mp4) return null;
      const version = view.version ?? (mp4 === state.video ? state.videoVersion : undefined);
      return (
        <video
          ref={videoRef}
          key={`video|${mp4}|${version ?? ""}|${reloadTick}`}
          id="previewVideo"
          src={fileUrl(projectId, mp4, version)}
          {...(state.cover
            ? { poster: fileUrl(projectId, state.cover, stampOfPath(state.files, state.cover)) }
            : {})}
          playsInline
          preload="metadata"
        />
      );
    }
    if (view.kind === "draft") {
      const src = fileUrl(projectId, view.draft.file, stampOfPath(state.files, view.draft.file));
      return (
        <iframe
          ref={iframeRef}
          key={`draft|${view.draft.id}|${reloadTick}`}
          id="previewFrame"
          title={`方向草稿 · ${view.draft.name}`}
          scrolling="no"
          src={src}
          style={iframeStyle}
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
        />
      );
    }
    if (state.page) {
      return (
        <iframe
          ref={iframeRef}
          key={`page|${state.pageVersion}|${reloadTick}`}
          id="previewFrame"
          title="作品预览"
          scrolling="no"
          src={fileUrl(projectId, state.page, state.pageVersion)}
          style={iframeStyle}
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
        />
      );
    }
    return null;
  };

  const segments = hasPage && hasVideo
    ? stale
      ? [
          { mode: "page" as const, label: "HTML 预览" },
          { mode: "video" as const, label: "上次成片" },
        ]
      : [
          { mode: "video" as const, label: "MP4 成片" },
          { mode: "page" as const, label: "HTML 预览" },
        ]
    : [];

  return (
    <section className="v-canvas" aria-label="作品画布">
      <header className="v-head">
        <div className="v-head-title">
          <h1>{state?.title ?? (rootEmpty ? "全部作品" : "作品空间")}</h1>
          <div className="v-head-meta" id="workMeta">
            {state?.durationSec ? (
              <>
                <span>{state.durationSec} 秒</span>
                <span className="v-meta-dot">·</span>
              </>
            ) : null}
            <select
              id="ratioSel"
              className="v-meta-select"
              aria-label="画面比例"
              title="画面比例"
              value={spec.ratio}
              disabled={!state}
              onChange={(event) => {
                const next = event.target.value;
                if (isRatio(next)) onSelectSpec({ ratio: next, resolution: spec.resolution });
              }}
            >
              {RATIOS.map((ratio) => (
                <option key={ratio} value={ratio}>
                  {RATIO_LABELS[ratio]}
                </option>
              ))}
            </select>
            <select
              id="resolutionSel"
              className="v-meta-select"
              aria-label="分辨率"
              title="分辨率"
              value={spec.resolution}
              disabled={!state}
              onChange={(event) => {
                const next = event.target.value;
                if (isResolution(next)) onSelectSpec({ ratio: spec.ratio, resolution: next });
              }}
            >
              {RESOLUTIONS.map((resolution) => (
                <option key={resolution} value={resolution}>
                  {RESOLUTION_LABELS[resolution]}
                </option>
              ))}
            </select>
            <span className="v-meta-size">
              {spec.width}×{spec.height}
            </span>
            {isPageView && state ? (
              <div className="v-preview-mode" role="group" aria-label="预览模式">
                <button
                  type="button"
                  aria-pressed={previewMode === "fast"}
                  title="按舞台尺寸和最高 2 倍 DPR 降采样，长边不超过 1920px；导出仍使用目标规格"
                  onClick={() => setPreviewMode("fast")}
                >
                  快速预览
                </button>
                <button
                  type="button"
                  aria-pressed={previewMode === "original"}
                  title="按目标规格真实像素渲染，适合像素级检查；导出规格不变"
                  onClick={() => setPreviewMode("original")}
                >
                  原尺寸
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="v-head-actions">
          {state?.page ? (
            <a
              className="v-btn is-quiet"
              id="downloadHtmlBtn"
              href={downloadUrl(projectId, "html")}
              download
            >
              下载 HTML
            </a>
          ) : null}
          {busy ? (
            <button type="button" className="v-btn is-primary is-busy" id="exportBtn" disabled aria-live="polite">
              <i className="v-spin" />
              导出中 {busyPct}%
            </button>
          ) : freshExport ? (
            <a
              className="v-btn is-primary"
              id="exportBtn"
              href={fileUrl(projectId, freshExport.mp4, freshExport.mp4Version, true)}
              download
            >
              ↓ 下载 MP4
            </a>
          ) : state?.page ? (
            <button
              type="button"
              className="v-btn is-primary"
              id="exportBtn"
              title={`导出 ${spec.label}（${spec.width}×${spec.height}）`}
              onClick={() => void startExport()}
            >
              ↓ 导出 MP4
            </button>
          ) : null}
          <button
            type="button"
            className={`v-btn${filesOpen ? " is-active" : ""}`}
            id="filesToggle"
            title="项目文件"
            onClick={onOpenFiles}
          >
            文件
            {state ? <span className="v-count">{state.files.length}</span> : null}
          </button>
        </div>
      </header>

      {busy ? (
        <div
          className="v-busy-line"
          role="progressbar"
          aria-label="导出进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={busyPct}
        >
          <i style={{ width: `${busyPct}%` }} />
        </div>
      ) : null}

      {exportError ? (
        <div className="v-export-error" role="alert">
          导出失败：{exportError}
        </div>
      ) : null}

      {stale ? (
        <div className="v-stale" id="staleNote">
          <span>ⓘ 页面已更新，成片尚未重新导出。</span>
          {state?.video ? (
            <a
              className="v-link-btn"
              href={fileUrl(projectId, state.video, state.videoVersion, true)}
            >
              下载上次成片
            </a>
          ) : null}
        </div>
      ) : null}

      <div className={`v-viewport${dockVisible ? " has-player" : ""}`} ref={viewportRef}>
        {liveCompare && state ? (
          <DraftCompare
            state={state}
            projectId={projectId}
            activeDraftId={view?.kind === "draft" ? view.draft.id : null}
            size={{ width: spec.width, height: spec.height }}
            onPreviewDraft={(id) => {
              onPreviewDraft(id);
              setCompareOpen(false);
            }}
            onClose={() => setCompareOpen(false)}
          />
        ) : (
          <div className="v-viewport-inner" ref={innerRef}>
            {view && state ? (
              <div className={`v-stage${view.kind === "video" ? " is-video" : ""}`} id="stageFrame" style={stageStyle}>
                {renderMedia()}
              </div>
            ) : (
              <div className="v-empty">
                <IconCanvasEmpty size={30} />
                {loading ? (
                  <span>正在读取作品…</span>
                ) : rootEmpty ? (
                  <>
                    <b>还没有作品项目</b>
                    <span>在 Agent 对话中让 flying-free 创建一个项目，完成后会出现在这里。</span>
                  </>
                ) : (
                  <>
                    <b>还没有作品</b>
                    <span>在 Agent 对话中描述你的需求，生成后的页面或成片会实时出现在这里。</span>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <div className="v-float">
          {segments.length > 0 ? (
            <div className="v-seg" id="previewSeg">
              {segments.map((item) => (
                <button
                  type="button"
                  key={item.mode}
                  data-mode={item.mode}
                  className={view?.kind === item.mode ? "is-active" : undefined}
                  onClick={() => onSelectMode(item.mode)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
          {view?.kind === "draft" ? (
            <>
              <span className="v-view-tag">方向草稿 · {view.draft.name}</span>
              {hasWork ? (
                <button type="button" className="v-chip-btn" onClick={onBackToWork}>
                  返回当前作品
                </button>
              ) : null}
            </>
          ) : null}
          {draftsCount > 1 ? (
            <button
              type="button"
              className={`v-chip-btn${liveCompare ? " is-active" : ""}`}
              id="compareToggle"
              aria-expanded={liveCompare}
              onClick={() => setCompareOpen((open) => !open)}
            >
              <IconColumns size={12} />
              方案对比 <span className="v-count">{draftsCount}</span>
            </button>
          ) : null}
          {hasBrief ? (
            <button
              type="button"
              className={`v-chip-btn${briefOpen ? " is-active" : ""}`}
              id="briefToggle"
              aria-expanded={briefOpen}
              onClick={() => setBriefOpen((open) => !open)}
            >
              简介
            </button>
          ) : null}
          {state ? (
            <button
              type="button"
              className="v-chip-btn"
              id="copyFrameBtn"
              title="复制项目、场景、时间、画幅与版本信息，便于排查和协作"
              onClick={copyCurrentFrameInfo}
            >
              {copyNote?.tone === "ok" ? "已复制" : "复制画面信息"}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn v-float-icon"
            id="reloadBtn"
            title="重新加载"
            aria-label="重新加载"
            onClick={() => {
              setProtocolEntry(null);
              timeRef.current = 0;
              setTimeMs(0);
              setPlaying(false);
              setReloadTick((tick) => tick + 1);
            }}
          >
            <IconRefresh size={14} />
          </button>
          <button
            type="button"
            className="icon-btn v-float-icon"
            id="fullBtn"
            title="全屏"
            aria-label="全屏"
            onClick={toggleFullscreen}
          >
            <IconExpand size={14} />
          </button>
        </div>

        {isVideoView && state?.page && activeProtocol === null ? (
          <iframe
            key={`probe|${state.pageVersion}`}
            ref={probeRef}
            title="作品播放协议探测"
            aria-hidden="true"
            tabIndex={-1}
            scrolling="no"
            src={fileUrl(projectId, state.page, state.pageVersion)}
            sandbox="allow-scripts"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: 1,
              height: 1,
              opacity: 0,
              pointerEvents: "none",
              border: 0,
            }}
          />
        ) : null}

        {dockVisible ? (
          <PlayerControls
            kind={isVideoView ? "video" : "page"}
            hasAudio={isVideoView || (activeProtocol?.hasAudio ?? false)}
            mode={playerMode}
            capabilities={playerCapabilities}
            scenes={scenes}
            durationMs={durationMs}
            timeMs={timelineTime}
            activeScene={activeScene}
            playing={playing}
            rate={rate}
            loop={loop}
            muted={muted}
            volume={volume}
            scenesOpen={scenesOpen}
            htmlMode={htmlMode}
            onTogglePlay={togglePlay}
            onSeek={seekTo}
            onPrev={() => stepScene(-1)}
            onNext={() => stepScene(1)}
            onSelectScene={selectScene}
            onRate={changeRate}
            onToggleLoop={toggleLoop}
            onToggleMute={toggleMute}
            onVolume={changeVolume}
            onReset={resetInteractive}
            onChangeHtmlMode={changeHtmlMode}
            onToggleScenes={() => setScenesOpen((open) => !open)}
          />
        ) : null}

        {copyNote ? (
          <div
            className={`v-copy-note${copyNote.tone === "error" ? " is-error" : ""}`}
            role={copyNote.tone === "error" ? "alert" : "status"}
          >
            {copyNote.text}
          </div>
        ) : null}

        {briefOpen && state?.brief ? (
          <aside className="v-brief-card is-float">
            <h2>项目简介</h2>
            {state.brief.summary ? <p className="v-summary">{state.brief.summary}</p> : null}
            {(() => {
              const chips: string[] = [];
              if (state.brief.audience) chips.push(`受众：${state.brief.audience}`);
              if (state.brief.format) chips.push(`形式：${state.brief.format}`);
              if (state.brief.durationSec) chips.push(`时长：${state.brief.durationSec} 秒`);
              if (state.brief.canvas) chips.push(`画幅：${state.brief.canvas}`);
              return chips.length > 0 ? (
                <div className="v-chips">
                  {chips.map((chip) => (
                    <span className="v-chip" key={chip}>
                      {chip}
                    </span>
                  ))}
                </div>
              ) : null;
            })()}
            {state.brief.requirements && state.brief.requirements.length > 0 ? (
              <ul className="v-req">
                {state.brief.requirements.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
            {state.brief.notes ? <p className="v-notes">{state.brief.notes}</p> : null}
          </aside>
        ) : null}
      </div>
    </section>
  );
};
