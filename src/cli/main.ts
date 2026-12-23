/**
 * `src/cli/index.ts` 的命令分发与输出格式化。
 *
 * `--json` 约定：stdout 只输出一份 JSON（成功或失败），便于外部 Agent 稳定解析；
 * 人类可读输出与错误提示走 stderr / 文本模式。
 */
import { resolve } from "node:path";
import { parseArgv, parsePositiveInt } from "./args.ts";
import {
  doctorCommand,
  initCommand,
  inspectCommand,
  renderCommand,
  skillCommand,
  skillsCommand,
  voiceCommand,
  packageRootOf,
  type DoctorReport,
  type InspectResult,
  type SkillsResult,
} from "../core/commands.ts";
import {
  buildCommand,
  checkCommand,
  lintCommand,
  timelineCommand,
  type BuildCommandResult,
  type CheckCommandResult,
  type CommandDetail,
  type LintResult,
  type TimelineSummary,
} from "../core/static.ts";
import { summarizeInspect } from "../core/summary.ts";
import { CliError } from "../core/errors.ts";
import { openBrowser } from "./open.ts";
import { startPreviewServer } from "./preview.ts";
import { viewerStatus, viewerStop, type ViewerStatusResult } from "../viewer/client.ts";
import type { ExportProgress } from "../render/export.ts";
import {
  isSheetPreset,
  isSheetSampling,
  SHEET_MAX_FRAMES,
  SHEET_PRESETS,
  SHEET_SAMPLINGS,
  type SheetPreset,
  type SheetSampling,
} from "../render/sheet.ts";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export const USAGE = `flying-free — 用自然语言把想法变成可交互、可导出的可视化页面

用法：
  npx -y flying-free <子命令> [参数]

子命令：
  doctor [--json]                                   检查 Node / Chrome / ffmpeg 等依赖
  skills [--json]                                   列出内置创作能力文档
  skill <id> [--json]                               输出某份能力文档的完整 Markdown
  init <目录> [--canvas 16:9] [--title <标题>] [--json]
                                                    初始化项目（写入 .project.json）
  lint [目录] [--detail summary|full] [--json]       静态工程检查（不启动 Chrome、不写工程）
  timeline [目录] [--detail summary|full] [--json]   时间轴分析（场景 / 旁白 / 音轨 / 字幕 / 冲突）
  build [目录] [--dry-run] [--detail summary|full] [--json]
                                                    多场景工程组装 page.html（--dry-run 只校验不写文件）
  check [目录] [--preset quick|standard|refine] [--detail summary|full] [--json]
                                                    一次完成静态 + 浏览器运行时综合质量检查（默认 standard）
  inspect [目录] [--detail summary|full] [--sampling uniform|scenes|transitions] [--frames 6 | --times-ms 0,4200,4400] [--canvas 16:9] [--entry page.html] [--output preview.jpg] [--json]
                                                    四层质量审计 + 多帧截图拼图（草稿自检可用 --entry drafts/A.html）
  render [目录] [--output 成片.mp4] [--canvas 16:9] [--resolution 1080p] [--fps 30] [--json]
                                                    导出 MP4
  voice [目录] --text <文案> [--id <分句id>] [--engine edge|minimax|doubao|say] [--voice <音色>] [--rate 0.95] [--json]
                                                    合成一段旁白并写入旁白清单（默认 Edge TTS）
  preview [目录] [--port 4173] [--no-open] [--json]
                                                    启动交互页面预览（本地静态服务）
  viewer status [--json]                            查看共享 Viewer 后台服务状态（PID / 端口 / 项目数 / 导出数）
  viewer stop [--json]                              停止共享 Viewer 后台服务（有导出进行中时拒绝）

通用：
  -h, --help    显示帮助
  --json        输出机器可读结果；失败时输出 { "success": false, "error": "…" } 并以非 0 退出
`;

