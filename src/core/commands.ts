/**
 * Agent 友好的 CLI 子命令实现（`npx flying-free doctor / skills / skill / init / inspect / render`）。
 *
 * 设计约定：
 * - 只封装现有能力（技能加载、项目元信息、多帧截图、视频导出），不另起一套渲染引擎；
 * - 不读任何模型设置或密钥；
 * - 每个函数返回可 JSON 序列化的结果对象，打印与退出码交给 `main.ts`。
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGuides, type Guide } from "../skills/index.ts";
import { resolveInside } from "../shared/path-guard.ts";
import { defaultSpecVideoFile } from "../artifacts.ts";
import { COVER_FILE } from "../render/cover.ts";
import { detectDeps } from "../render/deps.ts";
import {
  exportVideo,
  ExportError,
  isCanvas,
  type Canvas,
  type ExportOptions,
  type ExportProgress,
  type ExportResult,
  type TechnicalCheck,
} from "../render/export.ts";
import { isResolution, RESOLUTIONS, specKeyOf, specOfSize, specSizeOf, type Resolution } from "../render/specs.ts";
import {
  isSheetSampling,
  previewSheet,
  SHEET_DEFAULT_FRAMES,
  SHEET_MAX_FRAMES,
  SHEET_MAX_CROPS,
  SHEET_MAX_GROUPS,
  SHEET_SAMPLINGS,
  type SheetAudioTrack,
  type SheetCoverage,
  type SheetDetailCrop,
  type SheetGroupOptions,
  type SheetGroupResult,
  type SheetIncludeOptions,
  type SheetIssue,
  type SheetLayoutIssue,
  type SheetOptions,
  type SheetResult,
  type SheetPreset,
  type SheetSampling,
  type SheetTimings,
} from "../render/sheet.ts";
import {
  buildQualityReport,
  summarizeQualityReport,
  type EngineeringAudit,
  type QualityAuditSummary,
  type QualityReport,
} from "../quality/report.ts";
import {
  synthesizeVoice,
  VoiceError,
  type NarrationSegment,
  type SynthesizeVoiceResult,
  type VoiceSegmentInput,
} from "../audio/tts.ts";
import {
  ensureProject,
  isProjectId,
  readProjectMeta,
  writeProjectMeta,
  type ProjectMeta,
} from "../project/project.ts";
import { CliError } from "./errors.ts";

/** 与 bin/flying-free.mjs、package.json 的 engines 保持一致。 */
export const MIN_NODE_VERSION = "22.19.0";
export const CANVAS_VALUES: readonly Canvas[] = ["16:9", "9:16", "1:1", "4:5"];

