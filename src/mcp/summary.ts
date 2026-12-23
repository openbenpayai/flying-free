/**
 * 面向 Agent 的精简返回：把一次自检的四层审计汇总成「能不能继续、哪里要修」。
 * 完整诊断始终保留在工程目录的 `.ff/quality-report.json`，需要时再读。
 */
import type { InspectResult } from "../cli/commands.ts";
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
  issues: InspectSummaryIssue[];
  audio: { tracks: number; missing: number };
  visualReviewRequired: true;
  report: string;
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
): InspectSummaryIssue[] =>
  issues.map((issue) => {
    const key = `${issue.code}|${issue.frameMs ?? ""}|${issue.selector ?? ""}`;
    const cropIndex = cropIndexes.get(key);
    return {
      type: issue.code,
      severity: severityOf(issue),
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
  });

export const summarizeInspect = (
  result: InspectResult,
  options: { reportedIssues?: readonly SheetIssue[] } = {},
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
  return {
    success: true,
    status: result.quality.overall === "fail" ? "needs_fix" : "pass",
    durationMs: result.durationMs,
    frames,
    ...(Object.keys(coverageText).length === 0 ? {} : { coverage: coverageText }),
    coverageComplete,
    issues,
    audio: { tracks: result.audioTracks.length, missing: result.missingAudio.length },
    visualReviewRequired: true,
    report: QUALITY_REPORT_FILE,
    ...(result.preset === undefined ? {} : { preset: result.preset }),
    ...(result.presetNotes === undefined ? {} : { presetNotes: result.presetNotes }),
  };
};