const COMMAND_HELP: Record<string, string> = {
  doctor: `用法：npx -y flying-free doctor [--json]
检查 Node.js 版本、Chrome（自检 inspect 需要）、ffmpeg / ffprobe（导出 render 需要）、Skill 文档目录与 Viewer 前端产物。
环境全部就绪时退出码 0；缺依赖时退出码 1，但 JSON 照常输出（success: false，missing / hints 说明缺什么）。`,
  skills: `用法：npx -y flying-free skills [--json]
列出内置创作能力文档（overview = SKILL.md，其余为 references/*.md）：导演与叙事、视觉设计、动态设计、页面协议、动画技术、交互、内容准确性、质量检查等。
它们按任务需要读取，不是必须逐份套用的场景模板。`,
  skill: `用法：npx -y flying-free skill <id> [--json]
输出某份能力文档的完整 Markdown（文本模式原样输出；--json 给出 id / title / description / source）。`,
  init: `用法：npx -y flying-free init <目录> [--canvas 16:9|9:16|1:1|4:5] [--title <标题>] [--json]
初始化项目目录并写入 .project.json（项目元信息）。目录名即项目 id：需以字母数字开头，只含字母数字 . _ -。
目录已存在时只更新传入的字段，不覆盖已有页面和素材。`,
  lint: `用法：npx -y flying-free lint [目录] [--detail summary|full] [--entry page.html] [--json]
静态检查工程配置、composition / 场景源码、素材清单、音频引用与时间轴冲突；不启动 Chrome，不写入任何工程文件。
--entry 指定静态检查的入口页面（默认 page.html）；草稿检查可传 drafts/A.html。
默认返回摘要（status / 计数 / 精简 issues）；--detail full 附带完整 QualityIssue 与 timeline。存在阻塞错误时退出码 1，普通警告不阻塞。`,
  timeline: `用法：npx -y flying-free timeline [目录] [--detail summary|full] [--json]
只读分析多场景工程时间轴：各幕起止与时长、旁白 / 配乐 / 音效轨道、字幕与冲突。
默认返回摘要；--detail full 附带完整 timeline。没有 composition.json 时明确提示并以 0 退出。有冲突时退出码 1。`,
  build: `用法：npx -y flying-free build [目录] [--dry-run] [--detail summary|full] [--json]
用 composition.json + scenes/*.html + 旁白 / 配乐 / 音效 / 字幕组装 page.html，复用写入锁与版本保护；存在冲突时不覆盖现有页面。
--dry-run 只校验并返回结果，不写入任何工程数据。有冲突时退出码 1。`,
  check: `用法：npx -y flying-free check [目录] [--preset quick|standard|refine] [--detail summary|full] [--entry page.html] [--canvas 16:9] [--json]
一次完成静态与浏览器运行时综合质量检查（复用四层质量审计，默认 preset=standard），只启动一次 Chrome，不隐式重新组装页面。
默认返回状态、问题摘要、覆盖情况与截图路径；--detail full 附带完整 quality 报告与诊断字段。存在阻塞问题退出码 1，普通警告不阻塞。`,
  inspect: `用法：npx -y flying-free inspect [目录] [--detail summary|full] [--preset quick|standard|refine] [--sampling uniform|scenes|transitions] [--frames 1-24 | --times-ms 0,4200,4400] [--canvas 16:9|9:16|1:1|4:5] [--entry page.html] [--output preview.jpg] [--json]
用 headless Chrome 按成片同一条渲染路径截图并拼成一张图。
--preset 一次完成验收：quick（整体 6 帧 + 首尾）/ standard（整体 9 帧 + 首尾 + 转场）/ refine（再加问题处原分辨率局部截图）。
  预设会按页面实际情况自动降级：没有声明 window.__ff.scenes 或只有一幕时跳过转场组，转场边界过多时自动拆成多组，原因写在 presetNotes。
--frames 等间隔截 N 帧，默认写到 preview.jpg；
--sampling uniform 按等间隔；scenes 每幕取一个代表画面；transitions 取每个转场边界前后各一帧。后两种模式不能与 --frames / --times-ms 混用。
--times-ms 按指定毫秒时刻截 1–24 帧（逗号分隔，自动排序去重，与 --frames 互斥），默认写到 preview-detail.jpg。
定点检查适合复看转场等局部画面，不刷新整体自检状态，也不覆盖作品封面。
--entry 是项目内相对路径的入口页面（默认 page.html）；草稿自检可传 drafts/A.html。
自动审计分 engineering / layout / timeline / render 四层；它不能代替实际查看拼图，报告始终标记 visualReviewRequired。
--json 额外返回场景覆盖、布局问题、音频与字幕检查、结构化 issues、局部截图路径、分阶段耗时与完整 quality 报告；图片二进制不进 JSON。
--detail summary 返回精简摘要（状态、问题数量与定位、覆盖、截图路径）；--detail full 与默认完整诊断一致。`,
  render: `用法：npx -y flying-free render [目录] [--output 成片.mp4] [--canvas 16:9|9:16|1:1|4:5] [--resolution 720p|1080p|2k|4k] [--fps 30] [--json]
把 page.html 逐帧渲染并编码成 MP4（需要 Chrome + ffmpeg + ffprobe）。
--output 是项目内相对路径；缺省按 brief.json / .project.json 标题命名。
指定 --canvas / --resolution 时按「比例 × 分辨率」规格导出（尺寸如 16:9 1080P = 1920×1080、9:16 4K = 2160×3840），
默认文件名带规格后缀（如 标题-16x9-1080p.mp4），不同规格独立保存、互不覆盖。`,
  voice: `用法：npx -y flying-free voice [目录] --text <文案> [--id <分句id>] [--engine edge|minimax|doubao|say] [--voice <音色>] [--rate 0.5-2] [--pitch -12-12] [--volume 0-2] [--emotion <情绪>] [--output-dir assets] [--gap-ms 120] [--force] [--no-normalize] [--no-fallback] [--json]
默认用 Edge TTS 合成到 assets/voice-<id>.mp3，并用 ffprobe 实测时长、写入 assets/narration.json。
只改某一句时，用相同 --id 再调用一次即可单独重做；文案和参数未变时会复用已有音频。--force 强制重做。
默认依次尝试 Edge，失败时在 macOS 上回退到系统 say；--no-fallback 禁止兜底。--no-normalize 跳过单句响度处理。
MiniMax 使用 MINIMAX_API_KEY（可选 MINIMAX_GROUP_ID）；豆包使用 DOUBAO_TTS_APP_ID / DOUBAO_TTS_ACCESS_TOKEN。
也可用 FLYING_FREE_TTS_ENGINE / VOICE / RATE / PITCH / VOLUME / EMOTION 设置默认值。`,
  preview: `用法：npx -y flying-free preview [目录] [--port 4173] [--no-open] [--json]
启动只读本地静态服务预览 page.html（http://127.0.0.1:<port>/，默认自动打开浏览器），Ctrl+C 结束。`,
  viewer: `用法：npx -y flying-free viewer status [--json]
      npx -y flying-free viewer stop [--json]
查看 / 停止共享的 Viewer 后台服务（独立常驻，多个 Agent 共用同一个服务与作品库）。
status 显示运行状态、PID、端口、版本、已登记项目数量与导出任务数量，不输出访问密钥。
stop 在有 Viewer 导出进行中时拒绝停止；正常停止会释放端口、清理当前实例的锁与运行记录，保留项目注册表、历史端口和页面访问密钥；下次 open_viewer 自动重新启动。`,
};

