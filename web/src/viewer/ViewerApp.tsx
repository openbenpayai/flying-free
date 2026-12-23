/**
 * Flying Free · 作品空间（Viewer）。
 *
 * 定位：对话式创作，所见即所得的预览，自助式交付。
 * - Agent 在对话里负责创作与修改；作品页面负责预览、选规格（比例 × 分辨率）、导出 MP4 与下载 HTML。
 * - 布局：顶部导航 + 左侧最近项目 + 中央作品预览；页面不接收创作指令。
 * - 数据：轮询同源 `projects.json` 与 `<projectId>/state`；导出走 `POST <projectId>/export`。
 */
import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import logoUrl from "../assets/logo.png";
import { IconFolder, IconPanel, IconSettings } from "../common/icons.tsx";
import { useTheme } from "../common/useTheme.ts";
import { fetchJson, projectHref, projectIdFromPath, projectsUrl, stateUrl } from "./api.ts";
import { FilesDrawer } from "./FilesDrawer.tsx";
import { PreviewCanvas, type ActiveView, type ViewMode } from "./PreviewCanvas.tsx";
import { ProjectSidebar, type SyncTone } from "./ProjectSidebar.tsx";
import {
  DEFAULT_RATIO,
  DEFAULT_RESOLUTION,
  isRatio,
  parseSpecKey,
  specOf,
  specOfSize,
  type Ratio,
  type Resolution,
} from "./specs.ts";
import type { ProjectsPayload, ViewerAppInfo, ViewerDraft, ViewerProjectCard, ViewerState } from "./types.ts";
import { ViewerSettings } from "./ViewerSettings.tsx";

export interface SpecChoice {
  ratio: Ratio;
  resolution: Resolution;
}

export interface ViewerAppProps {
  /** 测试注入：初始项目 id（默认从地址栏推导） */
  initialProjectId?: string | null;
  /** 状态轮询间隔（毫秒，默认 1000） */
  pollMs?: number;
  /** 项目列表轮询间隔（毫秒，默认 3000） */
  projectsPollMs?: number;
}

const sameId = (a: string, b: string): boolean =>
  a === b || a.toUpperCase() === b.toUpperCase();

export const activeDraftOf = (state: ViewerState | null, draftId: string | null): ViewerDraft | null => {
  const drafts = state?.drafts ?? [];
  if (drafts.length === 0) return null;
  if (draftId) {
    const hit = drafts.find((draft) => draft.id === draftId);
    if (hit) return hit;
  }
  if (state?.selectedDraft) {
    const hit = drafts.find((draft) => sameId(draft.id, state.selectedDraft as string));
    if (hit) return hit;
  }
  return drafts.find((draft) => draft.recommended) ?? drafts[0] ?? null;
};

/** 默认交付规格：已有成片按真实尺寸匹配；否则按页面画幅 + 1080P。 */
export const defaultSpecOf = (state: ViewerState | null): SpecChoice => {
  if (!state) return { ratio: DEFAULT_RATIO, resolution: DEFAULT_RESOLUTION };
  const videoSpec = specOfSize(state.videoSize?.width, state.videoSize?.height);
  if (videoSpec) return { ratio: videoSpec.ratio, resolution: videoSpec.resolution };
  const pageSpec = specOfSize(state.pageSize?.width, state.pageSize?.height);
  if (pageSpec) return { ratio: pageSpec.ratio, resolution: DEFAULT_RESOLUTION };
  if (isRatio(state.declaredCanvas)) return { ratio: state.declaredCanvas, resolution: DEFAULT_RESOLUTION };
  return { ratio: DEFAULT_RATIO, resolution: DEFAULT_RESOLUTION };
};

/** 当前该展示什么：用户显式选择优先；自动模式下当前规格有新鲜成片就看成片，否则看页面，再退回草稿。 */
export const resolveView = (
  state: ViewerState | null,
  mode: ViewMode,
  draftId: string | null,
  specKey?: string | null,
): ActiveView | null => {
  if (!state) return null;
  if (mode === "draft") {
    const draft = activeDraftOf(state, draftId);
    if (draft) return { kind: "draft", draft };
  }
  const matched =
    specKey === undefined || specKey === null
      ? undefined
      : (state.exports ?? []).find((item) => item.specKey === specKey && !item.stale);
  const matchedView: ActiveView | null = matched
    ? { kind: "video", mp4: matched.mp4, version: matched.mp4Version }
    : null;
  if (mode === "page" && state.page) return { kind: "page" };
  if (mode === "video") {
    if (matchedView) return matchedView;
    if (state.video) return { kind: "video" };
    return state.page ? { kind: "page" } : null;
  }
  if (matchedView) return matchedView;
  if (state.page) return { kind: "page" };
  if (state.video) return { kind: "video" };
  const fallback = activeDraftOf(state, draftId);
  return fallback ? { kind: "draft", draft: fallback } : null;
};

