/**
 * 质量审计报告：把一次 preview_sheet 的运行时信号、项目源码与统一时间轴汇总成四层。
 *
 * 自动审计只能回答“工程能否正常渲染、布局有没有高置信问题、时间轴是否自洽、运行时
 * 有没有报错”。构图、动效观感、声音表现与内容准确性仍必须由 Agent 实际查看拼图后验收，
 * 所以 visualReview.required 始终为 true。
 */
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { PAGE_FILE } from "../artifacts.ts";
import { inspectAssetLibrary } from "../assets/manager.ts";
import { readComposition } from "../composition/composition.ts";
import { buildTimeline, type Timeline } from "../composition/timeline.ts";
import { resolveInside } from "../shared/path-guard.ts";
import type { SheetCaption, SheetResult } from "../render/sheet.ts";

export const QUALITY_LAYERS = ["engineering", "layout", "timeline", "render"] as const;
export type QualityLayerName = (typeof QUALITY_LAYERS)[number];
export type QualitySeverity = "error" | "warning";
export type QualityStatus = "pass" | "warning" | "fail";

export interface QualityIssue {
  layer: QualityLayerName;
  check: string;
  code: string;
  severity: QualitySeverity;
  message: string;
  sceneId?: string;
  path?: string;
  captionId?: string;
  narrationId?: string;
  soundId?: string;
  frameMs?: number;
  selector?: string;
  text?: string;
  details?: Record<string, unknown>;
}

export interface QualityCheck {
  id: string;
  status: QualityStatus;
  message: string;
}

export interface QualityLayerReport {
  status: QualityStatus;
  errors: number;
  warnings: number;
  checks: QualityCheck[];
}

export interface QualityAuditSummary {
  overall: QualityStatus;
  issueCount: number;
  visualReviewRequired: true;
  layers: Record<QualityLayerName, { status: QualityStatus; errors: number; warnings: number }>;
}

export interface QualityReport extends QualityAuditSummary {
  version: 1;
  layers: Record<QualityLayerName, QualityLayerReport>;
  issues: QualityIssue[];
  visualReview: { required: true; reason: string };
}

const CHECK_DEFINITIONS: Record<
  QualityLayerName,
  readonly { id: string; passMessage: string }[]
> = {
  engineering: [
    { id: "project-config", passMessage: "项目元信息与页面配置合法" },
    { id: "composition-readable", passMessage: "组合工程可读，或项目使用兼容的单页模式" },
    { id: "scene-sources", passMessage: "所有场景源文件存在" },
    { id: "asset-integrity", passMessage: "素材清单与文件完整" },
    { id: "source-audio", passMessage: "旁白、配乐与音效源文件存在" },
  ],
  layout: [
    { id: "root-overflow", passMessage: "根布局没有高置信溢出" },
    { id: "viewport-bounds", passMessage: "可见文本与控件都在视口内" },
    { id: "text-clipping", passMessage: "未发现被 overflow hidden 裁切的文本" },
    { id: "caption-layout", passMessage: "字幕没有末行孤字换行" },
    { id: "blank-frames", passMessage: "采样帧都有可见内容" },
  ],
  timeline: [
    { id: "timeline-conflicts", passMessage: "composition 时间轴没有冲突" },
    { id: "caption-timing", passMessage: "字幕时间范围、重叠与阅读时长正常" },
    { id: "narration-timing", passMessage: "旁白没有重叠或越界" },
    { id: "sound-bounds", passMessage: "音效起点与时长都在作品范围内" },
  ],
  render: [
    { id: "page-errors", passMessage: "页面没有脚本异常" },
    { id: "blocked-requests", passMessage: "页面没有外网请求" },
    { id: "duration", passMessage: "页面声明了明确的作品时长" },
    { id: "audio-files", passMessage: "页面声明的音频文件都存在" },
    { id: "audio-alignment", passMessage: "页面音频声明与 composition 时间轴一致" },
  ],
};

const VISUAL_REVIEW_REASON =
  "自动审计不判断构图、节奏、动效观感、声音表现与内容准确性；必须实际查看拼图并播放/验收相关画面。";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const statusOf = (issues: readonly QualityIssue[], check?: string): QualityStatus => {
  const relevant = check === undefined ? issues : issues.filter((issue) => issue.check === check);
  if (relevant.some((issue) => issue.severity === "error")) return "fail";
  if (relevant.some((issue) => issue.severity === "warning")) return "warning";
  return "pass";
};