const emitJson = (io: CliIo, value: unknown): void => {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
};

const fail = (io: CliIo, json: boolean, error: unknown): number => {
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    emitJson(io, {
      success: false,
      error: message,
      ...(error instanceof CliError && error.code !== undefined ? { code: error.code } : {}),
      ...(error instanceof CliError && error.hint !== undefined ? { hint: error.hint } : {}),
    });
  } else {
    io.stderr(`[flying-free] ${message}\n`);
    if (error instanceof CliError && error.hint !== undefined) io.stderr(`  ${error.hint}\n`);
  }
  return 1;
};

const wantsHelp = (args: ReturnType<typeof parseArgv>): boolean => args.flags.help === true;

const assertNoErrors = (args: ReturnType<typeof parseArgv>, allowedPositionals: { min: number; max: number; name?: string }): void => {
  if (args.errors.length > 0) throw new CliError(args.errors.join("；"), { code: "invalid_args" });
  const count = args.positionals.length;
  if (count < allowedPositionals.min) {
    throw new CliError(`缺少参数${allowedPositionals.name ? `：${allowedPositionals.name}` : ""}`, { code: "invalid_args" });
  }
  if (count > allowedPositionals.max) {
    throw new CliError(`多余的参数：${args.positionals.slice(allowedPositionals.max).join(" ")}`, { code: "invalid_args" });
  }
};

const parseDetailOption = (raw: string | undefined): CommandDetail | undefined => {
  if (raw === undefined) return undefined;
  if (raw === "summary" || raw === "full") return raw;
  throw new CliError(`--detail 只能是 summary / full（收到 ${raw}）`, { code: "invalid_args" });
};

const inspectScreenshots = (result: InspectResult): Array<{ name?: string; output: string; outputPath: string }> =>
  result.groups !== undefined && result.groups.length > 0
    ? result.groups.map((group) => ({
        name: group.name,
        output: group.output,
        outputPath: group.outputPath,
      }))
    : [{ output: result.output, outputPath: result.outputPath }];

const inspectSummaryPayload = (result: InspectResult): Record<string, unknown> => ({
  ...summarizeInspect(result, { reportFile: null }),
  command: "inspect",
  project: result.project,
  dir: result.dir,
  entry: result.entry,
  output: result.output,
  outputPath: result.outputPath,
  ...(result.cover === undefined ? {} : { cover: result.cover }),
  screenshots: inspectScreenshots(result),
});

const inspectSummaryText = (result: InspectResult): string => {
  const summary = summarizeInspect(result, { reportFile: null });
  const errors = Object.values(result.quality.layers).reduce((total, layer) => total + layer.errors, 0);
  const warnings = Object.values(result.quality.layers).reduce((total, layer) => total + layer.warnings, 0);
  const lines = [
    `自检摘要：${result.entry} ${QUALITY_STATUS_LABEL[result.quality.overall] ?? result.quality.overall}（${errors} 错误 / ${warnings} 警告，${summary.issueCount} 项问题）`,
    `覆盖：${summary.coverageComplete ? "完整" : "不完整"}${
      summary.coverage === undefined
        ? ""
        : `（${Object.entries(summary.coverage)
            .map(([key, value]) => `${key === "scenes" ? "场景" : "转场"} ${value}`)
            .join("，")}）`
    }；时长 ${(summary.durationMs / 1000).toFixed(1)} 秒；${summary.frames} 帧`,
    `音频：${summary.audio.tracks} 条轨道${summary.audio.missing > 0 ? `，${summary.audio.missing} 条缺失` : ""}`,
    ...(summary.issues.length === 0
      ? ["问题：无自动审计问题（仍须实际查看拼图完成视觉验收）"]
      : [
          `问题（${summary.issues.length} 处）：`,
          ...summary.issues.slice(0, 10).map((issue) => {
            const where = issue.selector === undefined ? "" : ` ${issue.selector}`;
            const time = issue.timeMs === undefined ? "" : ` t=${issue.timeMs}ms`;
            return `  [${issue.severity}] ${issue.type}${where}${time}：${issue.message}`;
          }),
          ...(summary.issues.length > 10 ? [`  ……另有 ${summary.issues.length - 10} 处，完整清单见 --detail full --json`] : []),
        ]),
    ...(result.presetNotes === undefined ? [] : result.presetNotes.map((note) => `预设降级：${note}`)),
    `截图：${inspectScreenshots(result).map((item) => item.outputPath).join("；")}`,
  ];
  return `${lines.join("\n")}\n`;
};