export const packageRootOf = (): string => resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const compareVersion = (version: string, minimum: string): boolean => {
  const parse = (value: string): number[] =>
    value.split(".").map((part) => {
      const parsed = Number.parseInt(part, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    });
  const a = parse(version);
  const b = parse(minimum);
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
};

/* ───────── doctor ───────── */

export interface DoctorReport {
  success: boolean;
  platform: string;
  node: { version: string; required: string; ok: boolean };
  /** 截图自检只需要 Chrome */
  inspect: { ok: boolean; chrome: string | null };
  /** 导出 MP4 需要 Chrome + ffmpeg + ffprobe */
  render: { ok: boolean; chrome: string | null; ffmpeg: string | null; ffprobe: string | null };
  skills: { ok: boolean; count: number; dir: string | null };
  viewer: { ok: boolean; webDist: boolean };
  voice: {
    /** 能否真的合成并测量旁白时长 */
    ok: boolean;
    defaultEngine: "edge";
    edge: true;
    minimaxConfigured: boolean;
    doubaoConfigured: boolean;
    say: string | null;
    ffmpeg: string | null;
    ffprobe: string | null;
    /** 不能合成时缺什么、怎么补；能合成时为空 */
    blockers: string[];
    /** 推荐怎么配：默认用什么引擎，什么情况下要配密钥 */
    recommendation: string;
  };
  missing: string[];
  hints: string[];
}

export const doctorCommand = async (
  options: {
    packageRoot: string;
    env?: NodeJS.ProcessEnv;
    exists?: (path: string) => boolean;
    nodeVersion?: string;
  },
): Promise<DoctorReport> => {
  const exists = options.exists ?? existsSync;
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const nodeOk = compareVersion(nodeVersion, MIN_NODE_VERSION);
  const deps = detectDeps({
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.exists === undefined ? {} : { exists: options.exists }),
  });

  let skills: DoctorReport["skills"] = { ok: false, count: 0, dir: null };
  try {
    const index = await loadGuides(options.packageRoot);
    const count = index.list().length;
    skills = { ok: count > 0, count, dir: index.dir };
  } catch {
    // Skill 目录缺失：保留 ok:false，原因写进 hints
  }

  const webDist = exists(join(options.packageRoot, "web", "dist", "viewer.html"));
  const missing: string[] = [];
  const hints: string[] = [];
  if (!nodeOk) {
    missing.push("node");
    hints.push(`升级 Node.js 到 >= ${MIN_NODE_VERSION}（当前 v${nodeVersion}）：https://nodejs.org`);
  }
  for (const item of deps.missing) {
    missing.push(item.name);
    hints.push(item.hint);
  }
  if (!skills.ok) {
    missing.push("skills");
    hints.push("随包 Skill 目录缺失或为空：npm 包不完整，重新安装 flying-free。");
  }
  const inspectOk = deps.chrome !== undefined;
  const renderOk = deps.chrome !== undefined && deps.ffmpeg !== undefined && deps.ffprobe !== undefined;
  const env = options.env ?? process.env;
  const sayPath = env.FF_SAY_PATH && exists(env.FF_SAY_PATH)
    ? env.FF_SAY_PATH
    : process.platform === "darwin" && exists("/usr/bin/say")
      ? "/usr/bin/say"
      : null;
  // 旁白就绪判断：缺什么当场说清楚，不要让 Agent 合成到一半才发现
  const voiceBlockers: string[] = [];
  if (deps.ffprobe === undefined) {
    voiceBlockers.push("缺少 ffprobe：无法测量旁白真实时长（合成后没法按实测排时间轴）。安装 ffmpeg 或用 FF_FFPROBE_PATH 指定。");
  }
  if (deps.ffmpeg === undefined) {
    voiceBlockers.push("缺少 ffmpeg：无法做响度处理与音频转换（可用 normalize: false 规避）。安装 ffmpeg 或用 FF_FFMPEG_PATH 指定。");
  }
  return {
    success: nodeOk && inspectOk && renderOk && skills.ok,
    platform: `${process.platform}-${process.arch}`,
    node: { version: nodeVersion, required: `>=${MIN_NODE_VERSION}`, ok: nodeOk },
    inspect: { ok: inspectOk, chrome: deps.chrome ?? null },
    render: { ok: renderOk, chrome: deps.chrome ?? null, ffmpeg: deps.ffmpeg ?? null, ffprobe: deps.ffprobe ?? null },
    skills,
    viewer: { ok: webDist, webDist },
    voice: {
      ok: voiceBlockers.length === 0,
      defaultEngine: "edge",
      edge: true,
      minimaxConfigured: Boolean(env.MINIMAX_API_KEY?.trim()),
      doubaoConfigured: Boolean((env.DOUBAO_TTS_APP_ID ?? env.VOLC_TTS_APP_ID)?.trim() && (env.DOUBAO_TTS_ACCESS_TOKEN ?? env.VOLC_TTS_ACCESS_TOKEN)?.trim()),
      say: sayPath,
      ffmpeg: deps.ffmpeg ?? null,
      ffprobe: deps.ffprobe ?? null,
      blockers: voiceBlockers,
      recommendation:
        voiceBlockers.length === 0
          ? "Edge TTS 免密钥即可用（中文纪录片口吻建议 zh-CN-YunxiNeural）；需要指定音色或更强表现力时再配 MiniMax / 豆包密钥。"
          : "旁白依赖未就绪：按 blockers 补齐后重试；不想装 ffmpeg 时可关闭响度处理，但没有 ffprobe 无法测量真实时长。",
    },
    missing,
    hints,
  };
};

/* ───────── skills / skill ───────── */

export interface SkillSummary {
  id: string;
  title: string;
  description: string;
}

export interface SkillsResult {
  success: true;
  count: number;
  skills: readonly SkillSummary[];
}

export const skillsCommand = async (packageRoot: string): Promise<SkillsResult> => {
  const index = await loadGuides(packageRoot);
  const skills = index.list().map((guide) => ({ id: guide.name, title: guide.title, description: guide.description }));
  return { success: true, count: skills.length, skills };
};

export interface SkillResult {
  success: true;
  id: string;
  title: string;
  description: string;
  source: string;
}

export const skillCommand = async (packageRoot: string, id: string): Promise<SkillResult> => {
  const index = await loadGuides(packageRoot);
  const guide: Guide | undefined = index.get(id);
  if (!guide) {
    const available = index.list().map((item) => item.name);
    throw new CliError(`没有这份 Skill 文档：${id}`, {
      code: "unknown_skill",
      hint: `可用：${available.join("、")}（先运行 npx -y flying-free skills 看说明）`,
    });
  }
  return {
    success: true,
    id: guide.name,
    title: guide.title,
    description: guide.description,
    source: guide.source,
  };
};

/* ───────── init ───────── */

export interface InitOptions {
  cwd?: string;
  /** 目标目录（相对 cwd 或绝对路径）；目录名就是项目 id */
  target: string;
  canvas?: string;
  title?: string;
  packageRoot?: string;
}