export const ViewerApp = ({ initialProjectId, pollMs = 1000, projectsPollMs = 3000 }: ViewerAppProps): JSX.Element => {
  const { theme, setTheme } = useTheme();

  const [projectId, setProjectId] = useState<string | null>(() =>
    initialProjectId !== undefined ? initialProjectId : projectIdFromPath(),
  );
  const projectIdRef = useRef<string | null>(projectId);
  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);

  const [projects, setProjects] = useState<ViewerProjectCard[]>([]);
  const projectsRef = useRef<ViewerProjectCard[] | null>(null);
  const projectsLoadingRef = useRef(false);
  const projectsControllerRef = useRef<AbortController | null>(null);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [appInfo, setAppInfo] = useState<ViewerAppInfo | null>(null);
  const appInfoRef = useRef<ViewerAppInfo | null>(null);
  const [state, setState] = useState<ViewerState | null>(null);
  const stateRef = useRef<ViewerState | null>(null);
  const [sync, setSync] = useState<SyncTone>("connecting");
  const [mode, setMode] = useState<ViewMode>("auto");
  const modeRef = useRef<ViewMode>("auto");
  const [draftId, setDraftId] = useState<string | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const [specChoice, setSpecChoice] = useState<SpecChoice | null>(null);
  const specChoiceRef = useRef<SpecChoice | null>(null);
  const [railCollapsed, setRailCollapsed] = useState(() => (typeof window !== "undefined" ? window.innerWidth < 860 : false));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const flashTimer = useRef<number | undefined>(undefined);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      window.clearTimeout(toastTimer.current);
      window.clearTimeout(flashTimer.current);
    };
  }, []);

  const showToast = useCallback((text: string): void => {
    setToast(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2000);
  }, []);

  const changeMode = useCallback((next: ViewMode): void => {
    modeRef.current = next;
    setMode(next);
  }, []);

  const changeDraft = useCallback((next: string | null): void => {
    draftIdRef.current = next;
    setDraftId(next);
  }, []);

  const changeSpec = useCallback(
    (next: SpecChoice): void => {
      specChoiceRef.current = next;
      setSpecChoice(next);
      // 切换规格后如果原先停在成片，回到自动模式：该规格有新鲜成片看成片，没有就实时预览页面
      if (modeRef.current === "video") changeMode("auto");
    },
    [changeMode],
  );

  const resetView = useCallback((): void => {
    stateRef.current = null;
    setState(null);
    changeMode("auto");
    changeDraft(null);
    specChoiceRef.current = null;
    setSpecChoice(null);
    setFilesOpen(false);
  }, [changeDraft, changeMode]);

  const selectProject = useCallback(
    (nextId: string): void => {
      if (nextId === projectIdRef.current) return;
      window.history.pushState({}, "", projectHref(nextId));
      projectIdRef.current = nextId;
      setProjectId(nextId);
      resetView();
      setSync("connecting");
    },
    [resetView],
  );

  const replaceProject = useCallback(
    (nextId: string): void => {
      window.history.replaceState({}, "", projectHref(nextId));
      projectIdRef.current = nextId;
      setProjectId(nextId);
      resetView();
      setSync("connecting");
    },
    [resetView],
  );

  /* ───────── 项目列表（侧栏 + 应用信息）───────── */

  const loadProjects = useCallback(async (): Promise<void> => {
    if (document.hidden || projectsLoadingRef.current) return;
    projectsLoadingRef.current = true;
    const controller = new AbortController();
    projectsControllerRef.current = controller;
    try {
      const data = await fetchJson<ProjectsPayload>(projectsUrl(), { signal: controller.signal });
      if (!aliveRef.current) return;
      const nextProjects = data.projects ?? [];
      if (JSON.stringify(nextProjects) !== JSON.stringify(projectsRef.current)) {
        projectsRef.current = nextProjects;
        setProjects(nextProjects);
      }
      if (data.app && JSON.stringify(data.app) !== JSON.stringify(appInfoRef.current)) {
        appInfoRef.current = data.app;
        setAppInfo(data.app);
      }
      setProjectsLoaded(true);
      if (projectIdRef.current === null) {
        if (data.projects?.[0]) replaceProject(data.projects[0].projectId);
        else setSync("synced");
      }
    } catch (error) {
      if ((error as Error | undefined)?.name === "AbortError") return;
      if (!aliveRef.current) return;
      setProjectsLoaded(true);
      if (projectIdRef.current === null) setSync("offline");
    } finally {
      if (projectsControllerRef.current === controller) {
        projectsControllerRef.current = null;
        projectsLoadingRef.current = false;
      }
    }
  }, [replaceProject]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const schedule = (): void => {
      window.clearTimeout(timer);
      if (!cancelled && !document.hidden) timer = window.setTimeout(() => void tick(), projectsPollMs);
    };
    const tick = (): void => {
      if (cancelled || document.hidden) return;
      void loadProjects().finally(schedule);
    };
    const onVisibility = (): void => {
      window.clearTimeout(timer);
      if (!cancelled && !document.hidden) void loadProjects();
      schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!document.hidden) tick();
    else schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      projectsControllerRef.current?.abort();
      projectsControllerRef.current = null;
      projectsLoadingRef.current = false;
    };
  }, [loadProjects, projectsPollMs]);

  /* ───────── 当前项目状态轮询 ───────── */

  useEffect(() => {
    if (!projectId) {
      stateRef.current = null;
      setState(null);
      return;
    }
    const activeId = projectId;
    let cancelled = false;
    let timer: number | undefined;
    let running = false;
    let controller: AbortController | undefined;

    const flashUpdated = (): void => {
      setSync("updated");
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => {
        if (aliveRef.current) setSync("synced");
      }, 1800);
    };

    const applyNext = (next: ViewerState): void => {
      const prev = stateRef.current;
      stateRef.current = next;
      const contentChanged = !prev || next.revision !== prev.revision;
      const runtimeChanged =
        prev !== null &&
        (JSON.stringify(prev.busy) !== JSON.stringify(next.busy) ||
          JSON.stringify(prev.exportError) !== JSON.stringify(next.exportError));
      if (!prev || contentChanged || runtimeChanged) setState(next);
      if (!prev) {
        setSync("synced");
        return;
      }
      if (!contentChanged) return;
      const gainedPage = !prev.page && !!next.page;
      const videoFreshBefore = !!prev.video && !prev.videoStale;
      const videoFreshNow = !!next.video && !next.videoStale;
      const becameStale = !!next.video && !!next.videoStale && (!prev.video || !prev.videoStale);
      // 正在看方向草稿时正式作品出现：自动切回正式作品
      if (gainedPage && modeRef.current === "draft") {
        modeRef.current = "auto";
        setMode("auto");
        draftIdRef.current = null;
        setDraftId(null);
      }
      // 页面在导出后又改过：默认回到最新交互页面
      if (becameStale && modeRef.current === "video") {
        modeRef.current = "auto";
        setMode("auto");
      }
      // 首次导出 / 重新导出完成：自动模式下切到成片（用户明确停在页面时尊重其选择）
      if (videoFreshNow && !videoFreshBefore && modeRef.current !== "page") {
        modeRef.current = "auto";
        setMode("auto");
        draftIdRef.current = null;
        setDraftId(null);
      }
      flashUpdated();
    };

    const schedule = (): void => {
      if (!cancelled && !document.hidden) timer = window.setTimeout(() => void tick(), pollMs);
    };

    const tick = async (): Promise<void> => {
      if (cancelled || running) return;
      window.clearTimeout(timer);
      if (document.hidden) return;
      running = true;
      const requestController = new AbortController();
      controller = requestController;
      try {
        const next = await fetchJson<ViewerState>(stateUrl(activeId), { signal: requestController.signal });
        if (cancelled || projectIdRef.current !== activeId || controller !== requestController) return;
        applyNext(next);
      } catch (error) {
        if ((error as Error | undefined)?.name === "AbortError") return;
        if (!cancelled && projectIdRef.current === activeId) setSync("offline");
      } finally {
        if (controller === requestController) {
          running = false;
          controller = undefined;
          schedule();
        }
      }
    };
    const onVisibility = (): void => {
      if (cancelled) return;
      if (document.hidden) {
        controller?.abort();
        controller = undefined;
        running = false;
        window.clearTimeout(timer);
        return;
      }
      window.clearTimeout(timer);
      void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [projectId, pollMs]);

  /* ───────── 浏览器前进 / 后退 ───────── */

  useEffect(() => {
    const onPop = (): void => {
      const nextId = projectIdFromPath();
      projectIdRef.current = nextId;
      setProjectId(nextId);
      resetView();
      setSync("connecting");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [resetView]);

  /* ───────── 标题 ───────── */

  const rootEmpty = projectId === null && projectsLoaded && projects.length === 0;
  useEffect(() => {
    document.title = state
      ? `${state.title} · Flying Free`
      : rootEmpty
        ? "全部作品 · Flying Free"
        : "作品空间 · Flying Free";
  }, [state, rootEmpty]);

  /* ───────── 交互 ───────── */

  const copyWorkDir = (): void => {
    const full = appInfo?.workCwd ?? "";
    if (!full) {
      showToast("作品目录：~/flying-free");
      return;
    }
    void navigator.clipboard
      ?.writeText(full)
      .then(() => showToast(`已复制作品目录：${appInfo?.workDirLabel ?? full}`))
      .catch(() => showToast(`作品目录：${full}`));
  };

  const specBase = specChoice ?? defaultSpecOf(state);
  const spec = specOf(specBase.ratio, specBase.resolution);
  const view = resolveView(state, mode, draftId, spec.key);
  const loading = projectId !== null ? state === null : !projectsLoaded;
  const filesDialogOpen = filesOpen && projectId !== null;
  const modalOpen = filesDialogOpen || settingsOpen;

  useEffect(() => {
    if (!modalOpen) return;
    const background = [
      document.querySelector<HTMLElement>(".topbar"),
      document.querySelector<HTMLElement>(".v-rail"),
      document.querySelector<HTMLElement>(".v-canvas"),
    ].filter((element): element is HTMLElement => element !== null);
    if (settingsOpen) {
      const drawer = document.getElementById("filesDrawer");
      if (drawer instanceof HTMLElement) background.push(drawer);
    }
    for (const element of background) element.setAttribute("inert", "");
    return () => {
      for (const element of background) element.removeAttribute("inert");
    };
  }, [modalOpen, settingsOpen]);

  return (
    <div className={`v-app${railCollapsed ? " is-rail-collapsed" : ""}`} id="app">
      <header className="topbar">
        <button
          type="button"
          className="icon-btn"
          id="railToggle"
          title="收起 / 展开最近项目"
          aria-label="收起或展开最近项目"
          aria-expanded={!railCollapsed}
          onClick={() => setRailCollapsed((collapsed) => !collapsed)}
        >
          <IconPanel size={16} />
        </button>
        <div className="brand">
          <img className="brand-mark" src={logoUrl} alt="" aria-hidden="true" />
          <span>Flying Free</span>
        </div>
        <div className="crumb">
          工作区 <span>/</span> <b>作品空间</b>
        </div>
        <div className="top-actions">
          <button type="button" className="ghost-btn" id="cwdBtn" title="作品目录（点击复制路径）" onClick={copyWorkDir}>
            <IconFolder size={14} />
            <span>作品目录</span>
            <span className="path">{appInfo?.workDirLabel ?? "~/flying-free"}</span>
          </button>
          <button type="button" className="ghost-btn" id="settingsBtn" onClick={() => setSettingsOpen(true)}>
            <IconSettings size={14} />
            <span>设置</span>
          </button>
        </div>
      </header>

      <ProjectSidebar
        projects={projects}
        activeId={projectId}
        sync={sync}
        onSelect={selectProject}
        onRefresh={() => void loadProjects()}
      />

      <PreviewCanvas
        key={projectId ?? "root"}
        projectId={projectId ?? ""}
        state={state}
        loading={loading}
        rootEmpty={rootEmpty}
        view={view}
        mode={mode}
        spec={spec}
        onSelectSpec={(next) => changeSpec({ ratio: next.ratio, resolution: next.resolution })}
        onSelectMode={(next) => {
          changeMode(next);
          changeDraft(null);
        }}
        onPreviewDraft={(id) => {
          changeMode("draft");
          changeDraft(id);
          if (window.innerWidth < 860) setRailCollapsed(true);
        }}
        onBackToWork={() => {
          changeMode("auto");
          changeDraft(null);
        }}
        onOpenFiles={() => setFilesOpen((open) => !open)}
        filesOpen={filesOpen}
      />

      <FilesDrawer
        open={filesDialogOpen}
        projectId={projectId ?? ""}
        state={state}
        onClose={() => setFilesOpen(false)}
        onPreviewDraft={(id) => {
          changeMode("draft");
          changeDraft(id);
          setFilesOpen(false);
        }}
        onPreviewVideo={() => {
          changeMode("video");
          changeDraft(null);
          setFilesOpen(false);
        }}
        onPreviewExport={(exportSpecKey) => {
          const parsed = parseSpecKey(exportSpecKey);
          if (parsed) changeSpec({ ratio: parsed.ratio, resolution: parsed.resolution });
          changeMode("video");
          changeDraft(null);
          setFilesOpen(false);
        }}
        onPreviewPage={() => {
          changeMode("page");
          changeDraft(null);
          setFilesOpen(false);
        }}
      />

      <ViewerSettings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onPickTheme={setTheme}
        appInfo={appInfo}
      />

      <div className={`v-toast${toast ? " is-show" : ""}`} role="status" aria-live="polite">
        {toast ?? ""}
      </div>
    </div>
  );
};