const summarizeLayer = (layer: QualityLayerName, issues: readonly QualityIssue[]): QualityLayerReport => {
  const own = issues.filter((issue) => issue.layer === layer);
  const checks = CHECK_DEFINITIONS[layer].map((definition): QualityCheck => {
    const relevant = own.filter((issue) => issue.check === definition.id);
    const first = relevant[0];
    return {
      id: definition.id,
      status: statusOf(relevant),
      message:
        first === undefined
          ? definition.passMessage
          : `${first.message}${relevant.length > 1 ? `（另有 ${relevant.length - 1} 项）` : ""}`,
    };
  });
  return {
    status: statusOf(own),
    errors: own.filter((issue) => issue.severity === "error").length,
    warnings: own.filter((issue) => issue.severity === "warning").length,
    checks,
  };
};

const qualityIssueKey = (issue: QualityIssue): string =>
  [
    issue.layer,
    issue.check,
    issue.code,
    issue.severity,
    issue.message,
    issue.path ?? "",
    issue.sceneId ?? "",
    issue.captionId ?? "",
    issue.narrationId ?? "",
    issue.soundId ?? "",
    issue.frameMs ?? "",
    issue.selector ?? "",
  ].join("\u0000");

/**
 * 把额外静态检查问题合并进已有四层报告：相同问题去重，并按层重新汇总状态。
 * CLI `check` 用它合并 lint 静态问题与浏览器运行时审计；MCP 正式记录仍由 MCP 状态管理。
 */
export const mergeQualityReportIssues = (
  report: QualityReport,
  extra: readonly QualityIssue[],
): QualityReport => {
  const seen = new Set(report.issues.map(qualityIssueKey));
  const issues = [...report.issues];
  for (const issue of extra) {
    const key = qualityIssueKey(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(issue);
  }
  if (issues.length === report.issues.length) return report;
  const layers = Object.fromEntries(
    QUALITY_LAYERS.map((layer) => [layer, summarizeLayer(layer, issues)]),
  ) as Record<QualityLayerName, QualityLayerReport>;
  return {
    ...report,
    overall: statusOf(issues),
    issueCount: issues.length,
    layers,
    issues,
  };
};

export const summarizeQualityReport = (report: QualityReport): QualityAuditSummary => ({
  overall: report.overall,
  issueCount: report.issues.length,
  visualReviewRequired: true,
  layers: Object.fromEntries(
    QUALITY_LAYERS.map((layer) => [
      layer,
      {
        status: report.layers[layer].status,
        errors: report.layers[layer].errors,
        warnings: report.layers[layer].warnings,
      },
    ]),
  ) as QualityAuditSummary["layers"],
});

const pathExists = async (projectDir: string, path: string): Promise<boolean> => {
  try {
    const target = await resolveInside(projectDir, path);
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
};

const manifestShapeInvalid = async (projectDir: string): Promise<{ exists: boolean; invalid?: string }> => {
  const file = join(projectDir, "assets", "manifest.json");
  if (!existsSync(file)) return { exists: false };
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.assets)) {
      return { exists: true, invalid: "assets/manifest.json 结构不合法，应为 version: 1 与 assets 数组" };
    }
    return { exists: true };
  } catch (error) {
    return { exists: true, invalid: `assets/manifest.json 无法解析：${errorMessage(error)}` };
  }
};

const captionTextLength = (text: string): number => Array.from(text.replace(/\s+/g, "")).length;