export interface InitResult {
  success: true;
  /** 本次是否新建了项目元信息（false = 已存在，只更新传入的字段） */
  created: boolean;
  id: string;
  dir: string;
  title: string;
  canvas: Canvas;
}

export const initCommand = async (options: InitOptions): Promise<InitResult> => {
  const cwd = options.cwd ?? process.cwd();
  const dir = resolve(cwd, options.target);
  const id = basename(dir);
  if (!isProjectId(id)) {
    throw new CliError(
      `项目目录名「${id}」不能作为飞行项目 id：需以字母或数字开头，只含字母、数字、点、下划线、连字符，最长 64 个字符。`,
      { code: "invalid_project_id", hint: "换一个 ASCII 目录名，例如 pythagorean 或 math-demo；项目 id 即目录名。" },
    );
  }

  const info = await stat(dir).catch(() => undefined);
  if (info && !info.isDirectory()) {
    throw new CliError(`目标不是目录：${dir}`, { code: "invalid_target" });
  }

  const created = !existsSync(join(dir, ".project.json"));
  const before: ProjectMeta = await ensureProject(dir, id);
  let canvas: Canvas;
  if (options.canvas !== undefined) {
    if (!isCanvas(options.canvas)) {
      throw new CliError(`不支持的画幅：${options.canvas}（可选 ${CANVAS_VALUES.join(" / ")}）`, {
        code: "invalid_canvas",
      });
    }
    canvas = options.canvas;
  } else if (isCanvas(before.canvas)) {
    // 已有项目省略画幅时保持原值，只更新传入字段。
    canvas = before.canvas;
  } else {
    canvas = "16:9";
  }

  await mkdir(dir, { recursive: true });
  const patch: Partial<ProjectMeta> = {};
  if (options.canvas !== undefined || !isCanvas(before.canvas)) patch.canvas = canvas;
  const title = options.title?.trim();
  if (title) patch.title = title;
  else if (!before.title) patch.title = id;
  const meta = await writeProjectMeta(dir, patch);

  return {
    success: true,
    created,
    id,
    dir,
    title: meta.title ?? id,
    canvas: isCanvas(meta.canvas) ? meta.canvas : canvas,
  };
};

/* ───────── inspect ───────── */

export interface InspectOptions {
  projectDir: string;
  frames?: number;
  /** 验收预设：quick / standard / refine，一次展开整体 + 首尾 + 转场采样 */
  preset?: SheetPreset;
  /** 预设里各采样是否启用 */
  include?: SheetIncludeOptions;
  /** 指定截图时刻（毫秒）；与 frames 互斥 */
  timesMs?: number[];
  /** 一次采样多组整体 / 局部画面；与顶层 sampling / frames / timesMs 互斥 */
  groups?: readonly InspectSheetGroupOptions[];
  /** 整体采样策略：等间隔、每幕 previewAt 或每个转场边界前后；默认 uniform */
  sampling?: SheetSampling;
  canvas?: string;
  /** 入口页面（项目内相对路径），默认 page.html；草稿自检可传 drafts/A.html */
  entry?: string;
  /** 拼图输出路径（项目内相对路径）；整体检查默认 preview.jpg，定点检查默认 preview-detail.jpg */
  output?: string;
  /** 内部复用：调用方已完成工程静态审计时直接传入，避免重复读盘（不对外暴露） */
  precomputedEngineering?: EngineeringAudit;
  /** 测试注入：替换 previewSheet 实现 */
  runSheet?: (options: SheetOptions) => Promise<SheetResult>;
}

export interface InspectSheetGroupOptions extends SheetGroupOptions {
  /** 该组拼图的项目内相对输出路径；省略时自动生成不冲突的文件名 */
  output?: string;
}

export interface InspectGroupResult {
  name: string;
  targeted: boolean;
  output: string;
  outputPath: string;
  width: number;
  height: number;
  frames: number;
  timesMs: number[];
  durationMs: number;
  durationSource: SheetResult["durationSource"];
  sampling: SheetSampling;
  coverage: SheetCoverage;
  layoutIssues: SheetLayoutIssue[];
  /** 该组拼图的 JPEG 字节数（不含图片本身：二进制不进 JSON） */
  bytes: number;
  warnings: string[];
}

/**
 * 问题处的原分辨率局部截图：写成项目里的文件并回传路径。
 * 图片二进制不进 JSON（Buffer 序列化后会膨胀几十倍，把上下文吃满）。
 */
export interface InspectDetailCrop {
  timeMs: number;
  selector: string;
  sceneId?: string;
  clip: { x: number; y: number; width: number; height: number };
  /** 该截图在本次自检里的原始序号（0 开始）；issues[].cropIndex 指的就是它 */
  cropIndex: number;
  /** 项目内相对路径，例如 preview-crop-1.jpg */
  output: string;
  outputPath: string;
  bytes: number;
}