/* ───────── doctor ───────── */

const doctorText = (report: DoctorReport): string => {
  const mark = (ok: boolean): string => (ok ? "✓" : "✗");
  const lines = [
    "flying-free doctor",
    `  node       v${report.node.version}（要求 ${report.node.required}） ${mark(report.node.ok)}`,
    `  chrome     ${report.inspect.chrome ?? "未找到"} ${mark(report.inspect.ok)}`,
    `  ffmpeg     ${report.render.ffmpeg ?? "未找到"} ${mark(report.render.ffmpeg !== null)}`,
    `  ffprobe    ${report.render.ffprobe ?? "未找到"} ${mark(report.render.ffprobe !== null)}`,
    `  skills     ${report.skills.count} 份${report.skills.dir ? `（${report.skills.dir}）` : ""} ${mark(report.skills.ok)}`,
    `  viewer     ${report.viewer.webDist ? "前端产物存在" : "缺少 web/dist/viewer.html"} ${mark(report.viewer.ok)}`,
    `  voice      Edge（默认） ${mark(report.voice.edge)}；say ${report.voice.say ?? "不可用"} ${mark(report.voice.say !== null)}`,
    `             MiniMax ${report.voice.minimaxConfigured ? "已配置" : "未配置"}；豆包 ${report.voice.doubaoConfigured ? "已配置" : "未配置"}`,
  ];
  if (report.success) {
    lines.push("结论：自检（inspect）可用，导出（render）可用，旁白合成（voice）就绪。");
  } else {
    lines.push(`结论：缺少 ${report.missing.join("、")}。`);
    if (!report.inspect.ok) lines.push("  - 自检（inspect）暂不可用：需要 Chrome / Chromium / Edge。");
    if (!report.render.ok) lines.push("  - 导出（render）暂不可用：需要 Chrome + ffmpeg + ffprobe。");
    for (const hint of report.hints) lines.push(`  - ${hint}`);
  }
  return `${lines.join("\n")}\n`;
};

const runDoctor = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.doctor}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 0 });
    const report = await doctorCommand({ packageRoot: packageRootOf() });
    if (json) emitJson(io, report);
    else io.stdout(doctorText(report));
    return report.success ? 0 : 1;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── skills / skill ───────── */

const skillsText = (result: SkillsResult): string => {
  const lines = [
    `内置创作能力文档（${result.count} 份）— 用 npx -y flying-free skill <id> 读取；按任务需要加载，不必全部读完`,
    "",
  ];
  if (result.skills.length === 0) {
    lines.push("  （没有找到 Skill 文档）");
  } else {
    for (const skill of result.skills) {
      lines.push(`  ${skill.id.padEnd(20)}${skill.title}${skill.description ? ` — ${skill.description}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
};

const runSkills = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.skills}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 0 });
    const result = await skillsCommand(packageRootOf());
    if (json) emitJson(io, result);
    else io.stdout(skillsText(result));
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

const runSkill = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.skill}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 1, max: 1, name: "<id>" });
    const id = args.positionals[0] as string;
    const result = await skillCommand(packageRootOf(), id);
    if (json) emitJson(io, result);
    else io.stdout(result.source.endsWith("\n") ? result.source : `${result.source}\n`);
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── init ───────── */

