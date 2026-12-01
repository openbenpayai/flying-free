"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { StudioResearch } from "@/lib/studio-cwd";

interface StudioResearchCardProps {
  cwd: string | null;
  isRunning: boolean;
}

const STATUS_KEY: Record<string, string> = {
  running: "studio.research.running",
  done: "studio.research.done",
  failed: "studio.research.failed",
};

/**
 * Stage 2: the parallel research lanes and what each found, shown while they run
 * and after. Reads research.json so it survives a reload.
 */
export function StudioResearchCard({ cwd, isRunning }: StudioResearchCardProps) {
  const { t } = useI18n();
  const [research, setResearch] = useState<StudioResearch | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!cwd) { setResearch(null); return; }
    void (async () => {
      try {
        const res = await fetch(`/api/studio/research?cwd=${encodeURIComponent(cwd)}`);
        if (res.status === 204) { if (!cancelled) setResearch(null); return; }
        if (!res.ok) return;
        const body = (await res.json()) as { research?: StudioResearch };
        if (!cancelled) setResearch(body.research ?? null);
      } catch { /* keep previous */ }
    })();
    return () => { cancelled = true; };
  }, [cwd, isRunning]);

  if (!research || research.lanes.length === 0) return null;
  const runningCount = research.lanes.filter((l) => (l.status ?? "done") === "running").length;

  return (
    <section className="studio-research" aria-label={t("studio.research.aria")}>
      <div className="studio-research-head">
        <span className="studio-research-title">
          {runningCount > 0
            ? t("studio.research.collecting", { count: runningCount })
            : t("studio.research.title")}
        </span>
        <span className="studio-research-count">{research.lanes.length} {t("studio.research.lanes")}</span>
      </div>
      <div className="studio-research-lanes">
        {research.lanes.map((lane) => {
          const status = lane.status ?? "done";
          const factCount = lane.facts?.length ?? 0;
          return (
            <div key={lane.id} className={`studio-research-lane is-${status}`}>
              <div className="studio-research-lane-head">
                <i className="studio-research-dot" aria-hidden="true" />
                <span className="studio-research-lane-title">{lane.title}</span>
                <span className="studio-research-lane-status">{t(STATUS_KEY[status] ?? "studio.research.done")}</span>
              </div>
              {lane.summary ? <p className="studio-research-summary">{lane.summary}</p> : null}
              {factCount > 0 ? (
                <ul className="studio-research-facts">
                  {lane.facts!.slice(0, 4).map((fact, i) => (
                    <li key={i}>
                      <span className="studio-research-fact">{fact.claim}</span>
                      {fact.source ? <a className="studio-research-src" href={fact.source} target="_blank" rel="noreferrer">{t("studio.research.source")}</a> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
      {research.cautions?.length ? (
        <div className="studio-research-cautions">
          {research.cautions.map((c, i) => (
            <div key={i}>⚠ {c}</div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
