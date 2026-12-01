"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { StudioDrafts, StudioDraftVersion } from "@/lib/studio-cwd";

interface StudioDraftsCardProps {
  cwd: string | null;
  /** Bumped when a run ends, so the card refetches after the agent writes drafts. */
  isRunning: boolean;
  /** Send a message to the agent (the pick or a free-form mix). */
  onPick: (text: string) => void;
}

/** The dimension rows a version fills in, from the shared comparison dimensions or its own keys. */
function comparisonDims(drafts: StudioDrafts): string[] {
  return drafts.comparisonDimensions?.length
    ? drafts.comparisonDimensions
    : [...new Set(drafts.versions.flatMap((v) => Object.keys(v.highlights ?? {})))];
}

/** The version `selected` names, matched by id first (how the agent writes it) then by name. */
function selectedVersion(drafts: StudioDrafts): StudioDraftVersion | null {
  const key = drafts.selected;
  if (!key) return null;
  return drafts.versions.find((v) => v.id === key) ?? drafts.versions.find((v) => v.name === key) ?? null;
}

/**
 * Stage 3: versions side by side with their differences highlighted, a recommended
 * one marked, and a pick/mix that goes back to the agent as a message. Once a version
 * is chosen the card collapses to the picked direction (read from drafts.json, so it
 * survives a reload) instead of vanishing.
 */
export function StudioDraftsCard({ cwd, isRunning, onPick }: StudioDraftsCardProps) {
  const { t } = useI18n();
  const [drafts, setDrafts] = useState<StudioDrafts | null>(null);
  const [mixing, setMixing] = useState(false);
  const [mixText, setMixText] = useState("");
  const [othersOpen, setOthersOpen] = useState(false);
  // In the chosen state, which other version is being previewed (null = the chosen one).
  const [previewId, setPreviewId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!cwd) { setDrafts(null); return; }
    void (async () => {
      try {
        const res = await fetch(`/api/studio/drafts?cwd=${encodeURIComponent(cwd)}`);
        if (res.status === 204) { if (!cancelled) setDrafts(null); return; }
        if (!res.ok) return;
        const body = (await res.json()) as { drafts?: StudioDrafts };
        if (!cancelled) setDrafts(body.drafts ?? null);
      } catch { /* keep previous */ }
    })();
    return () => { cancelled = true; };
  }, [cwd, isRunning]);

  if (!drafts || drafts.versions.length === 0) return null;

  const dims = comparisonDims(drafts);
  const pick = (name: string) => onPick(t("studio.drafts.pickMsg", { name }));

  // Once a direction is chosen, show it as the outcome rather than the whole comparison.
  const chosen = selectedVersion(drafts);
  if (drafts.selected) {
    const others = drafts.versions.filter((v) => v !== chosen);
    // Clicking an "other direction" previews it in the card above; the chosen one is the default.
    const previewed = (previewId && drafts.versions.find((v) => v.id === previewId)) || chosen;
    const previewingOther = previewed !== null && previewed !== chosen;
    return (
      <section className="studio-drafts" aria-label={t("studio.drafts.aria")}>
        <div className="studio-drafts-head">
          <span>{previewingOther ? t("studio.drafts.preview") : t("studio.drafts.selected")}</span>
          {others.length > 0 ? (
            <button type="button" className="studio-drafts-others-toggle" aria-expanded={othersOpen} onClick={() => { setOthersOpen((v) => !v); if (othersOpen) setPreviewId(null); }}>
              {othersOpen ? "▾" : "▸"} {t("studio.drafts.showOthers", { count: others.length })}
            </button>
          ) : null}
        </div>
        {previewed ? (
          <div className={`studio-draft${previewingOther ? "" : " is-rec"}`}>
            <div className="studio-draft-name">
              {previewed.name}
              <span className="studio-draft-badge">{previewingOther ? t("studio.drafts.previewBadge") : t("studio.drafts.chosen")}</span>
            </div>
            {previewed.tags?.length ? <div className="studio-draft-tags">{previewed.tags.join(" · ")}</div> : null}
            {previewed.recommendReason ? <div className="studio-draft-reason">{previewed.recommendReason}</div> : null}
            <dl className="studio-draft-dims">
              {dims.map((dim) => (
                <div key={dim} className="studio-draft-dim">
                  <dt>{dim}</dt>
                  <dd>{previewed.highlights?.[dim] ?? "—"}</dd>
                </div>
              ))}
            </dl>
            {previewingOther ? (
              <button type="button" className="studio-draft-pick" onClick={() => { pick(previewed.name); setPreviewId(null); }}>
                {t("studio.drafts.pick")}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="studio-draft-reason">{drafts.selected}</div>
        )}
        {othersOpen && others.length > 0 ? (
          <div className="studio-drafts-others">
            {others.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`studio-drafts-mixbtn${previewed === v ? " is-active" : ""}`}
                onClick={() => setPreviewId(v.id)}
              >
                {v.name}
              </button>
            ))}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section className="studio-drafts" aria-label={t("studio.drafts.aria")}>
      <div className="studio-drafts-head">{t("studio.drafts.title")}</div>
      <div className="studio-drafts-grid">
        {drafts.versions.map((v) => (
          <div key={v.id} className={`studio-draft${v.recommended ? " is-rec" : ""}`}>
            <div className="studio-draft-name">
              {v.name}
              {v.recommended && <span className="studio-draft-badge">{t("studio.drafts.recommended")}</span>}
            </div>
            {v.tags?.length ? <div className="studio-draft-tags">{v.tags.join(" · ")}</div> : null}
            {v.recommendReason ? <div className="studio-draft-reason">{v.recommendReason}</div> : null}
            <dl className="studio-draft-dims">
              {dims.map((dim) => (
                <div key={dim} className="studio-draft-dim">
                  <dt>{dim}</dt>
                  <dd>{v.highlights?.[dim] ?? "—"}</dd>
                </div>
              ))}
            </dl>
            <button type="button" className="studio-draft-pick" onClick={() => pick(v.name)}>
              {t("studio.drafts.pick")}
            </button>
          </div>
        ))}
      </div>
      <div className="studio-drafts-mix">
        {mixing ? (
          <>
            <input
              className="studio-drafts-mixinput"
              value={mixText}
              autoFocus
              placeholder={t("studio.drafts.mixPlaceholder")}
              onChange={(e) => setMixText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && mixText.trim()) { onPick(mixText.trim()); setMixing(false); }
                if (e.key === "Escape") setMixing(false);
              }}
            />
            <button type="button" className="studio-draft-pick" disabled={!mixText.trim()} onClick={() => { onPick(mixText.trim()); setMixing(false); }}>
              {t("studio.drafts.send")}
            </button>
          </>
        ) : (
          <button type="button" className="studio-drafts-mixbtn" onClick={() => setMixing(true)}>
            {t("studio.drafts.mix")}
          </button>
        )}
      </div>
    </section>
  );
}
