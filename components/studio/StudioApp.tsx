"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useI18n } from "@/hooks/useI18n";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useSessionUiState } from "@/hooks/useSessionUiState";
import { useStreamingSelector, selectStreamingMessage } from "@/hooks/useStreamingSelector";
import { ModelSelector, type ModelSelectorOption } from "@/components/ModelSelector";
import type { AttachedImage } from "@/components/ChatInput";
import { ExtensionCustomPanel, ExtensionDialog } from "@/components/ChatWindow";
import { MessageView } from "@/components/MessageView";
import { ProjectTrustDialog, type ProjectTrustFailure } from "@/components/ProjectTrustDialog";
import { SettingsPanel } from "@/components/SettingsPanel";
import { ArchiveIcon } from "@/components/SidebarIcons";
import { StudioResultCard } from "@/components/studio/StudioResultCard";
import { StudioStageBar } from "@/components/studio/StudioStageBar";
import { StudioDraftsCard } from "@/components/studio/StudioDraftsCard";
import { StudioResearchCard } from "@/components/studio/StudioResearchCard";
import { StudioSubagentStrip } from "@/components/studio/StudioSubagentStrip";
import { StudioStagePanel } from "@/components/studio/StudioStagePanel";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import {
  readStudioInitialCwd,
  writeStudioInitialCwd,
  validateStudioCwd,
} from "@/lib/studio-initial-cwd";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { phaseLabel } from "@/lib/chat-phase-label";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { isHiddenCustomMessage } from "@/lib/message-display";
import { getLastSettingsSection, type SettingsSection } from "@/lib/settings-navigation";
import type { McpErrorResponse, ProjectTrustStatus } from "@/lib/api-types";
import type { SessionUiState } from "@/lib/session-ui-state-shared";
import type { AgentMessage, SessionInfo, ToolResultMessage, UserMessage } from "@/lib/types";

type StudioMode = "html" | "video";
type RailState = "idle" | "running" | "done" | "error";

const NEW_PROJECT = "__new__";
const NEW_PROJECT_DRAFT_KEY = "studio:new-project";

type IconName =
  | "spark"
  | "plus"
  | "template"
  | "refresh"
  | "check"
  | "gear"
  | "arrowLeft"
  | "chevron"
  | "code"
  | "play"
  | "shield"
  | "clock"
  | "chip"
  | "image"
  | "sidebar"
  | "stop";

function StudioIcon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className,
  };
  switch (name) {
    case "spark":
      return <svg {...props}><path d="m12 3 1.9 6.1L20 11l-6.1 1.9L12 19l-1.9-6.1L4 11l6.1-1.9z" /></svg>;
    case "plus":
      return <svg {...props}><path d="M12 5v14M5 12h14" /></svg>;
    case "template":
      return <svg {...props}><path d="M4 5h16v14H4zM8 5v14M4 9h4M4 15h4" /></svg>;
    case "refresh":
      return <svg {...props}><path d="M20 11a8 8 0 1 0-2.4 5.7M20 4v7h-7" /></svg>;
    case "check":
      return <svg {...props}><path d="m5 12.5 4.5 4.5L19 7" /></svg>;
    case "gear":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
        </svg>
      );
    case "arrowLeft":
      return <svg {...props}><path d="M19 12H5m0 0 6-6m-6 6 6 6" /></svg>;
    case "chevron":
      return <svg {...props}><path d="m4 6 4 4 4-4" /></svg>;
    case "code":
      return <svg {...props}><path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" /></svg>;
    case "play":
      return <svg {...props}><path d="m8 5 11 7-11 7z" /></svg>;
    case "shield":
      return <svg {...props}><path d="M12 3 4 7v6c0 4.6 3.4 7.7 8 8 4.6-.3 8-3.4 8-8V7zM8 12h8M12 8v8" /></svg>;
    case "clock":
      return <svg {...props}><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 1.6" /></svg>;
    case "chip":
      return (
        <svg {...props}>
          <rect x="5" y="5" width="14" height="14" rx="3" />
          <rect x="9" y="9" width="6" height="6" rx="1" />
          <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
        </svg>
      );
    case "image":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.6" />
          <path d="m4 17 4.5-4.5 3 3 3-3L20 17" />
        </svg>
      );
    case "sidebar":
      return <svg {...props}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></svg>;
    case "stop":
      return <svg {...props}><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" /></svg>;
  }
}

function promptTitle(text: string | undefined): string | null {
  const line = text
    ?.split("\n")
    .map((value) => value.trim())
    .find(Boolean);
  return line ? line.slice(0, 80) : null;
}

function sessionTitle(session: SessionInfo | null, fallback: string): string {
  if (!session) return fallback;
  const name = session.name?.trim();
  if (name) return name;
  return promptTitle(session.firstMessage) ?? fallback;
}

/**
 * The first thing the user typed, read from the live conversation. A just-created
 * session's summary file has no firstMessage yet, so its header names itself from
 * the prompt that is already in the transcript.
 */
function firstUserPrompt(messages: readonly AgentMessage[]): string | null {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const { content } = message as UserMessage;
    const text = typeof content === "string"
      ? content
      : content
        .filter((block) => block.type === "text")
        .map((block) => (block as { text: string }).text)
        .join("\n");
    const title = promptTitle(text);
    if (title) return title;
  }
  return null;
}

function relativeTime(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.round((then - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === "second") {
      return formatter.format(Math.round(seconds / size), unit);
    }
  }
  return formatter.format(0, "second");
}

function sessionArchived(state: SessionUiState, sessionId: string): boolean {
  return Boolean(state.sessions[sessionId]?.archivedAt);
}