const getCaptions = (sheet: SheetResult): SheetCaption[] =>
  (sheet.captions ?? [])
    .filter(
      (caption) =>
        typeof caption.text === "string" &&
        Number.isFinite(caption.startMs) &&
        Number.isFinite(caption.endMs),
    )
    .map((caption) => ({ ...caption }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

/* ───────── 可复用的静态 / 时间轴检查 ───────── */

export interface EngineeringAudit {
  timeline?: Timeline;
  issues: QualityIssue[];
  compositionExists: boolean;
}

/**
 * 工程层静态检查：组合工程可读、场景源码存在、素材清单完整、旁白 / 配乐 / 音效源文件存在。
 * 只读磁盘，不需要启动 Chrome；四层质量报告与 CLI `lint` 共用同一份判断。
 */
export const collectEngineeringIssues = async (projectDir: string): Promise<EngineeringAudit> => {
  const issues: QualityIssue[] = [];
  const add = (issue: QualityIssue): void => {
    issues.push(issue);
  };
  let timeline: Timeline | undefined;
  let compositionExists = false;
  try {
    const composition = await readComposition(projectDir);
    if (composition) {
      compositionExists = true;
      for (const scene of composition.scenes) {
        if (!(await pathExists(projectDir, scene.source))) {
          add({
            layer: "engineering",
            check: "scene-sources",
            code: "missing_scene_source",
            severity: "error",
            message: `场景「${scene.name}」的源文件不存在：${scene.source}`,
            sceneId: scene.id,
            path: scene.source,
          });
        }
      }
      try {
        timeline = await buildTimeline(projectDir, composition);
        const audioPaths = new Map<string, { kind: string; id?: string; sceneId?: string }>();
        for (const voice of timeline.voice) {
          audioPaths.set(voice.path, { kind: "旁白", id: voice.id, sceneId: voice.sceneId });
        }
        if (timeline.music) audioPaths.set(timeline.music.path, { kind: "配乐" });
        for (const sound of timeline.sounds) {
          audioPaths.set(sound.path, {
            kind: "音效",
            id: sound.id,
            ...(sound.sceneId === undefined ? {} : { sceneId: sound.sceneId }),
          });
        }
        for (const [path, meta] of audioPaths) {
          if (await pathExists(projectDir, path)) continue;
          add({
            layer: "engineering",
            check: "source-audio",
            code: "source_audio_missing",
            severity: "error",
            message: `${meta.kind}源文件不存在：${path}`,
            path,
            ...(meta.sceneId === undefined ? {} : { sceneId: meta.sceneId }),
            ...(meta.id === undefined
              ? {}
              : meta.kind === "音效"
                ? { soundId: meta.id }
                : { narrationId: meta.id }),
          });
        }
      } catch (error) {
        add({
          layer: "engineering",
          check: "composition-readable",
          code: "timeline_build_failed",
          severity: "error",
          message: `无法构建统一时间轴：${errorMessage(error)}`,
        });
      }
    }
  } catch (error) {
    add({
      layer: "engineering",
      check: "composition-readable",
      code: "invalid_composition",
      severity: "error",
      message: `composition.json 无法读取：${errorMessage(error)}`,
      path: "composition.json",
    });
  }

  const manifest = await manifestShapeInvalid(projectDir);
  if (manifest.invalid !== undefined) {
    add({
      layer: "engineering",
      check: "asset-integrity",
      code: "invalid_asset_manifest",
      severity: "error",
      message: manifest.invalid,
      path: "assets/manifest.json",
    });
  } else if (manifest.exists) {
    try {
      const library = await inspectAssetLibrary(projectDir);
      for (const issue of library.issues) {
        add({
          layer: "engineering",
          check: "asset-integrity",
          code: `asset_${issue.code}`,
          severity: issue.code === "missing_file" ? "error" : "warning",
          message: issue.message,
          ...(issue.path === undefined ? {} : { path: issue.path }),
          ...(issue.references === undefined ? {} : { details: { references: issue.references } }),
        });
      }
    } catch (error) {
      add({
        layer: "engineering",
        check: "asset-integrity",
        code: "asset_audit_failed",
        severity: "warning",
        message: `素材清单审计失败：${errorMessage(error)}`,
      });
    }
  }
  return { timeline, issues, compositionExists };
};

export const timelineConflictIssues = (timeline: Timeline): QualityIssue[] =>
  timeline.conflicts.map((conflict) => ({
    layer: "timeline" as const,
    check: "timeline-conflicts",
    code: conflict.code,
    severity: "error" as const,
    message: conflict.message,
    ...(conflict.sceneId === undefined ? {} : { sceneId: conflict.sceneId }),
    ...(conflict.narrationId === undefined ? {} : { narrationId: conflict.narrationId }),
    ...(conflict.soundId === undefined ? {} : { soundId: conflict.soundId }),
    ...(conflict.captionId === undefined ? {} : { captionId: conflict.captionId }),
    ...(conflict.details === undefined ? {} : { details: conflict.details }),
  }));

export interface CaptionTimingInput {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  sceneId?: string;
}

export const captionTimingIssues = (
  captions: readonly CaptionTimingInput[],
  durationMs: number | undefined,
  options: { invalidCaptionIds?: ReadonlySet<string> } = {},
): QualityIssue[] => {
  const issues: QualityIssue[] = [];
  const invalidCaptionIds = options.invalidCaptionIds ?? new Set<string>();
  const rangeValid = (caption: CaptionTimingInput): boolean =>
    Number.isFinite(caption.startMs) &&
    Number.isFinite(caption.endMs) &&
    caption.startMs >= 0 &&
    caption.endMs > caption.startMs;
  let previousCaption: CaptionTimingInput | undefined;
  let previousValid = false;
  for (const caption of captions) {
    const valid = rangeValid(caption);
    if (!invalidCaptionIds.has(caption.id)) {
      if (!valid) {
        issues.push({
          layer: "timeline",
          check: "caption-timing",
          code: "caption_out_of_bounds",
          severity: "error",
          message: `字幕 ${caption.id} 的时间范围 ${caption.startMs}–${caption.endMs}ms 不合法（需满足 0 ≤ startMs < endMs）`,
          captionId: caption.id,
          ...(caption.sceneId === undefined ? {} : { sceneId: caption.sceneId }),
          text: caption.text,
        });
      } else if (durationMs !== undefined && caption.endMs > durationMs + 1) {
        issues.push({
          layer: "timeline",
          check: "caption-timing",
          code: "caption_out_of_bounds",
          severity: "error",
          message: `字幕 ${caption.id} 的范围 ${caption.startMs}–${caption.endMs}ms 无效或超出作品时长 ${durationMs}ms`,
          captionId: caption.id,
          ...(caption.sceneId === undefined ? {} : { sceneId: caption.sceneId }),
          text: caption.text,
        });
      }
    }
    if (valid && previousCaption && previousValid && caption.startMs < previousCaption.endMs) {
      issues.push({
        layer: "timeline",
        check: "caption-timing",
        code: "caption_overlap",
        severity: "error",
        message: `字幕 ${previousCaption.id} 与 ${caption.id} 重叠 ${previousCaption.endMs - caption.startMs}ms`,
        captionId: caption.id,
        text: caption.text,
        details: {
          previousId: previousCaption.id,
          previousEndMs: previousCaption.endMs,
          startMs: caption.startMs,
        },
      });
    }
    const duration = caption.endMs - caption.startMs;
    if (valid && Number.isFinite(duration) && duration > 0) {
      if (duration < 300) {
        issues.push({
          layer: "timeline",
          check: "caption-timing",
          code: "caption_too_short",
          severity: "error",
          message: `字幕 ${caption.id} 只显示 ${duration}ms，低于可读下限 300ms`,
          captionId: caption.id,
          text: caption.text,
          details: { durationMs: duration },
        });
      } else {
        const readableMs = Math.max(600, Math.min(6000, captionTextLength(caption.text) * 90));
        if (duration < readableMs) {
          issues.push({
            layer: "timeline",
            check: "caption-timing",
            code: "caption_reading_time",
            severity: "warning",
            message: `字幕 ${caption.id} 只显示 ${duration}ms，建议至少 ${readableMs}ms 以读完 ${captionTextLength(caption.text)} 个字`,
            captionId: caption.id,
            text: caption.text,
            details: { durationMs: duration, recommendedMs: readableMs },
          });
        }
      }
    }
    previousCaption = caption;
    previousValid = valid;
  }
  return issues;
};

export interface NarrationTrackInput {
  id?: string;
  sceneId?: string;
  path: string;
  startMs?: number;
  durationMs?: number;
}

export const narrationTimingIssues = (
  tracks: readonly NarrationTrackInput[],
  durationMs: number,
): QualityIssue[] => {
  const issues: QualityIssue[] = [];
  const voiceTracks = tracks
    .filter((track) => track.startMs !== undefined && track.durationMs !== undefined)
    .sort((a, b) => (a.startMs as number) - (b.startMs as number));
  for (let index = 0; index < voiceTracks.length; index += 1) {
    const track = voiceTracks[index];
    if (!track) continue;
    const startMs = track.startMs as number;
    const endMs = startMs + (track.durationMs as number);
    if (startMs < 0 || endMs > durationMs + 1) {
      issues.push({
        layer: "timeline",
        check: "narration-timing",
        code: "narration_out_of_bounds",
        severity: "error",
        message: `旁白 ${track.id ?? track.path} 的范围 ${startMs}–${endMs}ms 超出作品时长 ${durationMs}ms`,
        path: track.path,
        ...(track.id === undefined ? {} : { narrationId: track.id }),
        ...(track.sceneId === undefined ? {} : { sceneId: track.sceneId }),
      });
    }
    const previous = voiceTracks[index - 1];
    if (previous) {
      const previousEnd = (previous.startMs as number) + (previous.durationMs as number);
      if (startMs < previousEnd) {
        issues.push({
          layer: "timeline",
          check: "narration-timing",
          code: "narration_overlap",
          severity: "error",
          message: `旁白 ${previous.id ?? previous.path} 与 ${track.id ?? track.path} 重叠 ${previousEnd - startMs}ms`,
          path: track.path,
          ...(track.id === undefined ? {} : { narrationId: track.id }),
          ...(previous.id === undefined ? {} : { details: { previousId: previous.id } }),
        });
      }
    }
  }
  return issues;
};

export interface SoundTrackInput {
  kind?: string;
  id?: string;
  sceneId?: string;
  path: string;
  startMs?: number;
  durationMs?: number;
}

export const soundBoundsIssues = (tracks: readonly SoundTrackInput[], durationMs: number): QualityIssue[] => {
  const issues: QualityIssue[] = [];
  for (const track of tracks) {
    if (track.kind !== undefined && track.kind !== "sound") continue;
    if (track.startMs === undefined) continue;
    const endMs = track.durationMs === undefined ? undefined : track.startMs + track.durationMs;
    if (
      track.startMs < 0 ||
      track.startMs > durationMs + 1 ||
      (endMs !== undefined && endMs > durationMs + 1)
    ) {
      issues.push({
        layer: "timeline",
        check: "sound-bounds",
        code: "sound_out_of_bounds",
        severity: "error",
        message:
          endMs === undefined
            ? `音效 ${track.id ?? track.path} 的起点 ${track.startMs}ms 超出作品时长 ${durationMs}ms`
            : `音效 ${track.id ?? track.path} 的范围 ${track.startMs}–${endMs}ms 超出作品时长 ${durationMs}ms`,
        path: track.path,
        ...(track.id === undefined ? {} : { soundId: track.id }),
        ...(track.sceneId === undefined ? {} : { sceneId: track.sceneId }),
      });
    }
  }
  return issues;
};

/**
 * 读取项目并汇总一次整体拼图检查。`timesMs` 局部检查也可以调用它获得诊断，
 * 但是否写入 `.ff/quality.json` 由调用方决定。
 */
export const buildQualityReport = async (input: {
  projectDir: string;
  sheet: SheetResult;
  /** 调用方已完成的工程静态审计；省略时自行读取磁盘 */
  engineering?: EngineeringAudit;
  /** 入口页面（用于提示文案）；省略时按 page.html 描述 */
  entry?: string;
}): Promise<QualityReport> => {
  const { projectDir, sheet } = input;
  const issues: QualityIssue[] = [];
  const add = (issue: QualityIssue): void => {
    issues.push(issue);
  };

  /* ───────── engineering ───────── */

  const engineering = input.engineering ?? (await collectEngineeringIssues(projectDir));
  const timeline = engineering.timeline;
  for (const issue of engineering.issues) add(issue);

  /* ───────── timeline ───────── */

  if (timeline) {
    for (const issue of timelineConflictIssues(timeline)) add(issue);
  }

  const invalidCaptionIds = new Set(
    (timeline?.conflicts ?? [])
      .filter((conflict) => conflict.code === "invalid_caption" && conflict.captionId !== undefined)
      .map((conflict) => conflict.captionId as string),
  );
  const captions = getCaptions(sheet);
  for (const issue of captionTimingIssues(captions, sheet.durationMs, { invalidCaptionIds })) add(issue);

  const voiceTracks = (sheet.audioTracks ?? []).filter((track) => track.kind === "voice");
  for (const issue of narrationTimingIssues(voiceTracks, sheet.durationMs)) add(issue);

  for (const issue of soundBoundsIssues(sheet.audioTracks ?? [], sheet.durationMs)) add(issue);

  /* ───────── layout ───────── */

  const layoutMessages: Record<string, string> = {
    root_overflow: "根页面出现滚动溢出",
    content_outside_viewport: "可见内容越出视口",
    clipped_text: "文本被 overflow hidden / clip 裁切",
    caption_orphan: "字幕末行只剩一两个字，属于孤字换行",
    possible_blank_frame: "这一帧几乎没有任何可见内容，疑似空白帧",
  };
  const seenLayout = new Set<string>();
  for (const sample of sheet.layoutIssues ?? []) {
    const message = layoutMessages[sample.code];
    if (!message) continue;
    const key = `${sample.code}\u0000${sample.selector}\u0000${sample.text ?? ""}`;
    if (seenLayout.has(key)) continue;
    seenLayout.add(key);
    add({
      layer: "layout",
      check:
        sample.code === "root_overflow"
          ? "root-overflow"
          : sample.code === "clipped_text"
            ? "text-clipping"
            : sample.code === "caption_orphan"
              ? "caption-layout"
              : sample.code === "possible_blank_frame"
                ? "blank-frames"
                : "viewport-bounds",
      code: sample.code,
      // 空白帧可能是有意的黑场设计，只作为提示，不阻塞交付
      severity: sample.code === "possible_blank_frame" ? "warning" : "error",
      message: `${message}：${sample.selector}${sample.text ? `「${sample.text.slice(0, 60)}」` : ""}（t=${sample.timeMs}ms）`,
      frameMs: sample.timeMs,
      selector: sample.selector,
      ...(sample.text === undefined ? {} : { text: sample.text }),
      ...(sample.sceneId === undefined ? {} : { sceneId: sample.sceneId }),
      ...(sample.rect === undefined ? {} : { details: { rect: sample.rect } }),
    });
  }
  if (sheet.layoutAuditError !== undefined) {
    add({
      layer: "layout",
      check: "root-overflow",
      code: "layout_audit_failed",
      severity: "warning",
      message: `页面布局审计未完成：${sheet.layoutAuditError}`,
    });
  }

  /* ───────── render ───────── */

  for (const message of new Set(sheet.pageErrors ?? [])) {
    add({
      layer: "render",
      check: "page-errors",
      code: "page_error",
      severity: "error",
      message: `页面脚本报错：${message}`,
    });
  }
  for (const request of new Set(sheet.blockedRequests ?? [])) {
    add({
      layer: "render",
      check: "blocked-requests",
      code: "blocked_request",
      severity: "error",
      message: `页面引用了被拦截的外网请求：${request}`,
      path: request,
    });
  }
  if (sheet.durationSource === "default") {
    add({
      layer: "render",
      check: "duration",
      code: "default_duration",
      severity: "warning",
      message: "页面没有声明时长或有限动画，导出会退回默认 5 秒",
    });
  }
  for (const path of new Set(sheet.missingAudio ?? [])) {
    add({
      layer: "render",
      check: "audio-files",
      code: "page_audio_missing",
      severity: "error",
      message: `页面声明的音频文件不存在：${path}`,
      path,
    });
  }
  const entry = (input.entry ?? sheet.entry ?? PAGE_FILE).replaceAll("\\", "/").replace(/^\.\//, "");
  if (timeline && entry === PAGE_FILE) {
    const timelineAudioCount =
      timeline.voice.length + (timeline.music === undefined ? 0 : 1) + timeline.sounds.length;
    const pageAudioCount = (sheet.audioTracks ?? []).length;
    if (timelineAudioCount !== pageAudioCount) {
      add({
        layer: "render",
        check: "audio-alignment",
        code: "audio_timeline_mismatch",
        severity: "error",
        message: `${entry} 声明了 ${pageAudioCount} 条音频，但 composition 时间轴需要 ${timelineAudioCount} 条；重新执行 build_composition`,
        details: { pageAudioCount, timelineAudioCount },
      });
    }
  }

  const layers = Object.fromEntries(
    QUALITY_LAYERS.map((layer) => [layer, summarizeLayer(layer, issues)]),
  ) as Record<QualityLayerName, QualityLayerReport>;
  const overall = statusOf(issues);
  return {
    version: 1,
    overall,
    issueCount: issues.length,
    visualReviewRequired: true,
    layers,
    issues,
    visualReview: { required: true, reason: VISUAL_REVIEW_REASON },
  };
};