const runInit = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["canvas", "title"],
    boolean: ["json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.init}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 1, max: 1, name: "<目录>" });
    const target = args.positionals[0] as string;
    const result = await initCommand({
      cwd: process.cwd(),
      target,
      packageRoot: packageRootOf(),
      ...(args.values.canvas === undefined ? {} : { canvas: args.values.canvas }),
      ...(args.values.title === undefined ? {} : { title: args.values.title }),
    });
    if (json) {
      emitJson(io, result);
    } else {
      const lines = [
        `${result.created ? "已初始化项目" : "已更新项目"} ${result.id}`,
        `  目录：${result.dir}`,
        `  标题：${result.title}`,
        `  画幅：${result.canvas}`,
        "下一步：",
        `  1. 按任务需要读能力文档：npx -y flying-free skills → npx -y flying-free skill <id>`,
        `  2. 编写页面文件：${resolve(result.dir, "page.html")}`,
        `  3. 截图自检：npx -y flying-free inspect ${JSON.stringify(result.dir)} --json`,
      ];
      io.stdout(`${lines.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── inspect ───────── */

const DURATION_SOURCE_LABEL: Record<string, string> = {
  ff: "window.__ff.meta",
  "data-duration": "<html data-duration-ms>",
  animations: "页面动画的最晚结束时间",
  default: "默认 5 秒",
};

const QUALITY_STATUS_LABEL: Record<string, string> = {
  pass: "通过",
  warning: "需注意",
  fail: "未通过",
};

const runInspect = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["detail", "preset", "sampling", "frames", "times-ms", "canvas", "entry", "output"],
    boolean: ["json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.inspect}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const detail = parseDetailOption(args.values.detail);
    let frames: number | undefined;
    if (args.values.frames !== undefined) {
      frames = parsePositiveInt(args.values.frames);
      if (frames === undefined || frames > SHEET_MAX_FRAMES) {
        throw new CliError(`--frames 需要 1–${SHEET_MAX_FRAMES} 的正整数（收到 ${args.values.frames}）`, {
          code: "invalid_args",
        });
      }
    }
    let preset: SheetPreset | undefined;
    if (args.values.preset !== undefined) {
      if (!isSheetPreset(args.values.preset)) {
        throw new CliError(`--preset 只能是 ${SHEET_PRESETS.join(" / ")}（收到 ${args.values.preset}）`, {
          code: "invalid_args",
        });
      }
      preset = args.values.preset;
    }
    let sampling: SheetSampling | undefined;
    if (args.values.sampling !== undefined) {
      if (!isSheetSampling(args.values.sampling)) {
        throw new CliError(`--sampling 只能是 ${SHEET_SAMPLINGS.join(" / ")}（收到 ${args.values.sampling}）`, {
          code: "invalid_args",
        });
      }
      sampling = args.values.sampling;
    }
    let timesMs: number[] | undefined;
    if (args.values["times-ms"] !== undefined) {
      const parts = args.values["times-ms"].split(",").map((part) => part.trim());
      if (parts.some((part) => !/^(0|[1-9]\d*)$/.test(part) || !Number.isSafeInteger(Number(part)))) {
        throw new CliError(`--times-ms 需要逗号分隔的非负整数毫秒（收到 ${args.values["times-ms"]}）`, {
          code: "invalid_args",
        });
      }
      timesMs = parts.map(Number);
    }
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await inspectCommand({
      projectDir,
      ...(preset === undefined ? {} : { preset }),
      ...(sampling === undefined ? {} : { sampling }),
      ...(frames === undefined ? {} : { frames }),
      ...(timesMs === undefined ? {} : { timesMs }),
      ...(args.values.canvas === undefined ? {} : { canvas: args.values.canvas }),
      ...(args.values.entry === undefined ? {} : { entry: args.values.entry }),
      ...(args.values.output === undefined ? {} : { output: args.values.output }),
    });
    if (detail === "summary") {
      if (json) emitJson(io, inspectSummaryPayload(result));
      else io.stdout(inspectSummaryText(result));
      return 0;
    }
    if (json) {
      emitJson(io, result);
    } else {
      const seconds = (result.durationMs / 1000).toFixed(1);
      const layerLine = Object.entries(result.audit.layers)
        .map(([layer, value]) => `${layer} ${QUALITY_STATUS_LABEL[value.status] ?? value.status}`)
        .join(" · ");
      const errors = Object.values(result.audit.layers).reduce((total, layer) => total + layer.errors, 0);
      const warnings = Object.values(result.audit.layers).reduce((total, layer) => total + layer.warnings, 0);
      const lines = [
        `自检完成：${result.entry} ${result.width}×${result.height}，成片时长 ${seconds} 秒，截了 ${result.frames} 帧（时刻 ${
          timesMs === undefined
            ? result.timesMs.map((time) => `${(time / 1000).toFixed(1)} 秒`).join(" / ")
            : result.timesMs.map((time) => `${time}ms`).join(" / ")
        }）`,
        `采样：${result.sampling}${result.coverage.totalScenes === 0 ? "" : `；场景覆盖 ${result.coverage.coveredScenes.length}/${result.coverage.totalScenes}${
          result.coverage.omittedScenes.length === 0 ? "" : `（未覆盖：${result.coverage.omittedScenes.join("、")}）`
        }`}`,
        `时长来源：${DURATION_SOURCE_LABEL[result.durationSource] ?? result.durationSource}`,
        `质量审计：${QUALITY_STATUS_LABEL[result.audit.overall] ?? result.audit.overall}（${errors} 错误 / ${warnings} 警告）`,
        `  分层：${layerLine}`,
        "  仍须实际查看拼图，检查构图、节奏、动效观感、声音与内容准确性。",
        `拼图：${result.outputPath}`,
        ...(result.detailCrops === undefined || result.detailCrops.length === 0
          ? []
          : [
              `问题处局部截图（${result.detailCrops.length} 张）：`,
              ...result.detailCrops.map(
                (crop) =>
                  `  ${crop.output} ${crop.clip.width}×${crop.clip.height} t=${crop.timeMs}ms ${crop.selector}`,
              ),
            ]),
        ...(result.presetNotes === undefined || result.presetNotes.length === 0
          ? []
          : result.presetNotes.map((note) => `预设降级：${note}`)),
        `耗时：${(result.elapsedMs / 1000).toFixed(1)} 秒${
          result.timings === undefined
            ? ""
            : `（打开页面 ${(result.timings.openMs / 1000).toFixed(1)}s · 审计 ${(result.timings.auditMs / 1000).toFixed(1)}s · 截帧 ${(result.timings.shotsMs / 1000).toFixed(1)}s · 局部 ${(result.timings.cropsMs / 1000).toFixed(1)}s · 拼图 ${(result.timings.sheetsMs / 1000).toFixed(1)}s）`
        }`,
        ...(result.issues === undefined || result.issues.length === 0
          ? []
          : (() => {
              // 同一处问题会在每一帧重复报（静态排版问题尤其明显），文本里按类型 + 位置折叠并标注影响帧数
              const grouped = new Map<string, { issue: (typeof result.issues)[number]; times: number[] }>();
              for (const issue of result.issues) {
                const key = `${issue.type}\u0000${issue.selector ?? ""}\u0000${issue.text ?? ""}\u0000${issue.message}`;
                const entry = grouped.get(key);
                if (entry === undefined) {
                  grouped.set(key, { issue, times: issue.timeMs === undefined ? [] : [issue.timeMs] });
                } else if (issue.timeMs !== undefined) {
                  entry.times.push(issue.timeMs);
                }
              }
              return [
                `问题清单（${result.issues.length} 项，${grouped.size} 处）：`,
                ...[...grouped.values()].slice(0, 12).map(({ issue, times }) => {
                  const where =
                    issue.selector === undefined
                      ? ""
                      : ` ${issue.selector}${times.length > 0 ? `（${times.length} 帧，首帧 t=${times[0]}ms）` : ""}`;
                  const crop = issue.cropIndex === undefined ? "" : ` → 局部图 ${issue.cropIndex + 1}`;
                  return `  [${issue.severity}] ${issue.type}${where}：${issue.message}${crop}`;
                }),
                ...(grouped.size > 12 ? [`  ……另有 ${grouped.size - 12} 处，完整清单见 --json`] : []),
              ];
            })()),
        ...result.warnings.map((warning) => `注意：${warning}`),
      ];
      io.stdout(`${lines.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── render ───────── */

const runRender = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["output", "canvas", "resolution", "fps"],
    boolean: ["json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.render}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    let fps: number | undefined;
    if (args.values.fps !== undefined) {
      fps = parsePositiveInt(args.values.fps);
      if (fps === undefined || fps > 120) throw new CliError(`--fps 需要 1–120 的整数（收到 ${args.values.fps}）`, { code: "invalid_args" });
    }
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    let lastPhase = "";
    let lastBucket = -1;
    const onProgress = json
      ? undefined
      : (progress: ExportProgress): void => {
          if (progress.phase !== lastPhase) {
            lastPhase = progress.phase;
            io.stderr(`[导出] ${progress.text}\n`);
          } else if (progress.phase === "render" && progress.total > 0) {
            const bucket = Math.floor((progress.done / progress.total) * 10);
            if (bucket !== lastBucket) {
              lastBucket = bucket;
              io.stderr(`[导出] ${Math.round((progress.done / progress.total) * 100)}% ${progress.text}\n`);
            }
          }
        };
    const result = await renderCommand({
      projectDir,
      ...(args.values.output === undefined ? {} : { output: args.values.output }),
      ...(args.values.canvas === undefined ? {} : { canvas: args.values.canvas }),
      ...(args.values.resolution === undefined ? {} : { resolution: args.values.resolution }),
      ...(fps === undefined ? {} : { fps }),
      ...(onProgress === undefined ? {} : { onProgress }),
    });
    if (json) {
      emitJson(io, result);
    } else {
      const lines = [
        `成片已导出：${result.outputPath}`,
        `  规格：${result.width}×${result.height}，${result.fps}fps，${(result.durationMs / 1000).toFixed(1)} 秒，${result.totalFrames} 帧，${result.bytes} 字节`,
        `  耗时：${(result.elapsedMs / 1000).toFixed(1)} 秒`,
        ...result.warnings.map((warning) => `注意：${warning}`),
      ];
      io.stdout(`${lines.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── voice ───────── */

const parseFiniteNumber = (name: string, raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new CliError(`--${name} 需要数字（收到 ${raw}）`, { code: "invalid_args" });
  return value;
};

const runVoice = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["text", "id", "engine", "voice", "rate", "pitch", "volume", "emotion", "model", "endpoint", "output-dir", "gap-ms"],
    boolean: ["force", "no-normalize", "no-fallback", "json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.voice}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    if (args.values.text === undefined) throw new CliError("缺少 --text <文案>", { code: "invalid_args" });
    let gapMs: number | undefined;
    if (args.values["gap-ms"] !== undefined) {
      gapMs = parseFiniteNumber("gap-ms", args.values["gap-ms"]);
      if (gapMs === undefined || !Number.isInteger(gapMs)) throw new CliError("--gap-ms 需要整数", { code: "invalid_args" });
    }
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await voiceCommand({
      projectDir,
      text: args.values.text,
      ...(args.values.id === undefined ? {} : { id: args.values.id }),
      ...(args.values.engine === undefined ? {} : { engine: args.values.engine }),
      ...(args.values.voice === undefined ? {} : { voice: args.values.voice }),
      ...(parseFiniteNumber("rate", args.values.rate) === undefined ? {} : { rate: parseFiniteNumber("rate", args.values.rate) }),
      ...(parseFiniteNumber("pitch", args.values.pitch) === undefined ? {} : { pitch: parseFiniteNumber("pitch", args.values.pitch) }),
      ...(parseFiniteNumber("volume", args.values.volume) === undefined ? {} : { volume: parseFiniteNumber("volume", args.values.volume) }),
      ...(args.values.emotion === undefined ? {} : { emotion: args.values.emotion }),
      ...(args.values.model === undefined ? {} : { model: args.values.model }),
      ...(args.values.endpoint === undefined ? {} : { endpoint: args.values.endpoint }),
      ...(args.values["output-dir"] === undefined ? {} : { outputDir: args.values["output-dir"] }),
      ...(gapMs === undefined ? {} : { gapMs }),
      ...(args.flags.force === true ? { force: true } : {}),
      ...(args.flags["no-normalize"] === true ? { normalize: false } : {}),
      ...(args.flags["no-fallback"] === true ? { fallback: false } : {}),
    });
    if (json) {
      emitJson(io, result);
    } else {
      const lines = [
        `旁白已写入：${result.manifestPath}`,
        `  本次生成：${result.generated.length} 句；复用：${result.cached.length} 句`,
        ...result.segments.map(
          (segment) =>
            `  ${segment.id.padEnd(16)} ${(segment.startMs / 1000).toFixed(2)}–${(segment.endMs / 1000).toFixed(2)} 秒  ${segment.engine}/${segment.voice}`,
        ),
        ...result.warnings.map((warning) => `注意：${warning}`),
      ];
      io.stdout(`${lines.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── preview ───────── */

const parsePort = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const port = parsePositiveInt(raw);
  if (port === undefined || port > 65535) throw new CliError(`端口无效：${raw}（应为 1–65535 的整数）`, { code: "invalid_args" });
  return port;
};

const runPreview = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { value: ["port"], boolean: ["no-open", "json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.preview}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const port = parsePort(args.values.port);
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const server = await startPreviewServer({ projectDir, ...(port === undefined ? {} : { port }) });
    if (json) {
      io.stdout(`${JSON.stringify({ success: true, project: server.project, dir: server.dir, url: server.url, port: server.port })}\n`);
    } else {
      io.stdout(`预览已启动：${server.url}（Ctrl+C 结束）\n`);
    }
    if (args.flags["no-open"] !== true) openBrowser(server.url);
    await new Promise<void>((resolveWait) => {
      const stop = (): void => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        void server.close().then(resolveWait);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

/* ───────── lint / timeline / build / check ───────── */

const lintText = (result: LintResult): string => {
  const lines = [
    `静态检查：${result.status}（${result.errorCount} 错误 / ${result.warningCount} 警告，${result.issueCount} 项）`,
    `  项目：${result.dir}（${result.mode}）`,
    ...result.issues.slice(0, 20).map((issue) => {
      const where = "path" in issue && issue.path !== undefined ? ` ${issue.path}` : "";
      return `  [${issue.severity}] ${issue.code}${where}：${issue.message}`;
    }),
    ...(result.issueCount > 20 ? [`  ……另有 ${result.issueCount - 20} 项，完整清单见 --detail full --json`] : []),
  ];
  return `${lines.join("\n")}\n`;
};

const runLint = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { value: ["detail", "entry"], boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.lint}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const detail = parseDetailOption(args.values.detail) ?? "summary";
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await lintCommand({
      projectDir,
      detail,
      ...(args.values.entry === undefined ? {} : { entry: args.values.entry }),
    });
    if (json) emitJson(io, result);
    else io.stdout(lintText(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    return fail(io, json, error);
  }
};

const timelineText = (result: TimelineSummary): string => {
  if (!result.hasComposition) {
    return `${result.message ?? "项目没有 composition.json"}\n`;
  }
  const lines = [
    `时间轴：${result.durationMs ?? 0}ms（${result.durationMode}），${result.sceneCount} 幕，${result.counts.voice} 条旁白 / ${result.counts.sounds} 条音效 / ${result.counts.captions} 条字幕`,
    ...result.scenes.map(
      (scene) =>
        `  ${scene.id.padEnd(14)} ${(scene.startMs / 1000).toFixed(2)}–${(scene.endMs / 1000).toFixed(2)}s（${scene.durationMs}ms）${scene.name}`,
    ),
    ...(result.music === undefined ? [] : [`  配乐：${result.music.path}`]),
    ...(result.conflicts.length === 0
      ? ["冲突：无"]
      : [`冲突（${result.conflicts.length}）：`, ...result.conflicts.map((conflict) => `  [${conflict.code}] ${conflict.message}`)]),
  ];
  return `${lines.join("\n")}\n`;
};

const runTimeline = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { value: ["detail"], boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.timeline}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const detail = parseDetailOption(args.values.detail) ?? "summary";
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await timelineCommand({ projectDir, detail });
    if (json) emitJson(io, result);
    else io.stdout(timelineText(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    return fail(io, json, error);
  }
};

const buildText = (result: BuildCommandResult): string => {
  const lines = [
    `组装${result.dryRun ? "校验（dry-run，未写入）" : ""}：${result.ok ? "通过" : "存在冲突"}`,
    `  项目：${result.dir}，${result.sceneCount} 幕，总时长 ${(result.durationMs / 1000).toFixed(1)} 秒`,
    ...(result.page === null ? [] : [`  页面：${result.page}`]),
    ...(result.conflicts.length === 0
      ? []
      : ["  冲突：", ...result.conflicts.map((conflict) => `    [${conflict.code}] ${conflict.message}`)]),
    ...result.warnings.map((warning) => `  注意：${warning}`),
  ];
  return `${lines.join("\n")}\n`;
};

const runBuild = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["detail"],
    boolean: ["dry-run", "json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.build}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const detail = parseDetailOption(args.values.detail) ?? "summary";
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await buildCommand({
      projectDir,
      detail,
      ...(args.flags["dry-run"] === true ? { dryRun: true } : {}),
    });
    if (json) emitJson(io, result);
    else io.stdout(buildText(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    return fail(io, json, error);
  }
};

const checkText = (result: CheckCommandResult): string => {
  const lines = [
    `综合检查：${QUALITY_STATUS_LABEL[result.status] ?? result.status}（${result.issueCount} 项问题，${result.frames} 帧）`,
    `  项目：${result.dir}（${result.entry}，preset=${result.preset ?? "standard"}，时长 ${(result.durationMs / 1000).toFixed(1)} 秒）`,
    `  覆盖：${result.coverageComplete ? "完整" : "不完整"}${
      result.coverage === undefined
        ? ""
        : `（${Object.entries(result.coverage)
            .map(([key, value]) => `${key === "scenes" ? "场景" : "转场"} ${value}`)
            .join("，")}）`
    }`,
    ...(result.issues.length === 0
      ? ["  问题：无自动审计问题（仍须实际查看拼图完成视觉验收）"]
      : [
          `  问题（${result.issues.length} 处）：`,
          ...result.issues.slice(0, 10).map((issue) => {
            const where = issue.selector === undefined ? "" : ` ${issue.selector}`;
            const time = issue.timeMs === undefined ? "" : ` t=${issue.timeMs}ms`;
            return `    [${issue.severity}] ${issue.type}${where}${time}：${issue.message}`;
          }),
          ...(result.issues.length > 10 ? [`    ……另有 ${result.issues.length - 10} 处，完整清单见 --detail full --json`] : []),
        ]),
    ...(result.presetNotes === undefined ? [] : result.presetNotes.map((note) => `  预设降级：${note}`)),
    `  截图：${result.screenshots.map((item) => item.outputPath).join("；")}`,
  ];
  return `${lines.join("\n")}\n`;
};

const runCheck = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["preset", "detail", "entry", "canvas"],
    boolean: ["json", "help"],
    aliases: { j: "json", h: "help" },
  });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.check}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 1, name: "[目录]" });
    const detail = parseDetailOption(args.values.detail) ?? "summary";
    const preset = args.values.preset ?? "standard";
    if (!isSheetPreset(preset)) {
      throw new CliError(`--preset 只能是 ${SHEET_PRESETS.join(" / ")}（收到 ${preset}）`, { code: "invalid_args" });
    }
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await checkCommand({
      projectDir,
      preset,
      detail,
      ...(args.values.entry === undefined ? {} : { entry: args.values.entry }),
      ...(args.values.canvas === undefined ? {} : { canvas: args.values.canvas }),
    });
    if (json) emitJson(io, result);
    else io.stdout(checkText(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    return fail(io, json, error);
  }
};

const viewerStatusText = (result: ViewerStatusResult): string => {
  if (!result.running) return "Viewer 后台服务：未运行\n";
  const lines = [
    "Viewer 后台服务：运行中",
    `  PID：${result.pid}`,
    `  端口：${result.port}`,
    `  版本：${result.version}（协议 ${result.protocolVersion}）`,
    `  项目：${result.projectCount ?? 0} 个已登记作品`,
    `  导出：${result.activeExports ?? 0} 个进行中`,
    ...(result.startedAt === undefined ? [] : [`  启动时间：${new Date(result.startedAt).toLocaleString()}`]),
    ...(result.warning === undefined ? [] : [`  提示：${result.warning}`]),
  ];
  return `${lines.join("\n")}\n`;
};

const runViewer = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.viewer}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 1, max: 1, name: "status|stop" });
    const action = args.positionals[0];
    if (action === "status") {
      const result = await viewerStatus();
      if (json) emitJson(io, result);
      else io.stdout(viewerStatusText(result));
      return 0;
    }
    if (action === "stop") {
      const result = await viewerStop();
      if (json) emitJson(io, { success: true, ...result });
      else io.stdout(result.stopped ? "已停止 Viewer 后台服务。\n" : "Viewer 后台服务未运行，无需停止。\n");
      return 0;
    }
    throw new CliError("viewer 只支持 status / stop", { code: "invalid_args" });
  } catch (error) {
    return fail(io, json, error);
  }
};

const RUNNERS: Record<string, (rest: readonly string[], io: CliIo) => Promise<number>> = {
  doctor: runDoctor,
  skills: runSkills,
  skill: runSkill,
  init: runInit,
  lint: runLint,
  timeline: runTimeline,
  build: runBuild,
  check: runCheck,
  inspect: runInspect,
  render: runRender,
  voice: runVoice,
  preview: runPreview,
  viewer: runViewer,
};

export const runCli = async (argv: readonly string[], io: CliIo = defaultIo): Promise<number> => {
  const [command, ...rest] = argv;
  if (command === undefined || command === "-h" || command === "--help" || command === "help") {
    io.stdout(USAGE);
    return 0;
  }
  const runner = RUNNERS[command];
  if (!runner) {
    io.stderr(`[flying-free] 不认识的子命令：${command}\n\n${USAGE}`);
    return 2;
  }
  return await runner(rest, io);
};
