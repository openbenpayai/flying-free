/**
 * Agent 友好的 CLI 子命令实现（`npx flying-free doctor / init / templates / template / inspect / render`）。
 *
 * 设计约定：
 * - 只封装现有能力（技能加载、项目元信息、多帧截图、视频导出），不另起一套渲染引擎；
 * - 不读 ~/.flying-free 的模型设置或密钥（`studio` 除外：它只把工作目录 / 当前项目切到传入的项目）；
 * - 每个函数返回可 JSON 序列化的结果对象，打印与退出码交给 `main.ts`。
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSkills, type SkillIndex, type TemplateInfo } from "../agent/skills/index.ts";
import { resolveInside } from "../agent/tools/path-guard.ts";
import { detectDeps } from "../render/deps.ts";
import { exportVideo, ExportError, isCanvas, type Canvas, type ExportOptions, type ExportProgress, type ExportResult } from "../render/export.ts";
import { previewSheet, SHEET_DEFAULT_FRAMES, SHEET_MAX_FRAMES, type SheetOptions, type SheetResult } from "../render/sheet.ts";
import {
  ensureProject,
  isProjectId,
  readProjectMeta,
  writeProjectMeta,
  type ProjectMeta,
} from "../server/project.ts";
import { CliError } from "./errors.ts";

/** 与 bin/flying-free.mjs、package.json 的 engines 保持一致。 */
export const MIN_NODE_VERSION = "22.19.0";
export const CANVAS_VALUES: readonly Canvas[] = ["16:9", "9:16", "1:1", "4:5"];

export const packageRootOf = (): string => resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 模板目录：源码仓库里优先用 src/agent/skills（最新），npm 发布包里只有 dist/agent/skills。 */
export const skillsDirOf = (packageRoot: string): string => {
  const candidates = [join(packageRoot, "src", "agent", "skills"), join(packageRoot, "dist", "agent", "skills")];
  const found = candidates.find((dir) => existsSync(dir));
  if (!found) {
    throw new CliError("找不到随包的模板目录（src/agent/skills 或 dist/agent/skills），安装包可能不完整。", {
      code: "missing_skills",
    });
  }
  return found;
};

const loadIndex = async (packageRoot: string): Promise<{ dir: string; index: SkillIndex }> => {
  const dir = skillsDirOf(packageRoot);
  return { dir, index: await loadSkills(dir) };
};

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
  templates: { ok: boolean; count: number; dir: string | null };
  studio: { ok: boolean; webDist: boolean };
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

  let templates: DoctorReport["templates"] = { ok: false, count: 0, dir: null };
  try {
    const { dir, index } = await loadIndex(options.packageRoot);
    const count = index.templates().length;
    templates = { ok: count > 0, count, dir };
  } catch {
    // 模板目录缺失：保留 ok:false，原因写进 hints
  }

  const webDist = exists(join(options.packageRoot, "web", "dist", "index.html"));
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
  if (!templates.ok) {
    missing.push("templates");
    hints.push("随包模板目录缺失或为空：npm 包不完整，重新安装 flying-free。");
  }
  const inspectOk = deps.chrome !== undefined;
  const renderOk = deps.chrome !== undefined && deps.ffmpeg !== undefined && deps.ffprobe !== undefined;
  return {
    success: nodeOk && inspectOk && renderOk && templates.ok,
    platform: `${process.platform}-${process.arch}`,
    node: { version: nodeVersion, required: `>=${MIN_NODE_VERSION}`, ok: nodeOk },
    inspect: { ok: inspectOk, chrome: deps.chrome ?? null },
    render: { ok: renderOk, chrome: deps.chrome ?? null, ffmpeg: deps.ffmpeg ?? null, ffprobe: deps.ffprobe ?? null },
    templates,
    studio: { ok: webDist, webDist },
    missing,
    hints,
  };
};

/* ───────── templates / template ───────── */

export interface OtherSkill {
  id: string;
  description: string;
}

export interface TemplatesResult {
  success: true;
  count: number;
  templates: readonly TemplateInfo[];
  /** 非模板技能：领域规范（education / research / business）与版式参考，可用 `template <id>` 读取 */
  otherSkills: OtherSkill[];
}

