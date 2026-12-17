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
  templateCommand,
  templatesCommand,
  packageRootOf,
  type DoctorReport,
  type TemplatesResult,
} from "./commands.ts";
import { CliError } from "./errors.ts";
import { openBrowser } from "./open.ts";
import { startPreviewServer } from "./preview.ts";
import type { ExportProgress } from "../render/export.ts";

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
  templates [--json]                                列出可用模板与领域规范
  template <id> [--json]                            输出模板 / 领域规范的完整创作规范
  init <目录> [--template <id>] [--canvas 16:9] [--title <标题>] [--json]
                                                    初始化项目（写入 .project.json）
  inspect [目录] [--frames 6] [--canvas 16:9] [--output preview.jpg] [--json]
                                                    多帧截图拼图 + 页面报错 / 外网请求检查
  render [目录] [--output 成片.mp4] [--canvas 16:9] [--fps 30] [--json]
                                                    导出 MP4
  preview [目录] [--port 4173] [--no-open] [--json]
                                                    启动交互页面预览（本地静态服务）
  studio <目录> [--port 30140] [--no-open] [--json]
                                                    在 flying-free 工作台打开项目

通用：
  -h, --help    显示帮助
  --json        输出机器可读结果；失败时输出 { "success": false, "error": "…" } 并以非 0 退出
`;

const COMMAND_HELP: Record<string, string> = {
  doctor: `用法：npx -y flying-free doctor [--json]
检查 Node.js 版本、Chrome（自检 inspect 需要）、ffmpeg / ffprobe（导出 render 需要）、模板目录与工作台前端产物。
环境全部就绪时退出码 0；缺依赖时退出码 1，但 JSON 照常输出（success: false，missing / hints 说明缺什么）。`,
  templates: `用法：npx -y flying-free templates [--json]
列出所有模板（id、标题、画幅、时长、场景、说明）以及可额外读取的领域规范 / 版式参考技能。`,
  template: `用法：npx -y flying-free template <id> [--json]
输出某个模板或领域规范的完整 SKILL.md（文本模式原样输出；--json 给出 meta / body / source）。`,
  init: `用法：npx -y flying-free init <目录> [--template <id>] [--canvas 16:9|9:16|1:1|4:5] [--title <标题>] [--json]
初始化项目目录并写入 .project.json（Studio 识别项目所需）。目录名即项目 id：需以字母数字开头，只含字母数字 . _ -。
目录已存在时只更新传入的字段，不覆盖已有页面和素材。`,
  inspect: `用法：npx -y flying-free inspect [目录] [--frames 1-12] [--canvas 16:9|9:16|1:1|4:5] [--output preview.jpg] [--json]
用 headless Chrome 按成片同一条渲染路径把页面等间隔截 N 帧、拼成一张图（默认写到项目内 preview.jpg）。
--json 返回画幅、帧时刻、时长来源、页面报错 pageErrors、被拦截的外网请求 blockedRequests 与 warnings。`,
  render: `用法：npx -y flying-free render [目录] [--output 成片.mp4] [--canvas 16:9|9:16|1:1|4:5] [--fps 30] [--json]
把 page.html 逐帧渲染并编码成 MP4（需要 Chrome + ffmpeg + ffprobe）。
--output 是项目内相对路径；缺省按 brief.json / .project.json 标题命名。`,
  preview: `用法：npx -y flying-free preview [目录] [--port 4173] [--no-open] [--json]
启动只读本地静态服务预览 page.html（http://127.0.0.1:<port>/，默认自动打开浏览器），Ctrl+C 结束。`,
  studio: `用法：npx -y flying-free studio <目录> [--port 30140] [--no-open] [--json]
把设置里的工作目录 / 当前项目切到这个项目，启动 flying-free 工作台并打开浏览器（Ctrl+C 结束）。`,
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

/* ───────── doctor ───────── */