export interface InspectResult {
  success: true;
  project: string;
  dir: string;
  entry: string;
  output: string;
  outputPath: string;
  /** 自检 page.html 时顺带写出的作品封面（cover.jpg）；草稿自检不写 */
  cover?: string;
  width: number;
  height: number;
  frames: number;
  timesMs: number[];
  durationMs: number;
  durationSource: SheetResult["durationSource"];
  sampling: SheetSampling;
  coverage: SheetCoverage;
  audioTracks: SheetAudioTrack[];
  missingAudio: string[];
  layoutIssues: SheetLayoutIssue[];
  blockedRequests: string[];
  pageErrors: string[];
  /** 自动生成四层报告；仍需 Agent 实际查看拼图完成视觉复检 */
  quality: QualityReport;
  /** 写入项目状态与快速展示用的紧凑摘要 */
  audit: QualityAuditSummary;
  bytes: number;
  warnings: string[];
  /** 本次自检总耗时（毫秒）：用来对照提速效果 */
  elapsedMs: number;
  /** 结构化问题清单：一次调用就把要修的地方说清楚 */
  issues?: SheetIssue[];
  /** 问题处的原分辨率局部截图（已写成项目里的文件，带相对 / 绝对路径） */
  detailCrops?: InspectDetailCrop[];
  /** 实际生效的验收预设 */
  preset?: SheetPreset;
  /** 预设合并后的采样开关 */
  include?: SheetIncludeOptions;
  /** 预设自动降级 / 拆组的原因 */
  presetNotes?: string[];
  /** 分阶段耗时（毫秒） */
  timings?: SheetTimings;
  /** 多组采样时按请求顺序返回每组拼图与独立输出路径。 */
  groups?: InspectGroupResult[];
}