export const templatesCommand = async (packageRoot: string): Promise<TemplatesResult> => {
  const { index } = await loadIndex(packageRoot);
  const templates = index.templates();
  const otherSkills: OtherSkill[] = index
    .list()
    .filter((skill) => skill.meta.template !== "true")
    .map((skill) => ({ id: skill.name, description: skill.description }));
  return { success: true, count: templates.length, templates, otherSkills };
};

export interface TemplateResult {
  success: true;
  id: string;
  description: string;
  template: boolean;
  meta: Readonly<Record<string, string>>;
  body: string;
  source: string;
}

export const templateCommand = async (packageRoot: string, id: string): Promise<TemplateResult> => {
  const { dir, index } = await loadIndex(packageRoot);
  const skill = index.get(id);
  if (!skill) {
    const available = index.list().map((item) => item.name);
    throw new CliError(`没有这个模板或技能：${id}`, {
      code: "unknown_template",
      hint: `可用：${available.join("、")}（先运行 npx -y flying-free templates 看说明）`,
    });
  }
  const source = await readFile(join(dir, id, "SKILL.md"), "utf8").catch(() => "");
  return {
    success: true,
    id: skill.name,
    description: skill.description,
    template: skill.meta.template === "true",
    meta: skill.meta,
    body: skill.body,
    source,
  };
};

/* ───────── init ───────── */

export interface InitOptions {
  cwd?: string;
  /** 目标目录（相对 cwd 或绝对路径）；目录名就是工作台里的项目 id */
  target: string;
  template?: string;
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
  template: string | null;
}

export const initCommand = async (options: InitOptions): Promise<InitResult> => {
  const cwd = options.cwd ?? process.cwd();
  const dir = resolve(cwd, options.target);
  const id = basename(dir);
  if (!isProjectId(id)) {
    throw new CliError(
      `项目目录名「${id}」不能作为飞行项目 id：需以字母或数字开头，只含字母、数字、点、下划线、连字符，最长 64 个字符。`,
      { code: "invalid_project_id", hint: "换一个 ASCII 目录名，例如 pythagorean 或 math-demo；工作台按目录名识别项目。" },
    );
  }

  const info = await stat(dir).catch(() => undefined);
  if (info && !info.isDirectory()) {
    throw new CliError(`目标不是目录：${dir}`, { code: "invalid_target" });
  }

  let templateCanvas: string | undefined;
  if (options.template !== undefined && options.template.trim() !== "") {
    const template = options.template.trim();
    const packageRoot = options.packageRoot ?? packageRootOf();
    const { index } = await loadIndex(packageRoot);
    const skill = index.get(template);
    if (!skill) {
      const available = index.templates().map((item) => item.id);
      throw new CliError(`没有这个模板：${template}`, {
        code: "unknown_template",
        hint: `可用模板：${available.join("、")}（运行 npx -y flying-free templates --json 查看说明）`,
      });
    }
    templateCanvas = skill.meta.canvas;
    options = { ...options, template };
  }

  let canvas: Canvas;
  if (options.canvas !== undefined) {
    if (!isCanvas(options.canvas)) {
      throw new CliError(`不支持的画幅：${options.canvas}（可选 ${CANVAS_VALUES.join(" / ")}）`, {
        code: "invalid_canvas",
      });
    }
    canvas = options.canvas;
  } else {
    canvas = isCanvas(templateCanvas) ? templateCanvas : "16:9";
  }

  await mkdir(dir, { recursive: true });
  const created = !existsSync(join(dir, ".project.json"));
  const before: ProjectMeta = await ensureProject(dir, id);
  const patch: Partial<ProjectMeta> = { canvas };
  const title = options.title?.trim();
  if (title) patch.title = title;
  else if (!before.title) patch.title = id;
  if (options.template !== undefined && options.template.trim() !== "") patch.template = options.template.trim();
  const meta = await writeProjectMeta(dir, patch);

  return {
    success: true,
    created,
    id,
    dir,
    title: meta.title ?? id,
    canvas: isCanvas(meta.canvas) ? meta.canvas : canvas,
    template: meta.template ?? null,
  };
};

/* ───────── inspect ───────── */

export interface InspectOptions {
  projectDir: string;
  frames?: number;
  canvas?: string;
  /** 拼图输出路径（项目内相对路径），默认 preview.jpg */
  output?: string;
  /** 测试注入：替换 previewSheet 实现 */
  runSheet?: (options: SheetOptions) => Promise<SheetResult>;
}