const doctorText = (report: DoctorReport): string => {
  const mark = (ok: boolean): string => (ok ? "✓" : "✗");
  const lines = [
    "flying-free doctor",
    `  node       v${report.node.version}（要求 ${report.node.required}） ${mark(report.node.ok)}`,
    `  chrome     ${report.inspect.chrome ?? "未找到"} ${mark(report.inspect.ok)}`,
    `  ffmpeg     ${report.render.ffmpeg ?? "未找到"} ${mark(report.render.ffmpeg !== null)}`,
    `  ffprobe    ${report.render.ffprobe ?? "未找到"} ${mark(report.render.ffprobe !== null)}`,
    `  templates  ${report.templates.count} 个${report.templates.dir ? `（${report.templates.dir}）` : ""} ${mark(report.templates.ok)}`,
    `  studio     ${report.studio.webDist ? "前端产物存在" : "缺少 web/dist"} ${mark(report.studio.ok)}`,
  ];
  if (report.success) {
    lines.push("结论：自检（inspect）可用，导出（render）可用。");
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

/* ───────── templates / template ───────── */

const templatesText = (result: TemplatesResult): string => {
  const lines = [
    `可用模板（${result.count} 个）— 用 npx -y flying-free template <id> 读取完整创作规范`,
    "",
  ];
  if (result.templates.length === 0) {
    lines.push("  （没有模板）");
  } else {
    for (const template of result.templates) {
      const seconds = template.durationMs === undefined ? "-" : `${Math.round(template.durationMs / 1000)}s`;
      lines.push(
        `  ${template.id.padEnd(24)}${template.canvas.padEnd(6)}${seconds.padEnd(5)}${template.category.padEnd(4)} ${template.title} — ${template.summary}`,
      );
    }
  }
  if (result.otherSkills.length > 0) {
    lines.push("", "其他技能（领域规范 / 版式参考，也可用 template <id> 读取）：");
    for (const skill of result.otherSkills) lines.push(`  ${skill.id.padEnd(24)}${skill.description}`);
  }
  return `${lines.join("\n")}\n`;
};

const runTemplates = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.templates}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 0, max: 0 });
    const result = await templatesCommand(packageRootOf());
    if (json) emitJson(io, result);
    else io.stdout(templatesText(result));
    return 0;
  } catch (error) {
    return fail(io, json, error);
  }
};

const runTemplate = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { boolean: ["json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.template}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 1, max: 1, name: "<id>" });
    const id = args.positionals[0] as string;
    const result = await templateCommand(packageRootOf(), id);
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
    value: ["template", "canvas", "title"],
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
      ...(args.values.template === undefined ? {} : { template: args.values.template }),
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
        `  模板：${result.template ?? "（未指定，按通用页面规范）"}`,
        "下一步：",
        `  1. 读取模板规范：npx -y flying-free template ${result.template ?? "<模板 id>"}`,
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

const runInspect = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, {
    value: ["frames", "canvas", "output"],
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
    let frames: number | undefined;
    if (args.values.frames !== undefined) {
      frames = parsePositiveInt(args.values.frames);
      if (frames === undefined) throw new CliError(`--frames 需要 1–12 的正整数（收到 ${args.values.frames}）`, { code: "invalid_args" });
    }
    const projectDir = resolve(process.cwd(), args.positionals[0] ?? ".");
    const result = await inspectCommand({
      projectDir,
      ...(frames === undefined ? {} : { frames }),
      ...(args.values.canvas === undefined ? {} : { canvas: args.values.canvas }),
      ...(args.values.output === undefined ? {} : { output: args.values.output }),
    });
    if (json) {
      emitJson(io, result);
    } else {
      const seconds = (result.durationMs / 1000).toFixed(1);
      const lines = [
        `自检完成：${result.entry} ${result.width}×${result.height}，按成片时长 ${seconds} 秒截了 ${result.frames} 帧（时刻 ${result.timesMs
          .map((time) => (time / 1000).toFixed(1))
          .join(" / ")} 秒）`,
        `时长来源：${DURATION_SOURCE_LABEL[result.durationSource] ?? result.durationSource}`,
        `拼图：${result.outputPath}`,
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
    value: ["output", "canvas", "fps"],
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

/* ───────── studio ───────── */

const runStudio = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const args = parseArgv(rest, { value: ["port"], boolean: ["no-open", "json", "help"], aliases: { j: "json", h: "help" } });
  const json = args.flags.json === true;
  try {
    if (wantsHelp(args)) {
      io.stdout(`${COMMAND_HELP.studio}\n`);
      return 0;
    }
    assertNoErrors(args, { min: 1, max: 1, name: "<目录>" });
    const port = parsePort(args.values.port);
    // 延迟加载：studio 会连带引入设置 / 内核模块，read-only 子命令不必为此买单
    const { prepareStudioTarget, startStudioServer } = await import("./studio.ts");
    const target = await prepareStudioTarget({ projectDir: resolve(process.cwd(), args.positionals[0] as string) });
    let ready = false;
    const code = await startStudioServer({
      target,
      packageRoot: packageRootOf(),
      ...(port === undefined ? {} : { port }),
      ...(args.flags["no-open"] === true ? { noOpen: true } : {}),
      quiet: json,
      onReady: (info) => {
        ready = true;
        if (json) {
          io.stdout(`${JSON.stringify({ success: true, project: target.id, dir: target.dir, url: info.url, port: info.port })}\n`);
        } else {
          io.stdout(`已在工作台打开项目 ${target.id}：${info.url}\n`);
        }
      },
    });
    if (code !== 0 && !ready && json) {
      emitJson(io, { success: false, error: `工作台服务启动失败（退出码 ${code}）`, code: "studio_failed" });
    }
    return code;
  } catch (error) {
    return fail(io, json, error);
  }
};

const RUNNERS: Record<string, (rest: readonly string[], io: CliIo) => Promise<number>> = {
  doctor: runDoctor,
  templates: runTemplates,
  template: runTemplate,
  init: runInit,
  inspect: runInspect,
  render: runRender,
  preview: runPreview,
  studio: runStudio,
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
