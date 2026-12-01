"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { StudioStage } from "@/lib/studio-cwd";

interface StudioStageBarProps {
  cwd: string | null;
  isRunning: boolean;
}

const ORDER: StudioStage[] = ["brief", "research", "drafts", "preview", "export"];
/** A stage the reader picked in the bar; StudioStagePanel listens and shows it. */
export const STUDIO_STAGE_PICK = "studio:stage-pick";

const LABEL_KEY: Record<StudioStage, string> = {
  brief: "studio.stage.brief",
  research: "studio.stage.research",
  drafts: "studio.stage.drafts",
  preview: "studio.stage.preview",
  export: "studio.stage.export",
};

/**
 * The 5-stage pipeline indicator. Reads workflow-state.json so the current stage
 * survives a reload, polls it while a run is in progress so each stage lights up
 * as the agent advances, and refreshes once more when the run finishes.
 */
export function StudioStageBar({ cwd, isRunning }: StudioStageBarProps) {
  const { t } = useI18n();
  const [stage, setStage] = useState<StudioStage | null>(null);
  const [completed, setCompleted] = useState<StudioStage[]>([]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (!cwd) { setStage(null); return; }

    const load = async () => {
      try {
        const res = await fetch(`/api/studio/workflow?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { state?: { stage?: StudioStage; completed?: StudioStage[] } };
        if (!cancelled) {
          setStage(body.state?.stage ?? "brief");
          setCompleted(Array.isArray(body.state?.completed) ? body.state.completed : []);
        }
      } catch {
        if (!cancelled) setStage(null);
      }
    };

    // Follow the pipeline live while the run is in progress: the agent advances
    // workflow-state.json stage by stage, and a bar that only refreshes when the
    // run ends would jump from the first stage straight to wherever it finished,
    // never lighting up the stages in between.
    const tick = async () => {
      await load();
      if (!cancelled && isRunning) timer = setTimeout(tick, 2500);
    };
    void tick();

    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [cwd, isRunning]);

  if (!stage) return null;
  const currentIndex = ORDER.indexOf(stage);

  return (
    <ol className="studio-stages" aria-label={t("studio.stage.aria")}>
      {ORDER.map((key, index) => {
        // A stage is done once it is behind the current one OR recorded as completed,
        // so a stage the agent finished and moved past (but is not the current anchor)
        // still reads as done rather than pending.
        const state = index === currentIndex ? "current" : index < currentIndex || completed.includes(key) ? "done" : "pending";
        return (
          <li key={key} className={`studio-stage is-${state}`}>
            <button
              type="button"
              className="studio-stage-btn"
              title={t("studio.stage.revisit")}
              onClick={() => window.dispatchEvent(new CustomEvent(STUDIO_STAGE_PICK, { detail: key }))}
            >
              <span className="studio-stage-dot" aria-hidden="true">{index + 1}</span>
              <span className="studio-stage-label">{t(LABEL_KEY[key])}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
