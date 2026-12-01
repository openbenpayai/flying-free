import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * A deterministic HTML -> MP4 export, run on the server without touching the LLM:
 * spawn skills/video-mode/html-to-mp4/render.mjs and relay its stdout lines as
 * progress. Jobs live in memory; a reload drops them (the files stay on disk).
 */
export type ExportStatus = "running" | "done" | "error";

export interface ExportJob {
  id: string;
  cwd: string;
  status: ExportStatus;
  /** 0..1 while we can estimate, else null. */
  progress: number | null;
  /** Human-readable stage, e.g. "scene 3" / "encoding". */
  phase: string;
  /** Tail of the log for display. */
  log: string[];
  /** Output file path once done. */
  output?: string;
  /** Output size in bytes once done. */
  size?: number;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  listeners: Set<(event: ExportEvent) => void>;
}

export type ExportEvent =
  | { type: "progress"; status: ExportStatus; progress: number | null; phase: string; log?: string }
  | { type: "done"; output: string }
  | { type: "error"; error: string };

const jobs = new Map<string, ExportJob>();

function emit(job: ExportJob, event: ExportEvent): void {
  for (const listener of job.listeners) {
    try { listener(event); } catch { /* a dropped stream */ }
  }
}

export function getExportJob(id: string): ExportJob | undefined {
  return jobs.get(id);
}

export function subscribeExport(id: string, listener: (event: ExportEvent) => void): (() => void) | null {
  const job = jobs.get(id);
  if (!job) return null;
  job.listeners.add(listener);
  return () => { job.listeners.delete(listener); };
}

/** The render script and Chrome/ffmpeg the export depends on. */
export function exportPaths(cwd: string) {
  const html = join(cwd, "index.html");
  return { html };
}

const RENDER = /scene (\d+): (\d+) frames/;

/**
 * Start an export for the project at `cwd`. Resolves with the job id immediately;
 * progress streams to subscribers. Only one running job per project.
 */
export function startExport(cwd: string): { job?: ExportJob; error?: string } {
  for (const job of jobs.values()) {
    if (job.cwd === cwd && job.status === "running") return { job };
  }
  const html = join(cwd, "index.html");
  if (!existsSync(html)) return { error: "index.html 不存在，无法导出" };

  const script = resolve(process.cwd(), "skills", "video-mode", "html-to-mp4", "render.mjs");
  if (!existsSync(script)) return { error: "render.mjs 缺失" };

  const id = `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const job: ExportJob = {
    id, cwd, status: "running", progress: 0, phase: "starting", log: [],
    startedAt: Date.now(), listeners: new Set(),
  };
  jobs.set(id, job);

  const child = spawn(process.execPath, ["--experimental-strip-types", script, "index.html"], {
    cwd,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const total = (() => {
    try {
      const text = readFileSync(html, "utf8");
      return (text.match(/data-duration="/g) || []).length;
    } catch { return 0; }
  })();

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    job.log.push(trimmed);
    if (job.log.length > 200) job.log.shift();
    const m = RENDER.exec(trimmed);
    if (m) {
      const scene = Number(m[1]);
      job.phase = `渲染第 ${scene} 帧`;
      job.progress = total ? Math.min(0.95, scene / total) : null;
      emit(job, { type: "progress", status: "running", progress: job.progress, phase: job.phase, log: trimmed });
      return;
    }
    if (trimmed.startsWith("music:")) { job.phase = "混音"; }
    if (trimmed.startsWith("scenes:") || trimmed.startsWith("DONE")) return emit(job, { type: "progress", status: "running", progress: 0.97, phase: "编码合流" });
    if (trimmed.startsWith("FAIL")) { job.phase = "失败"; }
    emit(job, { type: "progress", status: "running", progress: job.progress, phase: job.phase, log: trimmed });
  };

  const pump = (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) handleLine(line);
  };
  child.stdout.on("data", pump);
  child.stderr.on("data", pump);

  child.on("close", (code) => {
    const out = join(cwd, "index.mp4");
    if (code === 0 && existsSync(out)) {
      job.status = "done";
      job.progress = 1;
      job.phase = "完成";
      job.output = out;
      try { job.size = statSync(out).size; } catch { /* ignore */ }
      job.finishedAt = Date.now();
      emit(job, { type: "done", output: out });
    } else {
      job.status = "error";
      job.error = `render 退出码 ${code}`;
      job.finishedAt = Date.now();
      emit(job, { type: "error", error: job.error });
    }
    job.listeners.clear();
  });

  return { job };
}

// Cache exports for a while, then drop finished ones to free memory.
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of jobs) {
    if (job.status !== "running" && (job.finishedAt ?? job.startedAt) < cutoff) jobs.delete(id);
  }
}, 5 * 60 * 1000).unref?.();
