"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { FileViewer } from "@/components/FileViewer";
import { encodeFilePathForApi, joinFilePath } from "@/lib/file-paths";

interface StudioResultCardProps {
  cwd: string | null;
  sessionId?: string;
  /** The project folder's own name, used as the download filename. */
  title: string;
  /** True while the agent is still working; flipping to false means generation finished. */
  isRunning?: boolean;
  /** The page preview asked to edit frame N: put "关于第 N 帧：" in the composer. */
  onAskAboutFrame?: (index: number) => void;
}

interface FoundFile {
  path: string;
  name: string;
  kind: "page" | "video";
  bytes: number;
}

interface DirEntry {
  name: string;
  isDir?: boolean;
  size?: number;
}

/** A file the file API lists for this directory, if it exists and is non-empty. */
function fileUrl(filePath: string, sessionId: string | undefined, type: "read" | "meta" | "download" | "list"): string {
  const encoded = encodeFilePathForApi(filePath);
  const params = new URLSearchParams({ type });
  if (sessionId) params.set("sessionId", sessionId);
  return `/api/files/${encoded}?${params.toString()}`;
}

async function listDir(cwd: string, sessionId: string | undefined): Promise<DirEntry[]> {
  const res = await fetch(fileUrl(cwd, sessionId, "list"));
  if (!res.ok) return [];
  const body = (await res.json()) as { entries?: DirEntry[] } | DirEntry[];
  if (Array.isArray(body)) return body;
  return body.entries ?? [];
}


/**
 * The finished deliverable, shown right under the conversation: the page can be
 * previewed in an iframe and the MP4 plays inline, so nobody has to hunt the file
 * list on the right to see what was produced.
 */
