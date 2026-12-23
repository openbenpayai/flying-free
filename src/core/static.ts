/**
 * 共享的诊断执行服务：静态检查（lint）、时间轴分析（timeline）、独立组装（build）
 * 与综合质量检查（check）。CLI 与 MCP 只负责各自的协议适配；这里不读写正式质量 /
 * 视觉验收 / 导出记录，也不隐式重新组装页面。
 */
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { PAGE_FILE } from "../artifacts.ts";
import { readComposition } from "../composition/composition.ts";
import { buildTimeline, readCaptionCues, readNarrationManifest, type Timeline } from "../composition/timeline.ts";
import { assembleComposition, type AssembleResult } from "../composition/assemble.ts";
import { protectProjectBeforeChange } from "../project/versions.ts";
import { withProjectWrite } from "../project/write-coordinator.ts";
import {
  captionTimingIssues,
  collectEngineeringIssues,
  mergeQualityReportIssues,
  narrationTimingIssues,
  soundBoundsIssues,
  summarizeQualityReport,
  timelineConflictIssues,
  type EngineeringAudit,
  type QualityIssue,
} from "../quality/report.ts";
import { resolveInside } from "../shared/path-guard.ts";
import { isSheetPreset, SHEET_PRESETS, type SheetPreset } from "../render/sheet.ts";
import { CliError } from "./errors.ts";
import { inspectCommand, type InspectResult } from "./commands.ts";
import { readStaticPageInfo, type StaticPageInfo } from "./page-static.ts";
import { summarizeInspect, type InspectSummary } from "./summary.ts";

export type CommandDetail = "summary" | "full";
export type DiagnosticStatus = "pass" | "warning" | "fail";

export const isCommandDetail = (value: unknown): value is CommandDetail =>
  value === "summary" || value === "full";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const errorCodeOf = (error: unknown, fallback: string): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : fallback;
};