/**
 * Whether a session belongs to a flying-free studio project the recent list
 * should show. Only projects created after the "flying-free-" folder-name
 * prefix was introduced (see studioProjectFolderName) qualify: their cwd's last
 * segment starts with that prefix. Older studio projects keep their original
 * stamp-only folder name and are intentionally excluded.
 */
function isStudioProjectSession(session: SessionInfo): boolean {
  if (!session.cwd) return false;
  const folder = session.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return folder.startsWith("flying-free-");
}

export function StudioApp() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedId = searchParams.get("session");
  const uiState = useSessionUiState();

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string>(requestedId ?? NEW_PROJECT);
  const [newCwd, setNewCwd] = useState<string | null>(null);
  // The folder the user chose once as the studio's base directory (localStorage).
  // Registered as an allowed root on every page load so a dev-server restart
  // never leaves project routes answering 403 "Access denied".
  const [initialCwd, setInitialCwd] = useState<string | null>(null);
  const [initialCwdPickerOpen, setInitialCwdPickerOpen] = useState(false);
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [initialCwdReady, setInitialCwdReady] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [settingsOpenAtHome, setSettingsOpenAtHome] = useState(false);
  const [projectTrust, setProjectTrust] = useState<ProjectTrustStatus | null>(null);
  const [projectTrustDialogOpen, setProjectTrustDialogOpen] = useState(false);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<ProjectTrustFailure | null>(null);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [sessionReloadKey, setSessionReloadKey] = useState(0);
  // Titles read from a session's live transcript, so a running new session whose
  // summary has no firstMessage yet still shows its prompt in the recent list.
  const [sessionTitles, setSessionTitles] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const rememberSessionTitle = useCallback((id: string, title: string) => {
    setSessionTitles((current) => (current[id] === title ? current : { ...current, [id]: title }));
  }, []);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    setActiveId(requestedId ?? NEW_PROJECT);
  }, [requestedId]);

  // Which projects are running right now, for the recent list's status marker.
  // /api/agent/running is the light endpoint the chat sidebar polls too.
  const [runningIds, setRunningIds] = useState<string[]>([]);

  const loadSessions = useCallback(async () => {
    try {
      const response = await fetch("/api/sessions?summary=1", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { sessions?: SessionInfo[]; runningSessionIds?: string[] };
      const list = (data.sessions ?? [])
        .filter((session) => session.relation?.kind !== "subagent" && session.relation?.kind !== "side")
        // Only flying-free studio projects belong in the recent list, never the
        // user's chat sessions. A studio project is identified by its `.pi`
        // marker (`studioMode`, set by the server) or, as a fallback for a
        // project whose marker is not written yet, by its folder name carrying
        // the "flying-free-" prefix.
        .filter(isStudioProjectSession)
        .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
      setSessions(list);
      if (Array.isArray(data.runningSessionIds)) setRunningIds(data.runningSessionIds);
      setSessionsError(null);
    } catch (error) {
      setSessionsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Refresh the running set on its own cadence: a project can start or finish
  // while this page sits idle, and the list should not need a manual reload.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const res = await fetch("/api/agent/running", { cache: "no-store" });
        if (res.ok) {
          const body = await res.json() as { runningSessionIds?: string[] };
          if (!cancelled) setRunningIds(body.runningSessionIds ?? []);
        }
      } catch { /* keep the previous set */ }
      if (!cancelled) timer = setTimeout(tick, 5000);
    };
    void tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeId) ?? null,
    [sessions, activeId],
  );

  // Archived projects leave the recent list, exactly like the home sidebar's
  // main tree; they stay reachable from flying-free's archive view.
  const visibleSessions = useMemo(
    () => sessions.filter((session) => !sessionArchived(uiState.state, session.id)),
    [sessions, uiState.state],
  );

  const refreshSessions = useCallback(() => {
    void loadSessions();
  }, [loadSessions]);

  // Each studio project gets its own folder under the home directory (never the
  // flying-free checkout), named "<timestamp>-<random>", so generated files stay out
  // of the repo. The folder is created lazily on the first generate; its promise
  // is cached so retries and React's strict-mode double call reuse that one folder
  // instead of littering home with empty duplicates.
  const newProjectCwdRef = useRef<Promise<string | null> | null>(null);
  // The project folder is created lazily, the first time the user asks to
  // generate, rather than when the new-project screen opens — so opening the
  // studio (or clicking "New project") never litters home with empty folders.
  const ensureNewProjectCwd = useCallback((): Promise<string | null> => {
    if (newProjectCwdRef.current) return newProjectCwdRef.current;
    const promise = fetch("/api/studio/cwd", { method: "POST" })
      .then((response) => (response.ok ? response.json() as Promise<{ cwd?: string }> : null))
      .then((data) => data?.cwd ?? null)
      .catch(() => null);
    newProjectCwdRef.current = promise;
    void promise.then((cwd) => {
      if (cwd) setNewCwd(cwd);
    });
    return promise;
  }, []);
  useEffect(() => {
    // Entering the new-project screen starts clean and creates nothing yet.
    newProjectCwdRef.current = null;
    if (activeId === NEW_PROJECT) setNewCwd(null);
  }, [activeId]);

  // Re-register the remembered base folder as an allowed root on every load.
  // Allowed roots are in-memory (lib/allowed-roots.ts), so without this a restart
  // would make project routes answer 403 "Access denied" until the folder gains a
  // session. Validating it here makes the studio usable immediately.
  useEffect(() => {
    const remembered = readStudioInitialCwd();
    if (!remembered) {
      setInitialCwdReady(true);
      return;
    }
    let cancelled = false;
    void validateStudioCwd(remembered).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setInitialCwd(result.cwd);
      } else {
        // The folder is gone or unreadable: forget it so the guide reappears.
        writeStudioInitialCwd(null);
        setInitialCwd(null);
      }
      setInitialCwdReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseInitialCwd = useCallback(async (cwd: string) => {
    setInitialCwdError(null);
    const result = await validateStudioCwd(cwd);
    if (!result.ok) {
      setInitialCwdError(result.error);
      return;
    }
    writeStudioInitialCwd(result.cwd);
    setInitialCwd(result.cwd);
    setInitialCwdPickerOpen(false);
    notify(t("studio.initialCwd.saved"));
  }, [notify, t]);

  const selectSession = useCallback((id: string) => {
    setActiveId(id);
    if (requestedId !== id) router.replace(`/studio?session=${encodeURIComponent(id)}`, { scroll: false });
  }, [requestedId, router]);

  const startNewProject = useCallback(() => {
    setActiveId(NEW_PROJECT);
    if (requestedId !== null) router.replace("/studio", { scroll: false });
  }, [requestedId, router]);

  const archiveSession = useCallback(async (id: string) => {
    const ok = await uiState.apply({ action: "set", ids: [id], archived: true });
    if (!ok) return;
    setSessions((current) => current.filter((session) => session.id !== id));
    if (id === activeId) startNewProject();
    notify(t("studio.toast.archived"));
  }, [uiState, activeId, startNewProject, notify, t]);

  const handleSessionCreated = useCallback((created: SessionInfo) => {
    setSessions((current) => [created, ...current.filter((session) => session.id !== created.id)]);
    setDrafts((current) => {
      const draft = current[NEW_PROJECT];
      if (draft === undefined) return current;
      const next = { ...current, [created.id]: draft };
      delete next[NEW_PROJECT];
      return next;
    });
    setActiveId(created.id);
    router.replace(`/studio?session=${encodeURIComponent(created.id)}`, { scroll: false });
    void loadSessions();
  }, [loadSessions, router]);

  // The current project's folder. A new project that has not generated yet has
  // none, so the chosen working folder stands in — it is the project the new one
  // is created in. Never fall back to another session's folder, which may be a
  // since-deleted studio folder and would make the project-trust read 403.
  const settingsCwd = activeId === NEW_PROJECT
    ? newCwd ?? initialCwd
    : (activeSession?.cwd ?? null);

  useEffect(() => {
    setProjectTrust(null);
    setProjectTrustDialogOpen(false);
    setProjectTrustError(null);
    if (!settingsCwd) return;

    const controller = new AbortController();
    fetch(`/api/project-trust?cwd=${encodeURIComponent(settingsCwd)}`, { signal: controller.signal })
      .then(async (response) => {
        // 403 (folder deleted or no longer browsable) / 404 is an expected state
        // for a stale studio folder, not an error: leave the trust status empty.
        if (response.status === 403 || response.status === 404) {
          setProjectTrust(null);
          return;
        }
        setProjectTrust(await readJsonOrThrow<ProjectTrustStatus>(response));
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("Failed to load project trust:", error);
      });
    return () => controller.abort();
  }, [settingsCwd]);

  const openSettings = useCallback(() => {
    setSettingsOpenAtHome(true);
    setSettingsSection(getLastSettingsSection(settingsCwd));
  }, [settingsCwd]);

  const handleTrustProject = useCallback(async () => {
    if (!settingsCwd || projectTrustBusy) return;
    setProjectTrustBusy(true);
    setProjectTrustError(null);
    try {
      const response = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: settingsCwd }),
      });
      const data = await response.json() as ProjectTrustStatus & Partial<McpErrorResponse>;
      if (!response.ok || data.error) {
        setProjectTrustError({ error: data.error ?? `HTTP ${response.status}`, ...(data.reason ? { reason: data.reason } : {}) });
        return;
      }
      setProjectTrust(data);
      setProjectTrustDialogOpen(false);
      setModelsRefreshKey((key) => key + 1);
      setSessionReloadKey((key) => key + 1);
    } catch (error) {
      setProjectTrustError({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setProjectTrustBusy(false);
    }
  }, [projectTrustBusy, settingsCwd]);

  const draft = drafts[activeId] ?? "";
  // Unified pipeline: every project builds an HTML page first; an MP4 is an
  // optional export step, not a separate project type.
  const mode: StudioMode = "html";
  const pendingLabel = activeId === NEW_PROJECT
    ? t("studio.prepare")
    : sessionsLoading
      ? t("studio.loading")
      : t("studio.loadFailed");

  return (
    <>
      {initialCwdReady && !initialCwd && (
        <div className="studio-initial-cwd-overlay" role="dialog" aria-modal="true" aria-labelledby="studio-initial-cwd-title">
          <div className="studio-initial-cwd-card">
            <span className="studio-initial-cwd-icon"><StudioIcon name="template" size={22} /></span>
            <div className="studio-initial-cwd-title" id="studio-initial-cwd-title">{t("studio.initialCwd.title")}</div>
            <p className="studio-initial-cwd-text">{t("studio.initialCwd.guide")}</p>
            <button
              type="button"
              className="studio-initial-cwd-primary"
              onClick={() => {
                setInitialCwdError(null);
                setInitialCwdPickerOpen(true);
              }}
            >
              {t("studio.initialCwd.choose")}
            </button>
          </div>
        </div>
      )}
      <div className={`studio-root${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}>
        <header className="studio-topbar">
          <button
            type="button"
            className="studio-icon-button studio-sidebar-toggle"
            title={t(sidebarCollapsed ? "studio.sidebar.show" : "studio.sidebar.hide")}
            aria-label={t(sidebarCollapsed ? "studio.sidebar.show" : "studio.sidebar.hide")}
            aria-expanded={!sidebarCollapsed}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            <StudioIcon name="sidebar" size={16} />
          </button>
          <div className="studio-brand">
            <span className="studio-brand-mark"><StudioIcon name="spark" size={17} /></span>
            <span>Flying Free</span>
          </div>
          <div className="studio-crumb">
            {t("studio.crumb.workspace")} / <b>{t("studio.crumb.page")}</b>
          </div>
          <div className="studio-top-actions">
            <button
              type="button"
              className="studio-ghost-button"
              title={initialCwd ?? t("studio.initialCwd.title")}
              onClick={() => {
                setInitialCwdError(null);
                setInitialCwdPickerOpen(true);
              }}
            >
              <StudioIcon name="template" size={15} />
              {t("studio.initialCwd.button")}
            </button>
            <button type="button" className="studio-ghost-button" onClick={openSettings}>
              <StudioIcon name="gear" size={15} />
              {t("studio.settings")}
            </button>
          </div>
        </header>

        <aside className="studio-sidebar">
          <div className="studio-side-scroll">
            <button type="button" className="studio-new-project" onClick={startNewProject}>
              <StudioIcon name="plus" size={16} />
              {t("studio.newProject")}
            </button>
            <div className="studio-recent">
              <div className="studio-section-row">
                <div className="studio-side-label">{t("studio.recent")}</div>
                <button
                  type="button"
                  className="studio-tiny-button"
                  title={t("studio.refreshProjects")}
                  aria-label={t("studio.refreshProjects")}
                  onClick={() => {
                    void loadSessions();
                    notify(t("studio.toast.refreshed"));
                  }}
                >
                  <StudioIcon name="refresh" size={14} />
                </button>
              </div>
              <div className="studio-history">
                {visibleSessions.map((session) => {
                  const isActive = session.id === activeId;
                  const isSessionRunning = runningIds.includes(session.id);
                  return (
                    <div
                      key={session.id}
                      className={`studio-history-item${isActive ? " is-active" : ""}`}
                    >
                      <button
                        type="button"
                        className="studio-history-main"
                        aria-current={isActive ? "true" : undefined}
                        title={isSessionRunning ? t("studio.history.running") : t("studio.history.finished")}
                        onClick={() => selectSession(session.id)}
                      >
                        <i
                          className={`studio-history-dot${isSessionRunning ? " is-running" : ""}`}
                          aria-hidden="true"
                        />
                        <span className="studio-history-title">
                          {sessionTitles[session.id] ?? sessionTitle(session, t("studio.project.untitled"))}
                        </span>
                      </button>
                      <span className="studio-history-side">
                        {isSessionRunning ? (
                          <span className="studio-history-running">{t("studio.history.running")}</span>
                        ) : (
                          <span className="studio-history-meta">{formatShortRelativeTime(session.modified, locale)}</span>
                        )}
                        <button
                          type="button"
                          className="studio-history-action"
                          title={t("studio.archive")}
                          aria-label={t("studio.archive")}
                          onClick={() => void archiveSession(session.id)}
                        >
                          <ArchiveIcon size={13} />
                        </button>
                      </span>
                    </div>
                  );
                })}
                {!sessionsLoading && visibleSessions.length === 0 && !sessionsError && (
                  <div className="studio-history-empty">{t("studio.sessions.empty")}</div>
                )}
                {sessionsError && (
                  <div className="studio-history-empty">{t("studio.loadFailed")}</div>
                )}
              </div>
            </div>
          </div>
        </aside>

        <StudioWorkspace
          key={`${activeId}:${sessionReloadKey}`}
          session={activeSession}
          isNewProject={activeId === NEW_PROJECT}
          newSessionCwd={activeId === NEW_PROJECT ? newCwd : null}
          resolveNewSessionCwd={activeId === NEW_PROJECT ? ensureNewProjectCwd : undefined}
          onNewSessionCwdResolved={setNewCwd}
          draft={draft}
          mode={mode}
          workingCwd={initialCwd}
          workingCwdReady={initialCwdReady}
          pendingLabel={pendingLabel}
          pendingFailed={!sessionsLoading && activeId !== NEW_PROJECT && !activeSession}
          modelsRefreshKey={modelsRefreshKey}
          onDraftChange={(value) => setDrafts((current) => ({ ...current, [activeId]: value }))}
          onSessionCreated={handleSessionCreated}
          onSessionsChanged={refreshSessions}
          onSessionTitle={rememberSessionTitle}
          rememberedTitle={activeSession ? sessionTitles[activeSession.id] : undefined}
        />
      </div>

      {settingsSection && (
        <SettingsPanel
          cwd={settingsCwd}
          sessionId={activeSession?.id ?? null}
          initialSection={settingsSection}
          openAtHome={settingsOpenAtHome}
          quoteSelectionEnabled={false}
          onQuoteSelectionChange={() => {}}
          projectTrust={projectTrust}
          onClose={() => {
            setSettingsSection(null);
            setSettingsOpenAtHome(false);
            setModelsRefreshKey((key) => key + 1);
          }}
          onSessionReloaded={() => {
            setSessionReloadKey((key) => key + 1);
            void loadSessions();
          }}
        />
      )}

      {projectTrustDialogOpen && settingsCwd && (
        <ProjectTrustDialog
          cwd={settingsCwd}
          busy={projectTrustBusy}
          error={projectTrustError}
          onCancel={() => {
            if (!projectTrustBusy) setProjectTrustDialogOpen(false);
          }}
          onConfirm={() => void handleTrustProject()}
          onStatus={setProjectTrust}
        />
      )}

      {initialCwdPickerOpen && (
        <DirectoryPicker
          initialPath={initialCwd ?? undefined}
          busy={false}
          error={initialCwdError}
          onCancel={() => {
            setInitialCwdPickerOpen(false);
            setInitialCwdError(null);
          }}
          onSelect={(path) => void chooseInitialCwd(path)}
        />
      )}

      <div className="studio-toast" data-show={toast !== null ? "true" : "false"} role="status" aria-live="polite">
        <span aria-hidden="true">✓</span>
        <span>{toast ?? ""}</span>
      </div>
    </>
  );
}

interface StudioWorkspaceProps {
  session: SessionInfo | null;
  isNewProject: boolean;
  newSessionCwd: string | null;
  resolveNewSessionCwd?: () => Promise<string | null>;
  onNewSessionCwdResolved?: (cwd: string) => void;
  draft: string;
  mode: StudioMode;
  /** The working folder the person chose: every project is created inside it. */
  workingCwd: string | null;
  /** False while the remembered working folder is still being re-registered. */
  workingCwdReady: boolean;
  pendingLabel: string;
  pendingFailed: boolean;
  modelsRefreshKey: number;
  onDraftChange: (value: string) => void;
  onSessionCreated: (session: SessionInfo) => void;
  onSessionsChanged: () => void;
  onSessionTitle: (id: string, title: string) => void;
  /** The title the page remembers for this session (set by a rename). */
  rememberedTitle?: string;
}

function StudioWorkspace(props: StudioWorkspaceProps) {
  const { t } = useI18n();
  // A new project cannot exist before a working folder does: the workspace reads
  // the model scope and the project's own settings from that folder, so mounting
  // one without it asked /api/models with no cwd and showed the refusal. The
  // chosen folder is therefore a precondition, not a label — the page shows the
  // picker until there is one. An existing session already carries its own.
  const ready = props.session !== null
    || (props.isNewProject && props.workingCwdReady && props.workingCwd !== null);
  if (!ready) {
    return (
      <>
        <main className="studio-workspace">
          <div className="studio-workspace-head">
            <div className="studio-workspace-title">
              <h1>{t("studio.project.untitled")}</h1>
            </div>
          </div>
          <div className="studio-canvas">
            <section className="studio-empty" aria-live="polite">
              <div>
                <div className="studio-empty-icon"><StudioIcon name="clock" size={21} /></div>
                <h3>{props.pendingFailed ? t("studio.loadFailed") : props.pendingLabel}</h3>
                {props.pendingFailed && <p>{t("studio.loadFailed")}</p>}
              </div>
            </section>
          </div>
        </main>
        <aside className="studio-rail" />
      </>
    );
  }
  return <StudioSessionWorkspace {...props} />;
}

function StudioSessionWorkspace({
  session,
  isNewProject,
  newSessionCwd,
  resolveNewSessionCwd,
  onNewSessionCwdResolved,
  workingCwd,
  draft,
  mode,
  modelsRefreshKey,
  onDraftChange,
  onSessionCreated,
  onSessionsChanged,
  onSessionTitle,
  rememberedTitle,
}: StudioWorkspaceProps) {
  const { t, locale } = useI18n();
  const {
    loading, error, messages, activeToolResults, toolClocks, entryIds, messageKeys, streamingStore,
    activeLeafId, historyCursor, hasEarlierMessages,
    agentRunning, modelNames, modelList, modelError, missingCwd, allModelList, isModelScopeActive,
    displayModel, modelSwitching, isCompacting, queuedMessages, notices,
    isAutoModelSelection, defaultModel, agentPhase, sessionIdRef, scrollContainerRef,
    handleSend, handleAbort, handleModelChange, handleSetDefaultModel, loadAllModels, loadContext,
    extensionDialog, waitingExtensionDialogCount, extensionCustomUi, waitingExtensionCustomUiCount,
    respondToExtensionUi, sendExtensionCustomInput,
  } = useAgentSession({
    session,
    newSessionCwd: isNewProject ? newSessionCwd : null,
    // The project folder is created on the first send, so before that the
    // chosen working folder is the project the model list scopes to.
    modelCwd: workingCwd,
    newSessionDraftKey: isNewProject ? NEW_PROJECT_DRAFT_KEY : null,
    resolveNewSessionCwd: isNewProject ? resolveNewSessionCwd : undefined,
    onNewSessionCwdResolved,
    onSessionCreated,
    onAgentEnd: onSessionsChanged,
    modelsRefreshKey,
    t,
  });

  const streamingMessage = useStreamingSelector(streamingStore, selectStreamingMessage);
  const hasConversation = messages.length > 0 || Boolean(streamingMessage);
  const isRunning = agentRunning;
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const historyAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const queuedCount = queuedMessages.steering.length + queuedMessages.followUp.length;
  const phase = phaseLabel(agentPhase, t, isCompacting, queuedCount);
  const sessionId = session?.id ?? sessionIdRef.current ?? undefined;
  const cwd = session?.cwd ?? newSessionCwd ?? undefined;
  const firstPrompt = useMemo(() => firstUserPrompt(messages), [messages]);
  const fallbackTitle = t("studio.project.untitled");
  const derivedTitle = sessionTitle(session, firstPrompt ?? fallbackTitle);
  const title = rememberedTitle?.trim() || derivedTitle;
  const meta = isNewProject ? t("studio.meta.now") : relativeTime(session?.modified, locale);
  const composerDraft = draft;
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  // Images the person attaches to the prompt; pi passes them to the model as
  // prompt images, so a screenshot or a reference can drive the generation.
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  // Text documents (TXT / Markdown) attached as extra source material for research.
  const [attachedDocs, setAttachedDocs] = useState<Array<{ name: string; text: string }>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  const addDocs = useCallback((files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const ext = file.name.toLowerCase().split(".").pop() ?? "";
      if (!["txt", "md", "markdown", "text"].includes(ext)) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === "string" ? reader.result : "";
        if (!text.trim()) return;
        setAttachedDocs((current) => [...current, { name: file.name, text }]);
      };
      reader.readAsText(file);
    }
  }, []);

  const removeDoc = useCallback((name: string) => {
    setAttachedDocs((current) => {
      const index = current.findIndex((doc) => doc.name === name);
      if (index < 0) return current;
      return [...current.slice(0, index), ...current.slice(index + 1)];
    });
  }, []);

  const addImages = useCallback((files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      const previewUrl = URL.createObjectURL(file);
      const entry: AttachedImage = { data: "", mimeType: file.type, previewUrl };
      setAttachedImages((current) => [...current, entry]);
      // Fill this entry's base64 once the file is read; match by its object URL.
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.slice(result.indexOf(",") + 1);
        setAttachedImages((current) => current.map((image) =>
          image.previewUrl === previewUrl ? { ...image, data: base64 } : image,
        ));
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const removeImage = useCallback((previewUrl: string) => {
    setAttachedImages((current) => {
      const target = current.find((image) => image.previewUrl === previewUrl);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((image) => image.previewUrl !== previewUrl);
    });
  }, []);

  // Renaming: a video project has no firstMessage, so its header falls back to
  // "未命名项目" until the person names it. Click the title to rename.
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const commitRename = useCallback(async () => {
    const next = nameDraft.trim();
    setRenaming(false);
    if (!sessionId || !next || next === title) return;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (res.ok) onSessionTitle(sessionId, next);
    } catch {
      // Keep the old title; the person can try again.
    }
  }, [nameDraft, sessionId, title, onSessionTitle]);
  const startRename = useCallback(() => {
    if (!sessionId) return;
    setNameDraft(title === fallbackTitle ? "" : title);
    setRenaming(true);
  }, [sessionId, title, fallbackTitle]);

  // A running session's summary has no firstMessage yet; surface the prompt from
  // the live transcript so the recent-projects row is named like the header.
  useEffect(() => {
    if (sessionId && firstPrompt) onSessionTitle(sessionId, firstPrompt);
  }, [sessionId, firstPrompt, onSessionTitle]);

  const toolResultsMap = useMemo(() => {
    const map = new Map(activeToolResults);
    for (const message of messages) {
      if (message.role === "toolResult") {
        map.set((message as ToolResultMessage).toolCallId, message as ToolResultMessage);
      }
    }
    return map;
  }, [activeToolResults, messages]);

  const modelOptions = useMemo<ModelSelectorOption[]>(() => {
    if (modelList.length > 0) {
      return modelList.map((model) => ({
        provider: model.provider,
        providerName: model.providerName,
        modelId: model.id,
        name: model.name,
      }));
    }
    return Object.entries(modelNames).map(([modelId, name]) => ({
      provider: displayModel?.provider ?? "unknown",
      modelId,
      name,
    }));
  }, [displayModel?.provider, modelList, modelNames]);

  const allModelOptions = useMemo<ModelSelectorOption[] | null>(() => (
    allModelList?.map((model) => ({
      provider: model.provider,
      providerName: model.providerName,
      modelId: model.id,
      name: model.name,
    })) ?? null
  ), [allModelList]);

  const submitPrompt = useCallback(async () => {
    const text = composerDraft.trim();
    const images = attachedImages.filter((image) => image.data);
    if ((!text && images.length === 0) || loading) return;
    onDraftChange("");
    setAttachedImages((current) => {
      current.forEach((image) => URL.revokeObjectURL(image.previewUrl));
      return [];
    });
    setAttachedDocs([]);
    // A brand-new project has no folder yet: create it now, on the first
    // generate, so merely opening the studio never leaves empty folders behind.
    let targetCwd = cwd;
    if (!targetCwd && resolveNewSessionCwd) {
      targetCwd = (await resolveNewSessionCwd()) ?? undefined;
    }
    // Record the mode as the project's AGENTS.md (system context) before the
    // session starts, so the agent reads it in its system prompt.
    if (targetCwd) {
      try {
        await fetch("/api/studio/instructions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: targetCwd, mode }),
        });
      } catch {
        // Best effort: the generation still runs with the raw prompt.
      }
    }
    // Save the attached images into the project's assets/ so the generated page
    // can use them; a chat-only image is gone by the time the page is built. The
    // skill tells the agent that reference images live there.
    if (targetCwd && (images.length || attachedDocs.length)) {
      try {
        await fetch("/api/studio/assets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: targetCwd,
            images: images.map((image) => ({ data: image.data, mimeType: image.mimeType })),
            documents: attachedDocs.map((doc) => ({ name: doc.name, text: doc.text })),
          }),
        });
      } catch {
        // The prompt still goes out with the image blocks attached.
      }
    }
    await handleSend(text, images.length ? images : undefined);
  }, [composerDraft, attachedImages, attachedDocs, cwd, handleSend, loading, mode, onDraftChange, resolveNewSessionCwd]);

  const failed = Boolean(error || missingCwd || modelError);

  const loadEarlier = useCallback(async () => {
    const sid = session?.id ?? sessionIdRef.current;
    if (!sid || !historyCursor || loadingEarlier) return;
    const container = scrollContainerRef.current;
    historyAnchorRef.current = container
      ? { height: container.scrollHeight, top: container.scrollTop }
      : null;
    setLoadingEarlier(true);
    try {
      const context = await loadContext(sid, activeLeafId, historyCursor, { tail: 200 });
      if (!context) historyAnchorRef.current = null;
    } finally {
      setLoadingEarlier(false);
    }
  }, [activeLeafId, historyCursor, loadContext, loadingEarlier, scrollContainerRef, session?.id, sessionIdRef]);

  useLayoutEffect(() => {
    const anchor = historyAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    historyAnchorRef.current = null;
    container.scrollTop = anchor.top + (container.scrollHeight - anchor.height);
  }, [messages.length, scrollContainerRef]);

  const railState: RailState = failed
    ? "error"
    : isRunning
      ? "running"
      : hasConversation
        ? "done"
        : "idle";
  const statusLabel = railState === "error"
    ? t("studio.state.error")
    : railState === "running"
      ? t("studio.state.running")
      : railState === "done"
        ? t("studio.state.done")
        : t("studio.state.idle");


  const canStop = isRunning && !composerDraft.trim();
  const canSubmit = composerDraft.trim().length > 0 || attachedImages.some((image) => image.data) || attachedDocs.length > 0;
  const submitLabel = canStop
    ? t("chat.stop")
    : isRunning
      ? t("chat.send")
      : t("studio.generate");
  const submitIcon: IconName = canStop ? "stop" : "spark";

  const handleSubmit = () => {
    if (canStop) {
      void handleAbort();
      return;
    }
    if (canSubmit) void submitPrompt();
  };

  const composer = (
    <section
      className="studio-prompt-card"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        addImages(event.dataTransfer.files);
      }}
    >
      {attachedImages.length > 0 && (
        <div className="studio-attachments">
          {attachedImages.map((image) => (
            <div className="studio-attachment" key={image.previewUrl}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.previewUrl} alt="" />
              <button
                type="button"
                className="studio-attachment-remove"
                title={t("studio.attachment.remove")}
                aria-label={t("studio.attachment.remove")}
                onClick={() => removeImage(image.previewUrl)}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {attachedDocs.length > 0 && (
        <div className="studio-docs">
          {attachedDocs.map((doc) => (
            <span className="studio-doc" key={doc.name}>
              <StudioIcon name="code" size={12} />
              {doc.name}
              <button
                type="button"
                className="studio-doc-remove"
                title={t("studio.attachment.remove")}
                aria-label={t("studio.attachment.remove")}
                onClick={() => removeDoc(doc.name)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={composerRef}
        aria-label={t("studio.promptLabel")}
        placeholder={t(mode === "video" ? "studio.promptPlaceholder.video" : "studio.promptPlaceholder.html")}
        value={composerDraft}
        disabled={loading}
        onChange={(event) => onDraftChange(event.target.value)}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
          if (!files.length) return;
          event.preventDefault();
          addImages(files);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          handleSubmit();
        }}
      />
      <div className="studio-prompt-footer">
        <div className="studio-prompt-tools">
          <button
            type="button"
            className="studio-attach"
            title={t("studio.attachment.add")}
            aria-label={t("studio.attachment.add")}
            disabled={loading}
            onClick={() => fileInputRef.current?.click()}
          >
            <StudioIcon name="image" size={15} />
          </button>
          <button
            type="button"
            className="studio-attach"
            title={t("studio.attachment.addDoc")}
            aria-label={t("studio.attachment.addDoc")}
            disabled={loading}
            onClick={() => docInputRef.current?.click()}
          >
            <StudioIcon name="code" size={15} />
          </button>
          <input
            ref={docInputRef}
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files?.length) addDocs(event.target.files);
              event.target.value = "";
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files?.length) addImages(event.target.files);
              event.target.value = "";
            }}
          />
          <div className="studio-model-root">
            <ModelSelector
              options={modelOptions}
              value={displayModel}
              onChange={handleModelChange}
              onReselect={handleModelChange}
              busy={modelSwitching}
              isAutoSelection={isAutoModelSelection}
              defaultValue={defaultModel}
              onSetDefault={handleSetDefaultModel}
              allOptions={allModelOptions}
              onShowAll={isModelScopeActive ? () => { void loadAllModels(); } : undefined}
              ariaLabel={t("studio.selectModel")}
            />
          </div>
          </div>
        <button
          type="button"
          className={`studio-generate${canStop ? " is-running" : ""}`}
          onClick={handleSubmit}
          disabled={!canStop && !canSubmit}
        >
          <StudioIcon name={submitIcon} size={14} />
          {submitLabel}
        </button>
      </div>
      {missingCwd && <p className="studio-model-error">{t("chat.cwdMissingBody", { cwd: missingCwd })}</p>}
      {modelError && <p className="studio-model-error">{modelError}</p>}
    </section>
  );

  const noticesView = notices.length > 0 ? (
    <div className="studio-notices" aria-live="polite">
      {notices.map((notice) => (
        <div key={notice.id} className={`studio-notice is-${notice.type}`}>{notice.message}</div>
      ))}
    </div>
  ) : null;

  if (loading) {
    return (
      <>
        <main className="studio-workspace">
          <div className="studio-workspace-head">
            <div className="studio-workspace-title">
              {renaming ? (
                <input
                  className="studio-title-input"
                  value={nameDraft}
                  autoFocus
                  placeholder={t("studio.project.renamePlaceholder")}
                  aria-label={t("studio.project.rename")}
                  onChange={(event) => setNameDraft(event.target.value)}
                  onBlur={() => { void commitRename(); }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") { event.preventDefault(); void commitRename(); }
                    if (event.key === "Escape") setRenaming(false);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="studio-title-button"
                  title={t("studio.project.rename")}
                  onClick={startRename}
                >
                  {title}
                </button>
              )}
            </div>
            <span className="studio-workspace-meta">{meta}</span>
          </div>
          <div className="studio-canvas">
            <section className="studio-empty" aria-live="polite">
              <div>
                <div className="studio-empty-icon"><StudioIcon name="clock" size={21} /></div>
                <h3>{t("studio.loading")}</h3>
              </div>
            </section>
          </div>
        </main>
        <aside className="studio-rail" />
      </>
    );
  }

  if (error) {
    return (
      <>
        <main className="studio-workspace">
          <div className="studio-workspace-head">
            <div className="studio-workspace-title">
              <h1>{title}</h1>
            </div>
          </div>
          <div className="studio-canvas">
            <section className="studio-empty" aria-live="polite">
              <div>
                <div className="studio-empty-icon"><StudioIcon name="shield" size={21} /></div>
                <h3>{t("studio.loadFailed")}</h3>
                <p>{error}</p>
              </div>
            </section>
          </div>
        </main>
        <aside className="studio-rail" />
      </>
    );
  }

  return (
    <>
      <main className="studio-workspace">
        <div className="studio-workspace-head">
          <div className="studio-workspace-title">
            <h1>{title}</h1>
            <span className="studio-status-pill">
              <i className="studio-status-dot" aria-hidden="true" />
              {isRunning ? statusLabel : t("studio.autosave")}
            </span>
          </div>
          <span className="studio-workspace-meta">{meta}</span>
        </div>
        <StudioStageBar cwd={cwd ?? null} isRunning={isRunning} />

        {hasConversation ? (
          <div className="studio-canvas is-chat">
            <div className="studio-transcript" ref={scrollContainerRef}>
              <div className="studio-transcript-inner">
                {hasEarlierMessages && (
                  <button
                    type="button"
                    className="studio-transcript-more"
                    disabled={loadingEarlier}
                    onClick={() => { void loadEarlier(); }}
                  >
                    {loadingEarlier ? t("studio.loadingEarlier") : t("studio.loadEarlier")}
                  </button>
                )}
                {messages.map((message, index) => {
                  if (isHiddenCustomMessage(message)) return null;
                  return (
                    <MessageView
                      key={messageKeys[index] ?? `studio-message-${index}`}
                      message={message}
                      toolResults={toolResultsMap}
                      toolClocks={toolClocks}
                      modelNames={modelNames}
                      cwd={cwd}
                      sessionId={sessionId}
                      entryId={entryIds[index]}
                    />
                  );
                })}
                {streamingMessage && (
                  <MessageView
                    key="studio-streaming"
                    message={streamingMessage}
                    isStreaming
                    toolResults={toolResultsMap}
                    toolClocks={toolClocks}
                    modelNames={modelNames}
                    cwd={cwd}
                    sessionId={sessionId}
                  />
                )}
                <StudioSubagentStrip sessionId={sessionId} isRunning={isRunning} />
                {isRunning && !streamingMessage && (
                  <div className="studio-transcript-status">
                    <span className="studio-phase-spinner" aria-hidden="true" />
                    <span>{phase ?? t("studio.state.running")}</span>
                    {queuedCount > 0 && <span>{t("chat.queued", { count: queuedCount })}</span>}
                  </div>
                )}
                {noticesView}
              </div>
            </div>
            <div className="studio-composer-dock">{composer}</div>
          </div>
        ) : (
          <div className="studio-canvas">
            <section className="studio-intro">
              <div className="studio-eyebrow"><StudioIcon name="spark" size={14} />{t("studio.eyebrow")}</div>
              <h2>{t("studio.heading")}</h2>
              <p>{t("studio.intro")}</p>
            </section>

            {composer}
            {noticesView}
          </div>
        )}

        {/* Extension dialogs (ask_user, select/confirm/input, custom panels) sit
            above the workspace exactly as in the main chat, so an extension that
            asks the user something is answered here too. */}
        {extensionDialog && (
          <ExtensionDialog
            key={extensionDialog.id}
            request={extensionDialog}
            waitingCount={waitingExtensionDialogCount}
            onRespond={respondToExtensionUi}
          />
        )}
        {extensionCustomUi && (
          <ExtensionCustomPanel
            key={extensionCustomUi.id}
            request={extensionCustomUi}
            waitingCount={waitingExtensionCustomUiCount}
            onInput={sendExtensionCustomInput}
          />
        )}
      </main>

      <aside className="studio-rail">
        <StudioStagePanel
          cwd={cwd ?? null}
          sessionId={sessionId}
          isRunning={isRunning}
          result={(
            <StudioResultCard
              cwd={cwd ?? null}
              sessionId={sessionId}
              title={title}
              isRunning={isRunning}
              onAskAboutFrame={(index) => {
                const prefix = t("studio.editFramePrefix", { index });
                const current = composerDraft.trim();
                onDraftChange(current ? `${prefix} ${current}` : prefix);
                requestAnimationFrame(() => {
                  composerRef.current?.focus();
                  const len = composerRef.current?.value.length ?? 0;
                  composerRef.current?.setSelectionRange(len, len);
                });
              }}
            />
          )}
          research={<StudioResearchCard cwd={cwd ?? null} isRunning={isRunning} />}
          drafts={(
            <StudioDraftsCard
              cwd={cwd ?? null}
              isRunning={isRunning}
              onPick={(text) => { onDraftChange(text); }}
            />
          )}
        />
      </aside>
    </>
  );
}
