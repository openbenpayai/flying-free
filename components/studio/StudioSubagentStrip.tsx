"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";

interface StudioSubagentStripProps {
  sessionId?: string;
  /** Poll while the parent run is going; stop once it settles. */
  isRunning: boolean;
}

interface RunRow {
  sessionId: string;
  profile: string | null;
  status: string;
  background: boolean;
  dispatchedAt: number | null;
}

const POLL_MS = 2000;

/**
 * The parallel-task strip: which subagents are working right now under this
 * session, with how long each has been running. Only shown while something is in
 * flight, so an idle conversation carries no extra chrome.
 */
export function StudioSubagentStrip({ sessionId, isRunning }: StudioSubagentStripProps) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!sessionId) { setRuns([]); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const res = await fetch(`/api/studio/subagents?sessionId=${encodeURIComponent(sessionId)}`);
        if (res.ok) {
          const body = (await res.json()) as { runs?: RunRow[] };
          if (!cancelled) setRuns(body.runs ?? []);
        }
      } catch { /* keep the previous list */ }
      if (!cancelled && isRunning) timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [sessionId, isRunning]);

  // Keep the elapsed labels moving while runs are in flight.
  useEffect(() => {
    if (runs.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [runs.length]);

  if (runs.length === 0) return null;
  const elapsed = (since: number | null) => {
    if (!since) return "";
    const s = Math.max(0, Math.round((now - since) / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  };

  return (
    <div className="studio-subagents" role="status" aria-live="polite">
      <span className="studio-subagents-title">{t("studio.subagents.running", { count: runs.length })}</span>
      <div className="studio-subagents-list">
        {runs.map((run) => (
          <span className="studio-subagent" key={run.sessionId}>
            <i className="studio-subagent-dot" aria-hidden="true" />
            {run.profile ?? t("studio.subagents.default")}
            <span className="studio-subagent-time">{elapsed(run.dispatchedAt)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