export interface InspectResult {
  success: true;
  project: string;
  dir: string;
  entry: string;
  output: string;
  outputPath: string;
  width: number;
  height: number;
  frames: number;
  timesMs: number[];
  durationMs: number;
  durationSource: SheetResult["durationSource"];
  blockedRequests: string[];
  pageErrors: string[];
  bytes: number;
  warnings: string[];
}

export const inspectCommand = async (options: InspectOptions): Promise<InspectResult> => {
  const projectDir = resolve(options.projectDir);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${projectDir}`, { code: "no_project" });
  }
  const frames = options.frames ?? SHEET_DEFAULT_FRAMES;
  if (!Number.isInteger(frames) || frames < 1 || frames > SHEET_MAX_FRAMES) {
    throw new CliError(`帧数要在 1–${SHEET_MAX_FRAMES} 之间（收到 ${options.frames}）`, { code: "invalid_args" });
  }
  if (options.canvas !== undefined && !isCanvas(options.canvas)) {
    throw new CliError(`不支持的画幅：${options.canvas}（可选 ${CANVAS_VALUES.join(" / ")}）`, {
      code: "invalid_canvas",
    });
  }
  const output = options.output ?? "preview.jpg";
  let outputPath: string;
  try {
    outputPath = await resolveInside(projectDir, output);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error), {
      code: "invalid_output",
      hint: "--output 必须是项目目录内的相对路径，例如 preview.jpg",
    });
  }

  const runSheet = options.runSheet ?? previewSheet;
  let result: SheetResult;
  try {
    result = await runSheet({
      projectDir,
      frames,
      ...(options.canvas === undefined ? {} : { canvas: options.canvas }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = message.includes("还没有 page.html") ? "no_page" : "inspect_failed";
    throw new CliError(message, { code });
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, result.image);

  const warnings: string[] = [];
  if (result.blockedRequests.length > 0) {
    warnings.push(
      `页面引用了 ${result.blockedRequests.length} 个外网地址，自检与导出时会被拦截：${result.blockedRequests.slice(0, 3).join("、")}`,
    );
  }
  if (result.pageErrors.length > 0) {
    warnings.push(`页面有 ${result.pageErrors.length} 条报错：${result.pageErrors.slice(0, 3).join("；")}`);
  }
  if (result.durationSource === "default") {
    warnings.push("页面没有声明时长，也没有有限时长的动画：导出会按默认 5 秒处理。可在 <html data-duration-ms> 或 window.__ff.meta.durationMs 指定。");
  }

  return {
    success: true,
    project: basename(projectDir),
    dir: projectDir,
    entry: result.entry,
    output,
    outputPath,
    width: result.width,
    height: result.height,
    frames: result.frames,
    timesMs: result.timesMs,
    durationMs: result.durationMs,
    durationSource: result.durationSource,
    blockedRequests: result.blockedRequests,
    pageErrors: result.pageErrors,
    bytes: result.image.length,
    warnings,
  };
};

/* ───────── render ───────── */

export interface RenderCommandOptions {
  projectDir: string;
  output?: string;
  canvas?: string;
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
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  totalFrames: number;
  bytes: number;
  durationSource: ExportResult["durationSource"];
  warnings: string[];
  elapsedMs: number;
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

  const runExport = options.runExport ?? exportVideo;
  let result: ExportResult;
  try {
    result = await runExport({
      projectDir,
      ...(options.output === undefined ? {} : { output: options.output }),
      ...(options.canvas === undefined ? {} : { canvas: options.canvas }),
      ...(options.fps === undefined ? {} : { fps: options.fps }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    });
  } catch (error) {
    if (error instanceof ExportError) {
      throw new CliError(error.message, { code: error.code, ...(error.hint === undefined ? {} : { hint: error.hint }) });
    }
    throw new CliError(error instanceof Error ? error.message : String(error), { code: "render_failed" });
  }

  return {
    success: true,
    project: basename(projectDir),
    dir: projectDir,
    output: result.mp4,
    outputPath: resolve(projectDir, result.mp4),
    width: result.width,
    height: result.height,
    fps: result.fps,
    durationMs: result.durationMs,
    totalFrames: result.totalFrames,
    bytes: result.bytes,
    durationSource: result.durationSource,
    warnings: result.warnings,
    elapsedMs: result.elapsedMs,
  };
};