export function StudioResultCard({ cwd, sessionId, title, isRunning, onAskAboutFrame }: StudioResultCardProps) {
  const { t } = useI18n();
  const [files, setFiles] = useState<FoundFile[]>([]);
  const [open, setOpen] = useState<"page" | "video" | null>(null);
  const [exporting, setExporting] = useState<null | { progress: number | null; phase: string }>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const refreshFiles = useCallback(async () => {
    if (!cwd) { setFiles([]); return; }
    try {
      const entries = await listDir(cwd, sessionId);
      const byName = new Map(entries.filter((e) => !e.isDir).map((e) => [e.name.toLowerCase(), e]));
      const found: FoundFile[] = [];
      const page = byName.get("index.html");
      if (page) {
        found.push({ path: joinFilePath(cwd, "index.html"), name: "index.html", kind: "page", bytes: 0 });
      }
      // The rendered film lands beside the page as <name>.mp4 (index.mp4 by default).
      for (const [name, entry] of byName) {
        if (!name.endsWith(".mp4")) continue;
        found.push({ path: joinFilePath(cwd, entry.name), name: entry.name, kind: "video", bytes: entry.size ?? 0 });
      }
      // The list reports size 0 (it skips per-entry stat); read the (small) MP4
      // metadata for a real size to show beside the title.
      const vid = found.find((f) => f.kind === "video");
      if (vid) {
        try {
          const meta = await fetch(fileUrl(vid.path, sessionId, "meta")).then((r) => (r.ok ? r.json() : null));
          if (meta && typeof meta.size === "number") vid.bytes = meta.size;
        } catch { /* show without a size */ }
      }
      setFiles(found);
    } catch {
      setFiles([]);
    }
  }, [cwd, sessionId]);

  // List the folder once on mount, keep polling while the agent is working (the
  // page / mp4 often lands mid-run), and refresh once more when it stops. The
  // single "isRunning true -> false" refresh was not enough: the file can hit disk
  // a moment after the agent's end event, so that refresh raced the write and read
  // an empty folder — the page only appeared after an unrelated re-mount (switching
  // tabs). Polling like StudioFilesPanel does avoids depending on exact timing.
  useEffect(() => {
    void refreshFiles();
    if (!isRunning) return;
    const timer = window.setInterval(() => { void refreshFiles(); }, 3000);
    return () => window.clearInterval(timer);
  }, [refreshFiles, isRunning]);

  const runExport = useCallback(async () => {
    if (!cwd || exporting) return;
    setExportError(null);
    setExporting({ progress: 0, phase: "starting" });
    try {
      const res = await fetch("/api/studio/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !body.id) throw new Error(body.error ?? "导出启动失败");
      const es = new EventSource(`/api/studio/export/${encodeURIComponent(body.id)}`);
      es.onmessage = (event) => {
        const data = JSON.parse(event.data) as
          | { type: "progress"; progress: number | null; phase: string }
          | { type: "done"; output: string }
          | { type: "error"; error: string };
        if (data.type === "progress") setExporting({ progress: data.progress, phase: data.phase });
        else if (data.type === "done") { setExporting(null); es.close(); void refreshFiles(); }
        else { setExportError(data.error); setExporting(null); es.close(); }
      };
      es.onerror = () => { es.close(); setExporting(null); setExportError((prev) => prev ?? "导出中断"); };
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
      setExporting(null);
    }
  }, [cwd, exporting, refreshFiles]);

  const page = useMemo(() => files.find((f) => f.kind === "page"), [files]);
  const video = useMemo(() => files.find((f) => f.kind === "video"), [files]);

  if (!page && !video) return null;

  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const showingVideo = !!video;

  return (
    <>
      <section className="studio-result" aria-label={t("studio.result.aria")}>
        {/* 缩略卡: 整块可点, 打开大窗查看/播放。 */}
        {/* A div, not a button: the page preview inside renders its own controls,
            and a <button> may not contain another. */}
        <div
          className="studio-result-thumb"
          role="button"
          tabIndex={0}
          aria-label={t("studio.result.open")}
          onClick={() => setOpen(showingVideo ? "video" : "page")}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            setOpen(showingVideo ? "video" : "page");
          }}
        >
          {showingVideo ? (
            <video
              key={video!.path}
              className="studio-result-media"
              muted
              playsInline
              preload="metadata"
              src={fileUrl(video!.path, sessionId, "read")}
            />
          ) : (
            <div className="studio-result-page">
              <FileViewer
                key={page!.path}
                filePath={page!.path}
                cwd={cwd ?? undefined}
                sourceSessionId={sessionId}
                thumbnail
              />
            </div>
          )}
          <span className="studio-result-play" aria-hidden="true">{showingVideo ? "▶" : "⤢"}</span>
        </div>
        <div className="studio-result-caption">
          <span className="studio-result-name">{showingVideo ? video!.name : page!.name}</span>
          <span className="studio-result-meta">{showingVideo ? mb(video!.bytes) : title}</span>
        </div>
        {!showingVideo && page && (
          <div className="studio-result-export">
            {exporting ? (
              <span className="studio-result-exporting">
                {exporting.phase} {exporting.progress != null ? `${Math.round(exporting.progress * 100)}%` : ""}
              </span>
            ) : (
              <button type="button" className="studio-result-exportbtn" onClick={() => { void runExport(); }}>
                {t("studio.result.exportVideo")}
              </button>
            )}
            {exportError && <span className="studio-result-exporterr">{exportError}</span>}
          </div>
        )}
      </section>

      {open && (
        <div className="studio-files-modal" role="dialog" aria-modal="true">
          <div className="studio-files-modal-backdrop" onClick={() => setOpen(null)} />
          <div className="studio-files-modal-panel">
            <div className="studio-files-modal-head">
              <span className="studio-files-modal-name">{open === "page" ? page?.name : video?.name}</span>
              <button type="button" className="studio-files-modal-close" onClick={() => setOpen(null)} aria-label={t("studio.files.close")}>✕</button>
            </div>
            <div className="studio-files-modal-body">
              {open === "page" && page && (
                <FileViewer filePath={page.path} cwd={cwd ?? undefined} sourceSessionId={sessionId} onAskAboutFrame={onAskAboutFrame} />
              )}
              {open === "video" && video && (
                <FileViewer filePath={video.path} cwd={cwd ?? undefined} sourceSessionId={sessionId} />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );

}
