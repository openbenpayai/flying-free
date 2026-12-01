"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { StudioFilesPanel } from "@/components/studio/StudioFilesPanel";
import { STUDIO_STAGE_PICK } from "@/components/studio/StudioStageBar";
import { encodeFilePathForApi, joinFilePath } from "@/lib/file-paths";
import type { StudioStage } from "@/lib/studio-cwd";

interface StudioStagePanelProps {
  cwd: string | null;
  sessionId?: string;
  isRunning: boolean;
  /** Rendered deliverable (page preview / video player), shown in the stage area. */
  result: React.ReactNode;
  /** Research lanes card, shown during the research stage. */
  research: React.ReactNode;
  /** Draft comparison card, shown during the drafts stage. */
  drafts: React.ReactNode;
}

const STAGE_TAB: Record<StudioStage, "stage" | "research" | "drafts" | "files"> = {
  brief: "stage",
  research: "research",
  drafts: "drafts",
  preview: "stage",
  export: "stage",
};

type Tab = "stage" | "research" | "drafts" | "files";

/**
 * The right-hand workbench: a canvas for the current stage (deliverable, research,
 * drafts) with the file list kept one tab away, instead of a file browser that makes
 * you hunt for the artifact.
 */
export function StudioStagePanel({ cwd, sessionId, isRunning, result, research, drafts }: StudioStagePanelProps) {
  const { t } = useI18n();
  const [stage, setStage] = useState<StudioStage>("brief");
  const [tab, setTab] = useState<Tab | null>(null);
  // Advanced users can inspect the raw stage artifacts without leaving the canvas.
  const [rawOpen, setRawOpen] = useState(false);
  const [raw, setRaw] = useState<{ name: string; text: string } | null>(null);

  const openRaw = useCallback(async (name: string) => {
    if (!cwd) return;
    try {
      const params = new URLSearchParams({ type: "read" });
      if (sessionId) params.set("sessionId", sessionId);
      const res = await fetch(`/api/files/${encodeFilePathForApi(joinFilePath(cwd, name))}?${params.toString()}`);
      if (!res.ok) { setRaw({ name, text: `(${res.status})` }); return; }
      const body = await res.json() as { content?: string };
      setRaw({ name, text: body.content ?? "" });
    } catch (error) {
      setRaw({ name, text: String(error) });
    }
  }, [cwd, sessionId]);

  useEffect(() => {
    let cancelled = false;
    if (!cwd) return;
    void (async () => {
      try {
        const res = await fetch(`/api/studio/workflow?cwd=${encodeURIComponent(cwd)}`);
        if (!res.ok) return;
        const body = (await res.json()) as { state?: { stage?: StudioStage } };
        if (!cancelled && body.state?.stage) setStage(body.state.stage);
      } catch { /* keep the current tab */ }
    })();
    return () => { cancelled = true; };
  }, [cwd, isRunning]);

  // A stage clicked in the top bar jumps to the tab that shows its artifacts.
  useEffect(() => {
    const onPick = (event: Event) => {
      const stage = (event as CustomEvent<StudioStage>).detail;
      if (stage) setTab(STAGE_TAB[stage] ?? "stage");
    };
    window.addEventListener(STUDIO_STAGE_PICK, onPick);
    return () => window.removeEventListener(STUDIO_STAGE_PICK, onPick);
  }, []);

  // Follow the pipeline until the reader picks a tab themselves.
  const active: Tab = tab ?? STAGE_TAB[stage] ?? "stage";

  return (
    <div className="studio-stage-panel">
      <div className="studio-stage-tabs" role="tablist" aria-label={t("studio.stage.aria")}>
        <button type="button" role="tab" aria-selected={active === "stage"} className={`studio-stage-tab${active === "stage" ? " is-active" : ""}`} onClick={() => setTab("stage")}>
          {t("studio.panel.stage")}
        </button>
        <button type="button" role="tab" aria-selected={active === "research"} className={`studio-stage-tab${active === "research" ? " is-active" : ""}`} onClick={() => setTab("research")}>
          {t("studio.panel.research")}
        </button>
        <button type="button" role="tab" aria-selected={active === "drafts"} className={`studio-stage-tab${active === "drafts" ? " is-active" : ""}`} onClick={() => setTab("drafts")}>
          {t("studio.panel.drafts")}
        </button>
        <button type="button" role="tab" aria-selected={active === "files"} className={`studio-stage-tab${active === "files" ? " is-active" : ""}`} onClick={() => setTab("files")}>
          {t("studio.files.tab")}
        </button>
      </div>
      <div className="studio-stage-body">
        {active === "stage" && <div className="studio-stage-canvas">{result}</div>}
        {active === "research" && <div className="studio-stage-scroll">{research}</div>}
        {active === "drafts" && <div className="studio-stage-scroll">{drafts}</div>}
        {active === "files" && <StudioFilesPanel cwd={cwd} sessionId={sessionId} isRunning={isRunning} />}
      </div>
      <div className={`studio-raw${rawOpen ? " is-open" : ""}`}>
        <button type="button" className="studio-raw-toggle" onClick={() => setRawOpen((v) => !v)} aria-expanded={rawOpen}>
          {rawOpen ? "▾" : "▸"} {t("studio.raw.title")}
        </button>
        {rawOpen && (
          <div className="studio-raw-body">
            <div className="studio-raw-files">
              {["workflow-state.json", "brief.json", "research.json", "drafts.json", "config.json"].map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`studio-raw-file${raw?.name === name ? " is-active" : ""}`}
                  onClick={() => { void openRaw(name); }}
                >
                  {name}
                </button>
              ))}
            </div>
            {raw && <pre className="studio-raw-json">{raw.text.slice(0, 4000)}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}