export const inspectCommand = async (options: InspectOptions): Promise<InspectResult> => {
  const startedAt = Date.now();
  const projectDir = resolve(options.projectDir);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${projectDir}`, { code: "no_project" });
  }
  const validateGroup = (
    group: SheetGroupOptions,
    label: string,
  ): { sampling: SheetSampling; targeted: boolean; frames?: number; timesMs?: number[] } => {
    if (group.frames !== undefined && group.timesMs !== undefined) {
      throw new CliError(`${label}frames 与 timesMs 不能同时传入`, { code: "invalid_args" });
    }
    const sampling = group.sampling ?? "uniform";
    if (!isSheetSampling(sampling)) {
      throw new CliError(`${label}sampling 只能是 ${SHEET_SAMPLINGS.join(" / ")}（收到 ${String(sampling)}）`, {
        code: "invalid_args",
      });
    }
    const targeted = group.timesMs !== undefined;
    if (targeted && sampling !== "uniform") {
      throw new CliError(`${label}timesMs 与 sampling 的 scenes / transitions 模式不能同时使用`, {
        code: "invalid_args",
      });
    }
    if (!targeted && sampling !== "uniform" && group.frames !== undefined) {
      throw new CliError(`${label}sampling=${sampling} 由场景时间轴决定帧数与时刻，不能同时传 frames`, {
        code: "invalid_args",
      });
    }
    const frames = group.frames ?? SHEET_DEFAULT_FRAMES;
    if (
      !targeted &&
      sampling === "uniform" &&
      (!Number.isInteger(frames) || frames < 1 || frames > SHEET_MAX_FRAMES)
    ) {
      throw new CliError(`${label}帧数要在 1–${SHEET_MAX_FRAMES} 之间（收到 ${group.frames}）`, {
        code: "invalid_args",
      });
    }
    if (group.timesMs !== undefined) {
      if (group.timesMs.length < 1 || group.timesMs.length > SHEET_MAX_FRAMES) {
        throw new CliError(`${label}timesMs 要包含 1–${SHEET_MAX_FRAMES} 个时间点（收到 ${group.timesMs.length} 个）`, {
          code: "invalid_args",
        });
      }
      if (group.timesMs.some((time) => !Number.isInteger(time) || time < 0)) {
        throw new CliError(`${label}timesMs 的每个时间点都必须是非负整数毫秒`, { code: "invalid_args" });
      }
    }
    return { sampling, targeted, ...(group.frames === undefined ? {} : { frames }), ...(group.timesMs === undefined ? {} : { timesMs: group.timesMs }) };
  };

  const grouped = options.groups !== undefined;
  const presetMode = options.preset !== undefined;
  if (grouped && presetMode) {
    throw new CliError("preset 与 groups 不能同时传入；要精细控制采样请只用 groups", { code: "invalid_args" });
  }
  if (grouped && (options.sampling !== undefined || options.frames !== undefined || options.timesMs !== undefined)) {
    throw new CliError("groups 与顶层 sampling / frames / timesMs 不能同时传入", { code: "invalid_args" });
  }
  if (presetMode && (options.sampling !== undefined || options.frames !== undefined || options.timesMs !== undefined)) {
    throw new CliError("preset 与顶层 sampling / frames / timesMs 不能同时传入", { code: "invalid_args" });
  }
  if (options.groups !== undefined && (options.groups.length < 1 || options.groups.length > SHEET_MAX_GROUPS)) {
    throw new CliError(`groups 要包含 1–${SHEET_MAX_GROUPS} 组（收到 ${options.groups.length} 组）`, {
      code: "invalid_args",
    });
  }
  const singleSampling = grouped ? "uniform" : options.sampling ?? "uniform";
  const singleTargeted = options.timesMs !== undefined;
  // groups 按「多组」走；preset 交给 previewSheet 展开——它要先看页面声明了多少场景，
  // 才能决定转场组要不要降级 / 拆组，CLI 在这里提前展开会把这层能力挡掉
  const multiGroup = grouped;
  const requestedGroups: readonly InspectSheetGroupOptions[] = grouped
    ? (options.groups ?? [])
    : [
        {
          name: "整体",
          ...(options.sampling === undefined ? {} : { sampling: options.sampling }),
          ...(options.frames === undefined ? {} : { frames: options.frames }),
          ...(options.timesMs === undefined ? {} : { timesMs: options.timesMs }),
        },
      ];
  const validatedGroups = requestedGroups.map((group, index) =>
    validateGroup(group, multiGroup ? `第 ${index + 1} 组（${group.name ?? ""}）：` : ""),
  );
  if (options.canvas !== undefined && !isCanvas(options.canvas)) {
    throw new CliError(`不支持的画幅：${options.canvas}（可选 ${CANVAS_VALUES.join(" / ")}）`, {
      code: "invalid_canvas",
    });
  }

  const slugOf = (name: string | undefined, index: number): string => {
    const slug = (name ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
    return slug || `group-${index + 1}`;
  };
  /** 为一组采样挑一个不与已有输出冲突的项目内路径。 */
  const usedOutputs = new Set<string>();
  const reserveOutput = async (
    name: string | undefined,
    index: number,
    targeted: boolean,
    explicit: string | undefined,
    count: number,
  ): Promise<{ output: string; outputPath: string; targeted: boolean }> => {
    let output =
      explicit ??
      (index === 0
        ? targeted
          ? "preview-detail.jpg"
          : "preview.jpg"
        : `${targeted ? "preview-detail" : "preview"}-${slugOf(name, index)}.jpg`);
    if (usedOutputs.has(output)) {
      if (explicit !== undefined) {
        throw new CliError(`多组拼图输出路径不能重复：${output}`, { code: "invalid_output" });
      }
      let suffix = 2;
      const stem = output.replace(/\.jpg$/i, "");
      while (usedOutputs.has(`${stem}-${suffix}.jpg`)) suffix += 1;
      output = `${stem}-${suffix}.jpg`;
    }
    usedOutputs.add(output);
    let outputPath: string;
    try {
      outputPath = await resolveInside(projectDir, output);
    } catch (error) {
      throw new CliError(error instanceof Error ? error.message : String(error), {
        code: "invalid_output",
        hint: "--output / groups[].output 必须是项目目录内的相对路径，例如 preview.jpg",
      });
    }
    void count;
    return { output, outputPath, targeted };
  };
  const outputs: Array<{ output: string; outputPath: string; targeted: boolean }> = [];
  if (!presetMode) {
    for (let index = 0; index < validatedGroups.length; index += 1) {
      const group = validatedGroups[index] as ReturnType<typeof validateGroup>;
      const source = requestedGroups[index];
      outputs.push(
        await reserveOutput(
          source?.name,
          index,
          group.targeted,
          source?.output ?? (index === 0 ? options.output : undefined),
          validatedGroups.length,
        ),
      );
    }
  }

  const runSheet = options.runSheet ?? previewSheet;
  let result: SheetResult;
  try {
    result = await runSheet({
      projectDir,
      ...(presetMode
        ? {
            preset: options.preset as SheetPreset,
            ...(options.include === undefined ? {} : { include: options.include }),
          }
        : multiGroup
          ? { groups: requestedGroups.map(({ output: _output, ...group }) => group) }
          : {
              sampling: singleSampling,
              ...(singleTargeted
                ? { timesMs: options.timesMs, includeCover: false }
                : singleSampling === "uniform"
                  ? { frames: options.frames ?? SHEET_DEFAULT_FRAMES }
                  : {}),
            }),
      ...(options.canvas === undefined ? {} : { canvas: options.canvas }),
      ...(options.entry === undefined ? {} : { entry: options.entry }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = message.includes("还没有 page.html") ? "no_page" : "inspect_failed";
    throw new CliError(message, { code });
  }

  const singleGroupResult = (name: string, targeted: boolean): SheetGroupResult => ({
    name,
    targeted,
    sampling: result.coverage.sampling,
    frames: result.frames,
    timesMs: result.timesMs,
    coverage: result.coverage,
    layoutIssues: result.layoutIssues,
    ...(result.layoutAuditError === undefined ? {} : { layoutAuditError: result.layoutAuditError }),
    image: result.image,
  });
  const renderedGroups =
    result.groups !== undefined && result.groups.length > 0
      ? result.groups
      : [singleGroupResult(requestedGroups[0]?.name?.trim() || "整体", validatedGroups[0]?.targeted ?? singleTargeted)];

  const warningsFor = (sheet: { blockedRequests: readonly string[]; pageErrors: readonly string[]; durationSource: SheetResult["durationSource"] }): string[] => {
    const warnings: string[] = [];
    if (sheet.blockedRequests.length > 0) {
      warnings.push(
        `页面引用了 ${sheet.blockedRequests.length} 个外网地址，自检与导出时会被拦截：${sheet.blockedRequests.slice(0, 3).join("、")}`,
      );
    }
    if (sheet.pageErrors.length > 0) {
      warnings.push(`页面有 ${sheet.pageErrors.length} 条报错：${sheet.pageErrors.slice(0, 3).join("；")}`);
    }
    if (sheet.durationSource === "default") {
      warnings.push("页面没有声明时长，也没有有限时长的动画：导出会按默认 5 秒处理。可在 <html data-duration-ms> 或 window.__ff.meta.durationMs 指定。");
    }
    return warnings;
  };
  const warnings = warningsFor(result);
  // preset 模式的分组由 previewSheet 按页面情况决定（可能降级 / 拆组），输出路径按实际分组分配
  if (presetMode) {
    outputs.length = 0;
    for (let index = 0; index < renderedGroups.length; index += 1) {
      const group = renderedGroups[index] as (typeof renderedGroups)[number];
      outputs.push(
        await reserveOutput(
          group.name,
          index,
          group.targeted,
          index === 0 ? options.output : undefined,
          renderedGroups.length,
        ),
      );
    }
  }
  if (renderedGroups.length !== outputs.length) {
    throw new CliError("预览实现返回的分组数量与请求不一致", { code: "inspect_failed" });
  }
  const groupResults: InspectGroupResult[] = [];
  for (let index = 0; index < renderedGroups.length; index += 1) {
    const group = renderedGroups[index] as (typeof renderedGroups)[number];
    const target = outputs[index] as (typeof outputs)[number];
    await mkdir(dirname(target.outputPath), { recursive: true });
    await writeFile(target.outputPath, group.image);
    groupResults.push({
      name: group.name,
      targeted: group.targeted,
      output: target.output,
      outputPath: target.outputPath,
      width: result.width,
      height: result.height,
      frames: group.frames,
      timesMs: group.timesMs,
      durationMs: result.durationMs,
      durationSource: result.durationSource,
      sampling: group.coverage.sampling,
      coverage: group.coverage,
      layoutIssues: group.layoutIssues,
      bytes: group.image.length,
      warnings: warningsFor(result),
    });
  }

  // 问题处的局部截图：写成文件，JSON 里只留路径与字节数（二进制不进 JSON）
  const detailCrops: InspectDetailCrop[] = [];
  // 文件名按原始序号走：某张写失败也不会让后面所有图的序号前移，cropIndex 才不会指错图
  const writtenCropIndexes = new Set<number>();
  if (result.detailCrops !== undefined) {
    for (let index = 0; index < result.detailCrops.length; index += 1) {
      const crop = result.detailCrops[index] as SheetDetailCrop;
      const output = `preview-crop-${index + 1}.jpg`;
      try {
        const outputPath = await resolveInside(projectDir, output);
        await writeFile(outputPath, crop.image);
        writtenCropIndexes.add(index);
        detailCrops.push({
          timeMs: crop.timeMs,
          selector: crop.selector,
          ...(crop.sceneId === undefined ? {} : { sceneId: crop.sceneId }),
          clip: crop.clip,
          cropIndex: index,
          output,
          outputPath,
          bytes: crop.image.length,
        });
      } catch {
        // 单张局部截图写失败不影响整次自检；问题清单里的 cropIndex 仍指向原始序号
      }
    }
  }
  // 上一轮自检可能留下更多局部截图（这次只出 1 张、上次出 3 张）：多出来的要清掉，免得看到过期图
  if (result.detailCrops !== undefined) {
    for (let index = result.detailCrops.length; index < SHEET_MAX_CROPS; index += 1) {
      const stale = await resolveInside(projectDir, `preview-crop-${index + 1}.jpg`).catch(() => undefined);
      if (stale === undefined || !existsSync(stale)) continue;
      await rm(stale, { force: true }).catch(() => undefined);
    }
  }
  // 没能落盘的局部截图，其 cropIndex 要撤掉，否则模型会去找一张不存在的图
  const issues = result.issues?.map((issue) => {
    if (issue.cropIndex === undefined) return issue;
    if (writtenCropIndexes.has(issue.cropIndex)) return issue;
    const { cropIndex: _dropped, ...rest } = issue;
    return rest;
  });

  // 作品封面：只对正式页面（page.html）写 cover.jpg，草稿自检不覆盖正式作品封面
  let cover: string | undefined;
  const entry = result.entry.replaceAll("\\", "/").replace(/^\.\//, "");
  if (groupResults.some((group) => !group.targeted) && entry === "page.html" && result.cover !== undefined) {
    try {
      await writeFile(await resolveInside(projectDir, COVER_FILE), result.cover);
      cover = COVER_FILE;
    } catch {
      cover = undefined;
    }
  }

  const uniqueLayoutIssues = [...new Map(
    renderedGroups.flatMap((group) => group.layoutIssues).map((issue) => [
      `${issue.timeMs}|${issue.code}|${issue.selector}|${issue.text ?? ""}`,
      issue,
    ]),
  ).values()];
  const quality = await buildQualityReport({
    projectDir,
    sheet: renderedGroups.length > 1 ? { ...result, layoutIssues: uniqueLayoutIssues } : result,
    ...(options.precomputedEngineering === undefined
      ? {}
      : { engineering: options.precomputedEngineering }),
    entry: result.entry,
  });
  const audit = summarizeQualityReport(quality);
  const first = groupResults[0] as InspectGroupResult;

  return {
    success: true,
    project: basename(projectDir),
    dir: projectDir,
    entry: result.entry,
    output: first.output,
    outputPath: first.outputPath,
    ...(cover === undefined ? {} : { cover }),
    width: result.width,
    height: result.height,
    frames: first.frames,
    timesMs: first.timesMs,
    durationMs: result.durationMs,
    durationSource: result.durationSource,
    sampling: first.sampling,
    coverage: first.coverage,
    audioTracks: result.audioTracks,
    missingAudio: result.missingAudio,
    layoutIssues: first.layoutIssues,
    blockedRequests: result.blockedRequests,
    pageErrors: result.pageErrors,
    quality,
    audit,
    bytes: first.bytes,
    warnings,
    elapsedMs: Date.now() - startedAt,
    ...(issues === undefined ? {} : { issues }),
    ...(detailCrops.length === 0 ? {} : { detailCrops }),
    ...(result.preset === undefined ? {} : { preset: result.preset }),
    ...(result.include === undefined ? {} : { include: result.include }),
    ...(result.presetNotes === undefined ? {} : { presetNotes: result.presetNotes }),
    ...(result.timings === undefined ? {} : { timings: result.timings }),
    ...(renderedGroups.length > 1 ? { groups: groupResults } : {}),
  };
};

/* ───────── render ───────── */

export interface RenderCommandOptions {
  projectDir: string;
  output?: string;
  canvas?: string;
  /** 清晰度档位：720p / 1080p / 2k / 4k；与比例一起决定导出像素尺寸 */
  resolution?: string;
  fps?: number;
  onProgress?: (progress: ExportProgress) => void;
  /** 测试注入：替换 exportVideo 实现 */
  runExport?: (options: ExportOptions) => Promise<ExportResult>;
}

export interface RenderCommandResult {
  success: true;
  project: string;
  dir: string;
  output: string;
  outputPath: string;
  /** 命中的交付规格 key（如 16x9-1080p）；非预设尺寸时省略 */
  spec?: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  totalFrames: number;
  bytes: number;
  durationSource: ExportResult["durationSource"];
  warnings: string[];
  elapsedMs: number;
  /** 分阶段耗时：打开页面 / 逐帧渲染 / 编码 / 核对 */
  timings?: ExportResult["timings"];
  /** 导出开始时捕获的完整依赖指纹 */
  fingerprint?: string;
  /** ffprobe 实测的技术检查：分辨率、帧率、时长与音轨 */
  technicalCheck: TechnicalCheck;
}

export const renderCommand = async (options: RenderCommandOptions): Promise<RenderCommandResult> => {
  const projectDir = resolve(options.projectDir);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${projectDir}`, { code: "no_project" });
  }
  if (options.canvas !== undefined && !isCanvas(options.canvas)) {
    throw new CliError(`不支持的画幅：${options.canvas}（可选 ${CANVAS_VALUES.join(" / ")}）`, {
      code: "invalid_canvas",
    });
  }
  if (options.resolution !== undefined && !isResolution(options.resolution)) {
    throw new CliError(`不支持的清晰度：${options.resolution}（可选 ${RESOLUTIONS.join(" / ")}）`, {
      code: "invalid_resolution",
    });
  }
  if (options.fps !== undefined && (!Number.isInteger(options.fps) || options.fps < 1 || options.fps > 120)) {
    throw new CliError(`fps 需为 1–120 的整数（收到 ${options.fps}）`, { code: "invalid_args" });
  }
  if (options.output !== undefined) {
    try {
      await resolveInside(projectDir, options.output);
    } catch (error) {
      throw new CliError(error instanceof Error ? error.message : String(error), {
        code: "invalid_output",
        hint: "--output 必须是项目目录内的相对路径，例如 result.mp4",
      });
    }
  }

  // 指定了画幅或清晰度就按「比例 × 分辨率」规格导出：尺寸固定为规格表里的像素尺寸，默认文件名带规格后缀，互不覆盖
  const meta = await readProjectMeta(projectDir);
  const ratio: Canvas = isCanvas(options.canvas) ? options.canvas : isCanvas(meta.canvas) ? meta.canvas : "16:9";
  const resolution: Resolution = isResolution(options.resolution) ? options.resolution : "1080p";
  const specMode = options.canvas !== undefined || options.resolution !== undefined;
  const specKey = specMode ? specKeyOf(ratio, resolution) : undefined;
  const specSize = specMode ? specSizeOf(ratio, resolution) : undefined;
  const output = options.output ?? (specKey === undefined ? undefined : await defaultSpecVideoFile(projectDir, specKey));

  const runExport = options.runExport ?? exportVideo;
  let result: ExportResult;
  try {
    result = await runExport({
      projectDir,
      ...(output === undefined ? {} : { output }),
      ...(specSize === undefined ? {} : { canvas: { width: specSize.width, height: specSize.height } }),
      ...(options.fps === undefined ? {} : { fps: options.fps }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    });
  } catch (error) {
    if (error instanceof ExportError) {
      throw new CliError(error.message, { code: error.code, ...(error.hint === undefined ? {} : { hint: error.hint }) });
    }
    throw new CliError(error instanceof Error ? error.message : String(error), { code: "render_failed" });
  }

  const matchedSpec = specKey ?? specOfSize(result.width, result.height)?.key;
  return {
    success: true,
    project: basename(projectDir),
    dir: projectDir,
    output: result.mp4,
    outputPath: resolve(projectDir, result.mp4),
    ...(matchedSpec === undefined ? {} : { spec: matchedSpec }),
    width: result.width,
    height: result.height,
    fps: result.fps,
    durationMs: result.durationMs,
    totalFrames: result.totalFrames,
    bytes: result.bytes,
    durationSource: result.durationSource,
    warnings: result.warnings,
    elapsedMs: result.elapsedMs,
    ...(result.timings === undefined ? {} : { timings: result.timings }),
    ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
    technicalCheck: result.technicalCheck,
  };
};