const ensureProjectDir = async (projectDirInput: string): Promise<string> => {
  const projectDir = resolve(projectDirInput);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${projectDir}`, { code: "no_project" });
  }
  return projectDir;
};

const statusOfCounts = (errors: number, warnings: number): DiagnosticStatus =>
  errors > 0 ? "fail" : warnings > 0 ? "warning" : "pass";

export interface CompactQualityIssue {
  layer: QualityIssue["layer"];
  check: string;
  code: string;
  severity: QualityIssue["severity"];
  message: string;
  sceneId?: string;
  path?: string;
  captionId?: string;
  narrationId?: string;
  soundId?: string;
  frameMs?: number;
  selector?: string;
  text?: string;
}

const compactIssue = (issue: QualityIssue): CompactQualityIssue => ({
  layer: issue.layer,
  check: issue.check,
  code: issue.code,
  severity: issue.severity,
  message: issue.message,
  ...(issue.sceneId === undefined ? {} : { sceneId: issue.sceneId }),
  ...(issue.path === undefined ? {} : { path: issue.path }),
  ...(issue.captionId === undefined ? {} : { captionId: issue.captionId }),
  ...(issue.narrationId === undefined ? {} : { narrationId: issue.narrationId }),
  ...(issue.soundId === undefined ? {} : { soundId: issue.soundId }),
  ...(issue.frameMs === undefined ? {} : { frameMs: issue.frameMs }),
  ...(issue.selector === undefined ? {} : { selector: issue.selector }),
  ...(issue.text === undefined ? {} : { text: issue.text }),
});

const issueKey = (issue: QualityIssue): string =>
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

const dedupeIssues = (issues: readonly QualityIssue[]): QualityIssue[] => {
  const seen = new Set<string>();
  const out: QualityIssue[] = [];
  for (const issue of issues) {
    const key = issueKey(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
};

const isFileInside = async (projectDir: string, relativePath: string): Promise<"ok" | "missing" | "invalid"> => {
  if (/^data:/i.test(relativePath) || /^(?:https?:|\/\/)/i.test(relativePath)) return "ok";
  let target: string;
  try {
    target = await resolveInside(projectDir, relativePath);
  } catch {
    return "invalid";
  }
  const info = await stat(target).catch(() => undefined);
  return info?.isFile() ? "ok" : "missing";
};

/* ───────── lint ───────── */

export interface LintOptions {
  projectDir: string;
  detail?: CommandDetail;
  /** 入口页面（项目内相对路径），默认 page.html；草稿自检可传 drafts/A.html */
  entry?: string;
}

export interface LintResult {
  success: boolean;
  ok: boolean;
  command: "lint";
  status: DiagnosticStatus;
  project: string;
  dir: string;
  mode: "composition" | "page" | "empty";
  page: string | null;
  pageExists: boolean;
  compositionExists: boolean;
  errorCount: number;
  warningCount: number;
  issueCount: number;
  issues: CompactQualityIssue[] | QualityIssue[];
  timeline?: Timeline;
  detail: CommandDetail;
}

const readProjectMetaIssue = async (projectDir: string): Promise<QualityIssue | undefined> => {
  const file = join(projectDir, ".project.json");
  if (!existsSync(file)) {
    return {
      layer: "engineering",
      check: "project-config",
      code: "missing_project_meta",
      severity: "warning",
      message: "项目里缺少 .project.json（可用 init 初始化，或忽略此提示继续检查）",
      path: ".project.json",
    };
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        layer: "engineering",
        check: "project-config",
        code: "invalid_project_meta",
        severity: "error",
        message: ".project.json 结构不合法，应为对象",
        path: ".project.json",
      };
    }
    return undefined;
  } catch (error) {
    return {
      layer: "engineering",
      check: "project-config",
      code: "invalid_project_meta",
      severity: "error",
      message: `.project.json 无法解析：${errorMessage(error)}`,
      path: ".project.json",
    };
  }
};

/**
 * 静态工程检查：不启动浏览器、不写任何文件。
 * 检查工程配置、场景源码 / 素材清单、页面与时间轴音频引用、时间轴冲突与字幕 / 旁白 / 音效时间。
 */
const lintCommandWithContext = async (
  options: LintOptions,
): Promise<{ result: LintResult; engineering: EngineeringAudit }> => {
  const projectDir = await ensureProjectDir(options.projectDir);
  const detail = options.detail ?? "summary";
  if (!isCommandDetail(detail)) {
    throw new CliError("detail 可选 summary / full", { code: "invalid_args" });
  }

  const engineering = await collectEngineeringIssues(projectDir);
  const issues: QualityIssue[] = [...engineering.issues];
  const timeline = engineering.timeline;
  const compositionExists = engineering.compositionExists;
  const entry = (options.entry ?? PAGE_FILE).replaceAll("\\", "/").replace(/^\.\//, "");
  let pagePath: string;
  try {
    pagePath = await resolveInside(projectDir, entry);
  } catch (error) {
    throw new CliError(errorMessage(error), {
      code: "invalid_entry",
      hint: "entry 必须是项目目录内的相对路径，例如 page.html 或 drafts/A.html",
    });
  }
  const pageExists = existsSync(pagePath);
  const pageHtml = pageExists ? await readFile(pagePath, "utf8").catch(() => undefined) : undefined;

  const metaIssue = await readProjectMetaIssue(projectDir);
  if (metaIssue) issues.push(metaIssue);

  if (!compositionExists && !pageExists) {
    issues.push({
      layer: "engineering",
      check: "project-config",
      code: "no_page",
      severity: "error",
      message: `项目里既没有 ${entry} 也没有 composition.json；先写出页面或建立多场景工程`,
      path: entry,
    });
  }

  if (timeline) {
    issues.push(...timelineConflictIssues(timeline));
  }

  // 单页旁白清单里的音频文件同样要存在（多场景的引用由统一时间轴覆盖）
  const narration = await readNarrationManifest(projectDir);
  for (const segment of narration.segments) {
    const state = await isFileInside(projectDir, segment.file);
    if (state === "ok") continue;
    issues.push({
      layer: "engineering",
      check: "source-audio",
      code: "source_audio_missing",
      severity: "error",
      message: `旁白源文件不存在：${segment.file}`,
      path: segment.file,
      narrationId: segment.id,
    });
  }

  // 字幕时间检查：有 composition 时以统一时间轴为准，否则用页面声明时长
  const captions = await readCaptionCues(projectDir);
  const staticInfo: StaticPageInfo = pageHtml === undefined ? { audioPaths: [] } : readStaticPageInfo(pageHtml);
  // 草稿入口优先用自己的时长，避免被 composition 的总时长覆盖而误报字幕越界
  const durationMs =
    entry === PAGE_FILE ? timeline?.durationMs ?? staticInfo.durationMs : staticInfo.durationMs ?? timeline?.durationMs;
  if (pageExists && durationMs === undefined) {
    issues.push({
      layer: "render",
      check: "duration",
      code: "default_duration",
      severity: "warning",
      message: "页面没有声明时长，导出会按默认 5 秒处理",
    });
  }
  if (durationMs !== undefined) {
    if (durationMs < 1000 || durationMs > 300_000) {
      issues.push({
        layer: "render",
        check: "duration",
        code: "duration_out_of_range",
        severity: "warning",
        message: `声明的作品时长 ${durationMs}ms 不在 1–300 秒建议范围内`,
      });
    }
    const invalidCaptionIds = new Set(
      (timeline?.conflicts ?? [])
        .filter((conflict) => conflict.code === "invalid_caption" && conflict.captionId !== undefined)
        .map((conflict) => conflict.captionId as string),
    );
    issues.push(...captionTimingIssues(captions, durationMs, { invalidCaptionIds }));
    if (timeline) {
      issues.push(...narrationTimingIssues(timeline.voice, durationMs));
      issues.push(...soundBoundsIssues(timeline.sounds, durationMs));
    }
  } else {
    issues.push(...captionTimingIssues(captions, undefined));
  }

  // 页面声明 / HTML 属性中的音频引用：文件必须存在（带路径越界保护）
  const audioPaths = staticInfo.audioPaths;
  const checkedAudio = new Set<string>();
  for (const path of audioPaths) {
    const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
    if (checkedAudio.has(normalized)) continue;
    checkedAudio.add(normalized);
    const state = await isFileInside(projectDir, path);
    if (state === "ok") continue;
    issues.push({
      layer: "render",
      check: "audio-files",
      code: state === "invalid" ? "page_audio_path_invalid" : "page_audio_missing",
      severity: "error",
      message:
        state === "invalid"
          ? `页面音频路径越出项目目录：${path}`
          : `页面声明的音频文件不存在：${path}`,
      path,
    });
  }
  if (timeline && pageExists && entry === PAGE_FILE) {
    const timelineAudioCount = timeline.voice.length + (timeline.music === undefined ? 0 : 1) + timeline.sounds.length;
    const pageAudioCount = audioPaths.length;
    if (timelineAudioCount !== pageAudioCount) {
      issues.push({
        layer: "render",
        check: "audio-alignment",
        code: "audio_timeline_mismatch",
        severity: "error",
        message: `page.html 声明了 ${pageAudioCount} 条音频，但 composition 时间轴需要 ${timelineAudioCount} 条；重新执行 build_composition`,
        details: { pageAudioCount, timelineAudioCount },
      });
    }
  }

  const uniqueIssues = dedupeIssues(issues);
  const errorCount = uniqueIssues.filter((issue) => issue.severity === "error").length;
  const warningCount = uniqueIssues.length - errorCount;
  const status = statusOfCounts(errorCount, warningCount);
  const ok = errorCount === 0;
  const base = {
    success: ok,
    ok,
    command: "lint" as const,
    status,
    project: basename(projectDir),
    dir: projectDir,
    mode: compositionExists ? ("composition" as const) : pageExists ? ("page" as const) : ("empty" as const),
    page: pageExists ? entry : null,
    pageExists,
    compositionExists,
    errorCount,
    warningCount,
    issueCount: uniqueIssues.length,
    detail,
  };
  const result: LintResult =
    detail === "full"
      ? {
          ...base,
          issues: uniqueIssues,
          ...(timeline === undefined ? {} : { timeline }),
        }
      : {
          ...base,
          issues: uniqueIssues.map(compactIssue),
        };
  return { result, engineering };
};

export const lintCommand = async (options: LintOptions): Promise<LintResult> =>
  (await lintCommandWithContext(options)).result;

/* ───────── timeline ───────── */

export interface TimelineCommandOptions {
  projectDir: string;
  detail?: CommandDetail;
}

export interface TimelineSceneSummary {
  id: string;
  name: string;
  source: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  plannedDurationMs: number;
  narrationCount: number;
}

export interface TimelineSummary {
  success: boolean;
  ok: boolean;
  command: "timeline";
  hasComposition: boolean;
  status: DiagnosticStatus;
  project: string;
  dir: string;
  message?: string;
  durationMode?: Timeline["durationMode"];
  durationMs?: number;
  gapMs?: number;
  sceneCount: number;
  counts: { scenes: number; voice: number; sounds: number; captions: number };
  scenes: TimelineSceneSummary[];
  voice: Array<{
    id: string;
    sceneId: string;
    path: string;
    durationMs: number;
    startMs: number;
    endMs: number;
  }>;
  music?: Timeline["music"];
  sounds: Array<{ id: string; path: string; startMs: number; sceneId?: string; durationMs?: number }>;
  captions: Array<{ id: string; text: string; startMs: number; endMs: number; sceneId?: string }>;
  conflicts: Timeline["conflicts"];
  detail: CommandDetail;
  timeline?: Timeline;
}

export const timelineCommand = async (options: TimelineCommandOptions): Promise<TimelineSummary> => {
  const projectDir = await ensureProjectDir(options.projectDir);
  const detail = options.detail ?? "summary";
  if (!isCommandDetail(detail)) {
    throw new CliError("detail 可选 summary / full", { code: "invalid_args" });
  }
  let composition;
  try {
    composition = await readComposition(projectDir);
  } catch (error) {
    throw new CliError(errorMessage(error), { code: errorCodeOf(error, "invalid_composition") });
  }
  if (!composition) {
    return {
      success: true,
      ok: true,
      command: "timeline",
      hasComposition: false,
      status: "warning",
      project: basename(projectDir),
      dir: projectDir,
      message: "项目没有 composition.json：单页工程没有多场景时间轴；需要分幕时先用 manage_scenes 建立场景工程",
      sceneCount: 0,
      counts: { scenes: 0, voice: 0, sounds: 0, captions: 0 },
      scenes: [],
      voice: [],
      sounds: [],
      captions: [],
      conflicts: [],
      detail,
    };
  }
  const timeline = await buildTimeline(projectDir, composition);
  const conflicts = timeline.conflicts;
  const ok = conflicts.length === 0;
  const status: DiagnosticStatus = ok ? "pass" : "fail";
  const base: TimelineSummary = {
    success: ok,
    ok,
    command: "timeline",
    hasComposition: true,
    status,
    project: basename(projectDir),
    dir: projectDir,
    durationMode: timeline.durationMode,
    durationMs: timeline.durationMs,
    gapMs: timeline.gapMs,
    sceneCount: timeline.scenes.length,
    counts: {
      scenes: timeline.scenes.length,
      voice: timeline.voice.length,
      sounds: timeline.sounds.length,
      captions: timeline.captions.length,
    },
    scenes: timeline.scenes.map((scene) => ({
      id: scene.id,
      name: scene.name,
      source: scene.source,
      startMs: scene.startMs,
      endMs: scene.endMs,
      durationMs: scene.localDurationMs,
      plannedDurationMs: scene.plannedDurationMs,
      narrationCount: scene.narration.length,
    })),
    voice: timeline.voice.map((voice) => ({
      id: voice.id,
      sceneId: voice.sceneId,
      path: voice.path,
      durationMs: voice.durationMs,
      startMs: voice.startMs,
      endMs: voice.endMs,
    })),
    ...(timeline.music === undefined ? {} : { music: timeline.music }),
    sounds: timeline.sounds.map((sound) => ({
      id: sound.id,
      path: sound.path,
      startMs: sound.startMs,
      ...(sound.sceneId === undefined ? {} : { sceneId: sound.sceneId }),
      ...(sound.durationMs === undefined ? {} : { durationMs: sound.durationMs }),
    })),
    captions: timeline.captions.map((caption) => ({
      id: caption.id,
      text: caption.text,
      startMs: caption.startMs,
      endMs: caption.endMs,
      ...(caption.sceneId === undefined ? {} : { sceneId: caption.sceneId }),
    })),
    conflicts,
    detail,
    ...(detail === "full" ? { timeline } : {}),
  };
  return base;
};

/* ───────── build ───────── */

export interface AssembleSafelyOptions {
  /** false 时只校验不写入：不加写入锁、不留存备份 */
  write?: boolean;
  /** 测试注入：替换组装实现 */
  assemble?: (projectDir: string, options: { write?: boolean }) => Promise<AssembleResult>;
  backupLabel?: string;
}

/** 统一组装入口：CLI build 与 MCP build_composition 共用同一套写入锁与组装前备份。 */
export const assembleCompositionSafely = async (
  projectDir: string,
  options: AssembleSafelyOptions = {},
): Promise<AssembleResult> => {
  const write = options.write !== false;
  const assemble = options.assemble ?? assembleComposition;
  if (!write) return assemble(projectDir, { write: false });
  return withProjectWrite(projectDir, async () => {
    await protectProjectBeforeChange(projectDir, options.backupLabel ?? "重新组装 page.html 前自动留存");
    return assemble(projectDir, { write: true });
  });
};

export interface BuildCommandOptions {
  projectDir: string;
  dryRun?: boolean;
  detail?: CommandDetail;
  /** 测试注入：替换组装实现 */
  runAssemble?: (projectDir: string, options: { write?: boolean }) => Promise<AssembleResult>;
}

export interface BuildCommandResult {
  success: boolean;
  ok: boolean;
  command: "build";
  status: DiagnosticStatus;
  project: string;
  dir: string;
  dryRun: boolean;
  page: string | null;
  title?: string;
  durationMs: number;
  sceneCount: number;
  conflicts: AssembleResult["conflicts"];
  warnings: string[];
  fingerprint?: string;
  scenes?: AssembleResult["scenes"];
  detail: CommandDetail;
}

export const buildCommand = async (options: BuildCommandOptions): Promise<BuildCommandResult> => {
  const projectDir = await ensureProjectDir(options.projectDir);
  const detail = options.detail ?? "summary";
  if (!isCommandDetail(detail)) {
    throw new CliError("detail 可选 summary / full", { code: "invalid_args" });
  }
  const dryRun = options.dryRun === true;
  let result: AssembleResult;
  try {
    result = await assembleCompositionSafely(projectDir, {
      write: !dryRun,
      ...(options.runAssemble === undefined ? {} : { assemble: options.runAssemble }),
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(errorMessage(error), { code: errorCodeOf(error, "build_failed") });
  }
  const status: DiagnosticStatus = !result.ok ? "fail" : result.warnings.length > 0 ? "warning" : "pass";
  const ok = result.ok;
  return {
    success: ok,
    ok,
    command: "build",
    status,
    project: basename(projectDir),
    dir: projectDir,
    dryRun,
    page: result.page,
    ...(result.title === undefined ? {} : { title: result.title }),
    durationMs: result.durationMs,
    sceneCount: result.scenes.length,
    conflicts: result.conflicts,
    warnings: result.warnings,
    ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
    ...(detail === "full" ? { scenes: result.scenes } : {}),
    detail,
  };
};

/* ───────── check ───────── */

export interface CheckCommandOptions {
  projectDir: string;
  preset?: string;
  entry?: string;
  canvas?: string;
  detail?: CommandDetail;
  /** 测试注入：替换 inspect 实现，保证单次 Chrome 调用与可控耗时 */
  runInspect?: typeof inspectCommand;
}

export interface CheckScreenshot {
  name?: string;
  output: string;
  outputPath: string;
}

export interface CheckCommandResult extends Omit<InspectSummary, "status" | "report" | "success"> {
  success: boolean;
  ok: boolean;
  command: "check";
  status: DiagnosticStatus;
  project: string;
  dir: string;
  entry: string;
  output: string;
  outputPath: string;
  cover?: string;
  screenshots: CheckScreenshot[];
  detail: CommandDetail;
  quality?: InspectResult["quality"];
  audit?: InspectResult["audit"];
  layoutIssues?: InspectResult["layoutIssues"];
  audioTracks?: InspectResult["audioTracks"];
  missingAudio?: InspectResult["missingAudio"];
  blockedRequests?: InspectResult["blockedRequests"];
  pageErrors?: InspectResult["pageErrors"];
  warnings?: InspectResult["warnings"];
  detailCrops?: InspectResult["detailCrops"];
  timings?: InspectResult["timings"];
  groups?: InspectResult["groups"];
}

export const checkCommand = async (options: CheckCommandOptions): Promise<CheckCommandResult> => {
  const projectDir = await ensureProjectDir(options.projectDir);
  const detail = options.detail ?? "summary";
  if (!isCommandDetail(detail)) {
    throw new CliError("detail 可选 summary / full", { code: "invalid_args" });
  }
  const presetValue = options.preset ?? "standard";
  if (!isSheetPreset(presetValue)) {
    throw new CliError(`--preset 只能是 ${SHEET_PRESETS.join(" / ")}（收到 ${presetValue}）`, {
      code: "invalid_args",
    });
  }
  const preset: SheetPreset = presetValue;
  const runInspect = options.runInspect ?? inspectCommand;
  const entry = options.entry ?? PAGE_FILE;
  // 静态检查（配置 / 素材 / 音频引用 / 时间轴 / 字幕）不启动 Chrome；与运行时审计合并去重
  const staticOutcome = await lintCommandWithContext({ projectDir, detail: "full", entry });
  const staticCheck = staticOutcome.result;
  const result = await runInspect({
    projectDir,
    preset,
    entry,
    // 复用已完成的工程静态审计，避免大素材工程在 check 里读两遍磁盘
    precomputedEngineering: staticOutcome.engineering,
    ...(options.canvas === undefined ? {} : { canvas: options.canvas }),
  });
  const mergedQuality = mergeQualityReportIssues(result.quality, staticCheck.issues as QualityIssue[]);
  const mergedResult: InspectResult = {
    ...result,
    quality: mergedQuality,
    audit: summarizeQualityReport(mergedQuality),
  };
  const summary = summarizeInspect(mergedResult, { reportFile: null });
  const screenshots: CheckScreenshot[] =
    result.groups !== undefined && result.groups.length > 0
      ? result.groups.map((group) => ({
          name: group.name,
          output: group.output,
          outputPath: group.outputPath,
        }))
      : [{ output: result.output, outputPath: result.outputPath }];
  const status = mergedResult.quality.overall;
  const ok = status !== "fail";
  const base: CheckCommandResult = {
    ...summary,
    success: ok,
    ok,
    command: "check",
    status,
    project: result.project,
    dir: result.dir,
    entry: result.entry,
    output: result.output,
    outputPath: result.outputPath,
    ...(result.cover === undefined ? {} : { cover: result.cover }),
    screenshots,
    detail,
  };
  return detail === "full"
    ? {
        ...base,
        quality: mergedResult.quality,
        audit: mergedResult.audit,
        layoutIssues: mergedResult.layoutIssues,
        audioTracks: mergedResult.audioTracks,
        missingAudio: mergedResult.missingAudio,
        blockedRequests: mergedResult.blockedRequests,
        pageErrors: mergedResult.pageErrors,
        warnings: mergedResult.warnings,
        ...(mergedResult.detailCrops === undefined ? {} : { detailCrops: mergedResult.detailCrops }),
        ...(mergedResult.timings === undefined ? {} : { timings: mergedResult.timings }),
        ...(mergedResult.groups === undefined ? {} : { groups: mergedResult.groups }),
      }
    : base;
};
