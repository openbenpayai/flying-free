/**
 * 面向 Agent 的精简返回：把一次自检的四层审计汇总成「能不能继续、哪里要修」。
 * 完整诊断始终保留在工程目录的 `.ff/quality-report.json`，需要时再读。
 */
import type { InspectResult } from "./commands.ts";
import type { QualityIssue } from "../quality/report.ts";
import type { SheetIssue } from "../render/sheet.ts";

export const QUALITY_REPORT_FILE = ".ff/quality-report.json";

export interface InspectSummaryIssue {
  type: string;
  severity: "P0" | "P1" | "warning";
  layer: QualityIssue["layer"];
  message: string;
  scene?: string;
  timeMs?: number;
  selector?: string;
  captionId?: string;
  narrationId?: string;
  soundId?: string;
  cropIndex?: number;
  /** 合并重复问题后的出现次数（>1 时出现） */
  count?: number;
}

export interface InspectSummary {
  success: true;
  status: "pass" | "needs_fix";
  durationMs: number;
  frames: number;
  coverage?: {
    scenes?: string;
    transitions?: string;
  };
  coverageComplete: boolean;
  issueCount: number;
  issues: InspectSummaryIssue[];
  audio: { tracks: number; missing: number };
  visualReviewRequired: true;
  report?: string;
  preset?: string;
  presetNotes?: string[];
}

const SUMMARY_SEVERITY_P1 = new Set(["caption_orphan", "default_duration"]);

const severityOf = (issue: QualityIssue): InspectSummaryIssue["severity"] => {
  if (issue.severity === "warning") return "warning";
  if (SUMMARY_SEVERITY_P1.has(issue.code)) return "P1";
  return "P0";
};

/** 汇总全部四层阻塞问题（不只依赖 sheet 的 issues 字段，避免漏掉时间轴 / 工程问题）。 */
export const summarizeQualityIssues = (
  issues: readonly QualityIssue[],
  cropIndexes: ReadonlyMap<string, number> = new Map(),
): InspectSummaryIssue[] => {
  const merged: InspectSummaryIssue[] = [];
  const byKey = new Map<string, InspectSummaryIssue>();
  for (const issue of issues) {
    const key = `${issue.code}|${issue.frameMs ?? ""}|${issue.selector ?? ""}`;
    const cropIndex = cropIndexes.get(key);
    const severity = severityOf(issue);
    const identity = [
      issue.code,
      issue.layer,
      severity,
      issue.message,
      issue.sceneId ?? "",
      issue.frameMs ?? "",
      issue.selector ?? "",
      issue.captionId ?? "",
      issue.narrationId ?? "",
      issue.soundId ?? "",
    ].join("\u0000");
    const existing = byKey.get(identity);
    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
      if (existing.cropIndex === undefined && cropIndex !== undefined) existing.cropIndex = cropIndex;
      continue;
    }
    const summaryIssue: InspectSummaryIssue = {
      type: issue.code,
      severity,
      layer: issue.layer,
      message: issue.message,
      ...(issue.sceneId === undefined ? {} : { scene: issue.sceneId }),
      ...(issue.frameMs === undefined ? {} : { timeMs: issue.frameMs }),
      ...(issue.selector === undefined ? {} : { selector: issue.selector }),
      ...(issue.captionId === undefined ? {} : { captionId: issue.captionId }),
      ...(issue.narrationId === undefined ? {} : { narrationId: issue.narrationId }),
      ...(issue.soundId === undefined ? {} : { soundId: issue.soundId }),
      ...(cropIndex === undefined ? {} : { cropIndex }),
    };
    byKey.set(identity, summaryIssue);
    merged.push(summaryIssue);
  }
  return merged;
};

export const summarizeInspect = (
  result: InspectResult,
  options: { reportedIssues?: readonly SheetIssue[]; reportFile?: string | null } = {},
): InspectSummary => {
  const cropIndexes = new Map<string, number>();
  for (const issue of options.reportedIssues ?? []) {
    if (issue.cropIndex === undefined) continue;
    cropIndexes.set(`${issue.type}|${issue.timeMs ?? ""}|${issue.selector ?? ""}`, issue.cropIndex);
  }
  const groups = result.groups ?? [];
  const frames = groups.length > 0 ? groups.reduce((sum, group) => sum + group.frames, 0) : result.frames;
  const coverage = result.coverage;
  const coverageComplete =
    coverage.omittedScenes.length === 0 && coverage.omittedTransitionBoundariesMs.length === 0;
  const coverageText: NonNullable<InspectSummary["coverage"]> = {};
  if (coverage.totalScenes > 0) {
    coverageText.scenes = `${coverage.coveredScenes.length}/${coverage.totalScenes}`;
  }
  if (coverage.transitionBoundariesMs.length > 0) {
    coverageText.transitions = `${coverage.coveredTransitionBoundariesMs.length}/${coverage.transitionBoundariesMs.length}`;
  }
  const issues = summarizeQualityIssues(result.quality.issues, cropIndexes);
  const reportFile = options.reportFile === undefined ? QUALITY_REPORT_FILE : options.reportFile;
  return {
    success: true,
    status: result.quality.overall === "fail" ? "needs_fix" : "pass",
    durationMs: result.durationMs,
    frames,
    ...(Object.keys(coverageText).length === 0 ? {} : { coverage: coverageText }),
    coverageComplete,
    issueCount: result.quality.issues.length,
    issues,
    audio: { tracks: result.audioTracks.length, missing: result.missingAudio.length },
    visualReviewRequired: true,
    ...(reportFile === null ? {} : { report: reportFile }),
    ...(result.preset === undefined ? {} : { preset: result.preset }),
    ...(result.presetNotes === undefined ? {} : { presetNotes: result.presetNotes }),
  };
};
