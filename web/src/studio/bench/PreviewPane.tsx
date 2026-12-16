/**
 * 预览舞台：浏览器外框 + iframe（页面 / 草稿）或 <video>（成片）。
 * 数据源是项目里真实存在的文件：`page.html` / 成片 mp4（按项目标题命名） / `drafts/<id>.html`。
 * 页面按**项目画幅**的设计稿尺寸渲染（没定画幅就是 1280×720），再按容器实际尺寸等比缩放（原型 `fitFrames`）。
 * 放大预览（`ZoomModal`）有两个入口：外框条上的按钮、双击页面。
 */
import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { canvasSizeOf, frameVars } from "../../common/canvas.ts";
import { IconCanvasEmpty, IconExpand, IconRefresh } from "../../common/icons.tsx";
import { fileStampOf, previewFileUrl, projectFileUrl } from "../../store/api.ts";
import type { ProjectFile } from "../../store/protocol.ts";

/** 没有快照时的空列表：稳定的引用，别在 selector 里 `?? []`。 */
const EMPTY_FILES: ProjectFile[] = [];
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

/** 按设计稿尺寸等比缩放 iframe，容器尺寸或画幅变化时重算。 */
const useFit = (size: { width: number; height: number }): { viewRef: React.RefObject<HTMLDivElement | null>; scaleRef: React.RefObject<HTMLDivElement | null> } => {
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
      scale.style.transform = `scale(${Math.min(width / size.width, height / size.height)})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(view);
    return () => observer.disconnect();
  }, [size.width, size.height]);

  return { viewRef, scaleRef };
};

export const PreviewStage = (): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const page = useStudioStore((state) => state.project?.page ?? null);
  const video = useStudioStore((state) => state.project?.video ?? null);
  const pageVersion = useStudioStore((state) => state.project?.pageVersion ?? null);
  const videoVersion = useStudioStore((state) => state.project?.videoVersion ?? null);
  const previewBase = useStudioStore((state) => state.project?.previewBase ?? null);
  // 选择器必须返回稳定引用：每次新建数组会让 useSyncExternalStore 反复重渲染
  const files = useStudioStore((state) => state.project?.files) ?? EMPTY_FILES;
  const loading = useStudioStore((state) => state.loading);
  // 项目的画幅（建项目时随模板定下）：预览外框按它留比例，页面按它的设计稿尺寸渲染
  const size = canvasSizeOf(useStudioStore((state) => state.project?.project.canvas ?? null));

  const canvasMode = useUiStore((state) => state.canvasMode);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const canvas = useUiStore((state) => state.canvas);
  const setCanvas = useUiStore((state) => state.setCanvas);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);
  const showToast = useUiStore((state) => state.showToast);
  const openModal = useUiStore((state) => state.openModal);

  const { viewRef, scaleRef } = useFit(size);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const zoomRef = useRef<{ doc: Document; handler: () => void } | null>(null);

  // 双击页面放大：iframe 同源，往内容文档挂监听；单击留给页面自己（点一下才出声）
  const attachZoom = useCallback((): void => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    zoomRef.current?.doc.removeEventListener("dblclick", zoomRef.current.handler);
    const handler = (): void => openModal();
    doc.addEventListener("dblclick", handler);
    zoomRef.current = { doc, handler };
  }, [openModal]);

  useEffect(
    () => () => {
      zoomRef.current?.doc.removeEventListener("dblclick", zoomRef.current.handler);
      zoomRef.current = null;
    },
    [],
  );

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
  /**
   * 预览地址带文件版本戳：改完 `page.html` 路径不变，但戳会变，URL 一变浏览器就重新加载。
   * `reloadTick` 是手动刷新（同一个戳也要能强制重载）。
   */
  const [reloadTick, setReloadTick] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready">("loading");
  const version = isVideo
    ? videoVersion
    : target?.kind === "page"
      ? pageVersion
      : target?.kind === "draft"
        ? fileStampOf(files, target.path)
        : null;
  // 没有版本戳（旧快照 / 草稿）时不加参数，保持 URL 干净；手动刷新仍然要换 URL 才能强制重载
  const stamp = version !== null ? `${version}:${reloadTick}` : reloadTick > 0 ? `r${reloadTick}` : null;
  // 优先走预览通道：页面里的相对资源会继承前缀，不会缺令牌 401（旧快照退回 raw + 令牌）
  const src =
    projectId && target
      ? previewBase
        ? previewFileUrl(previewBase, target.path, stamp)
        : projectFileUrl(projectId, target.path, false, stamp)
      : "";
  const hasPage = page !== null;
  const hasVideo = video !== null;

  // 文件变了 / 换目标：重新进入加载态，加载完由 onLoad 转成已同步
  useEffect(() => {
    setStatus("loading");
  }, [src]);

  const title = isVideo ? "成片播放" : target?.kind === "draft" ? `草稿 ${(target.draftId ?? "").toUpperCase()} 预览` : "页面预览";

  return (
    <>
      <div className="canvas-head">
        <b id="canvasTitle">{isEmpty ? "成品预览" : title}</b>
        <span className="spacer" />
        <div className="seg" id="canvasSeg" hidden={isEmpty || (!hasPage && !hasVideo)}>
          <span className="seg-item" title={hasPage ? undefined : "还没有页面，先在左侧生成"}>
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
          </span>
          <span className="seg-item" title={hasVideo ? undefined : "还没有成片，先在下方导出"}>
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
          </span>
        </div>
      </div>

      <div className="frame" id="previewBox" hidden={isEmpty} style={frameVars(size)}>
        <div className="frame-bar">
          <div className="frame-dots">
            <i />
            <i />
            <i />
          </div>
          <div className="frame-url" id="frameUrl">
            {target?.path ?? ""}
          </div>
          <span className="frame-status" id="previewStatus" title="页面改动会自动重新加载；交互状态会重置">
            {status === "loading" ? "更新中…" : "已同步"}
          </span>
          <button
            className="icon-btn frame-zoom"
            id="previewReload"
            aria-label="重新加载预览"
            title="重新加载预览"
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            <IconRefresh size={13} />
          </button>
          <button
            className="icon-btn frame-zoom"
            id="previewZoom"
            aria-label="放大预览"
            title={isVideo ? "放大预览" : "放大预览（也可以双击页面）"}
            onClick={openModal}
          >
            <IconExpand size={13} />
          </button>
        </div>
        <div className={`frame-view${isVideo ? "" : " is-page"}`} id="frameView" ref={viewRef}>
          <div className="frame-scale" id="previewScale" ref={scaleRef}>
            {isVideo ? (
              <video
                id="previewVideo"
                src={src}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={() => setStatus("ready")}
              />
            ) : (
              <iframe
                id="previewFrame"
                ref={frameRef}
                title="页面预览"
                scrolling="no"
                src={src}
                onLoad={() => {
                  setStatus("ready");
                  attachZoom();
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* 还没有作品时的占位 */}
      <div className="frame-empty" id="canvasEmpty" hidden={!isEmpty} style={frameVars(size)}>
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