/* ───────── voice ───────── */

export interface VoiceCommandOptions {
  projectDir: string;
  text?: string;
  id?: string;
  segments?: readonly VoiceSegmentInput[];
  engine?: string;
  voice?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  emotion?: string;
  model?: string;
  endpoint?: string;
  outputDir?: string;
  gapMs?: number;
  force?: boolean;
  normalize?: boolean;
  fallback?: boolean;
  env?: NodeJS.ProcessEnv;
  /** 测试注入：替换实际 TTS / ffmpeg / ffprobe */
  runVoice?: typeof synthesizeVoice;
}

export interface VoiceCommandResult extends SynthesizeVoiceResult {
  audio: NarrationSegment[];
}

export const voiceCommand = async (options: VoiceCommandOptions): Promise<VoiceCommandResult> => {
  const projectDir = resolve(options.projectDir);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${projectDir}`, { code: "no_project" });
  }
  const segments = options.segments ?? (options.text === undefined ? [] : [{ ...(options.id === undefined ? {} : { id: options.id }), text: options.text }]);
  if (segments.length === 0) {
    throw new CliError("需要一段旁白文案：传 text，或传 segments 数组", { code: "invalid_args" });
  }
  if (options.segments !== undefined && options.text !== undefined) {
    throw new CliError("text 与 segments 不能同时传入", { code: "invalid_args" });
  }
  const runVoice = options.runVoice ?? synthesizeVoice;
  try {
    const result = await runVoice({
      projectDir,
      segments,
      ...(options.engine === undefined ? {} : { engine: options.engine }),
      ...(options.voice === undefined ? {} : { voice: options.voice }),
      ...(options.rate === undefined ? {} : { rate: options.rate }),
      ...(options.pitch === undefined ? {} : { pitch: options.pitch }),
      ...(options.volume === undefined ? {} : { volume: options.volume }),
      ...(options.emotion === undefined ? {} : { emotion: options.emotion }),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
      ...(options.outputDir === undefined ? {} : { outputDir: options.outputDir }),
      ...(options.gapMs === undefined ? {} : { gapMs: options.gapMs }),
      ...(options.force === undefined ? {} : { force: options.force }),
      ...(options.normalize === undefined ? {} : { normalize: options.normalize }),
      ...(options.fallback === undefined ? {} : { fallback: options.fallback }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    return { ...result, audio: result.segments };
  } catch (error) {
    if (error instanceof VoiceError) {
      throw new CliError(error.message, { code: error.code, ...(error.hint === undefined ? {} : { hint: error.hint }) });
    }
    throw error;
  }
};
