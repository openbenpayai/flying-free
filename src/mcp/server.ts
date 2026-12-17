/**
 * flying-free MCP Server（stdio，JSON-RPC 2.0）。
 *
 * 定位：原子工具型 MCP——只暴露 flying-free 的模板规范、项目脚手架、截图自检和视频导出，
 * 创作推理交给宿主模型（Claude / Codex / Cursor 等），不需要给 flying-free 配模型或密钥。
 *
 * 能力：
 * - Tools：与内置 Agent 工具同名（read_skill / preview_sheet / render_video），外加
 *   list_templates / check_environment / create_project / read_page / write_page / edit_page；
 * - Resources：`flying-free://skills/<id>` 与 `flying-free://guides/<name>`，直接读仓库里的 Markdown；
 * - Prompts：教学动画、产品发布片等预设创作提示词。
 *
 * 只实现 MCP 的基础协议面（initialize / tools / resources / prompts / ping），不引第三方 SDK。
 * stdout 只允许 JSON-RPC 消息；日志与调试信息一律写 stderr。
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInside } from "../agent/tools/path-guard.ts";
import { loadSkills, type SkillIndex } from "../agent/skills/index.ts";
import {
  doctorCommand,
  initCommand,
  inspectCommand,
  renderCommand,
  skillsDirOf,
  templateCommand,
  templatesCommand,
  type DoctorReport,
  type TemplateResult,
  type TemplatesResult,
} from "../cli/commands.ts";
import { CliError } from "../cli/errors.ts";
import { PROMPTS, promptListResult } from "./prompts.ts";

/* ───────── JSON-RPC / MCP 类型 ───────── */

export type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ResourceDefinition {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

interface Guide {
  name: string;
  title: string;
  description: string;
  source: string;
}

/** 可注入的命令实现（测试替换截图 / 导出，不起 Chrome / ffmpeg）。 */
export interface McpCommands {
  doctor: typeof doctorCommand;
  templates: typeof templatesCommand;
  template: typeof templateCommand;
  init: typeof initCommand;
  inspect: typeof inspectCommand;
  render: typeof renderCommand;
}

export interface McpServerOptions {
  /** 包根目录（读模板 / 指南 / package.json）；默认按本文件位置推断 */
  packageRoot?: string;
  /** 项目相对路径的基准目录；默认 process.cwd() */
  cwd?: string;
  /** 服务端主动发送消息（进度通知）。stdio 入口把它接到 stdout。 */
  notify?: (message: JsonRpcNotification | JsonRpcResponse) => void;
  commands?: Partial<McpCommands>;
  /** 协议版本偏好（测试 / 兼容用）；默认最新支持版本 */
  protocolVersion?: string;
}

export interface McpServer {
  /** 处理一条已经 JSON.parse 过的 JSON-RPC 消息；通知返回 null，请求返回响应。 */
  handleMessage(message: unknown): Promise<JsonRpcResponse | unknown[] | null>;
  /** 处理一行文本（stdio 帧），返回要写回的 JSON 行（通知 / 空行返回 null）。 */
  handleLine(line: string): Promise<string | null>;
}

/* ───────── 常量 ───────── */

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const SERVER_NAME = "flying-free";

const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const readServerVersion = (packageRoot: string): string => {
  try {
    const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
};

export const SERVER_INSTRUCTIONS = `flying-free 把一句话需求变成可交互的 HTML 页面（page.html），需要时导出 MP4。你（宿主模型）负责理解需求、设计内容与编写页面；flying-free 负责模板规范、项目脚手架、多帧截图自检和视频导出，不需要给 flying-free 配置模型或密钥。

推荐流程：
1. check_environment 确认 inspect（截图自检）与 render（导出 MP4）是否可用；
2. list_templates / read_skill 读取最接近的模板与领域规范（education / research / business 等）；
3. create_project 建项目（ASCII 目录名），write_page / edit_page / read_page 读写 page.html；
4. preview_sheet 截图自检：它会直接返回拼图图片，必须看图并修正，直到 pageErrors / blockedRequests 为空；
5. 用户明确要成片时 render_video，按返回的实测规格（宽高、fps、时长、字节数）汇报。

Resources 提供了同一份创作规范：flying-free://skills/<id> 与 flying-free://guides/<name>（overview、creation、templates、html-protocol、animation、quality-check）；read_skill 也能读取同样内容。`;

/* ───────── 输入校验辅助 ───────── */

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const invalidArgs = (message: string): CliError => new CliError(message, { code: "invalid_args" });

const requireString = (args: Record<string, unknown>, key: string): string => {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidArgs(`参数 ${key} 需要是非空字符串`);
  }
  return value;
};

const optionalString = (args: Record<string, unknown>, key: string): string | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidArgs(`参数 ${key} 需要是字符串`);
  return value;
};

const optionalPositiveInt = (args: Record<string, unknown>, key: string): number | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw invalidArgs(`参数 ${key} 需要是正整数`);
  }
  return value;
};

const optionalBoolean = (args: Record<string, unknown>, key: string): boolean | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalidArgs(`参数 ${key} 需要是布尔值`);
  return value;
};

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const errorText = (error: unknown): string => {
  if (error instanceof CliError) {
    const lines = [`错误：${error.message}`];
    if (error.code !== undefined) lines.push(`code：${error.code}`);
    if (error.hint !== undefined) lines.push(`提示：${error.hint}`);
    return lines.join("\n");
  }
  return `错误：${error instanceof Error ? error.message : String(error)}`;
};

/* ───────── 指南（skills/flying-free/references/*.md） ───────── */

const externalSkillDirOf = (packageRoot: string): string | undefined => {
  const candidates = [join(packageRoot, "skills", "flying-free"), join(packageRoot, "dist", "skills", "flying-free")];
  return candidates.find((dir) => existsSync(dir));
};

const summarizeMarkdown = (source: string): { title: string; description: string } => {
  const lines = source.split(/\r?\n/);
  let title = "";
  let description = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (title === "" && trimmed.startsWith("# ")) {
      title = trimmed.slice(2).trim();
      continue;
    }
    if (title !== "" && trimmed !== "" && !trimmed.startsWith("#") && !trimmed.startsWith("---")) {
      description = trimmed.length > 140 ? `${trimmed.slice(0, 137)}…` : trimmed;
      break;
    }
  }
  return { title: title || "Flying Free", description };
};

/** 读取对外 Skill 的指南文档。overview = SKILL.md，其余 = references/<name>.md；每次读盘，不加缓存。 */
export const loadGuides = async (packageRoot: string): Promise<Guide[]> => {
  const base = externalSkillDirOf(packageRoot);
  if (!base) return [];
  const guides: Guide[] = [];
  const add = async (name: string, file: string): Promise<void> => {
    const source = await readFile(file, "utf8").catch(() => undefined);
    if (source === undefined) return;
    const { title, description } = summarizeMarkdown(source);
    guides.push({ name, title, description, source });
  };
  await add("overview", join(base, "SKILL.md"));
  const referencesDir = join(base, "references");
  const entries = await readdir(referencesDir, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) await add(file.slice(0, -".md".length), join(referencesDir, file));
  return guides;
};

/* ───────── 项目文件辅助 ───────── */

const STATE_FILE_MESSAGE = "不能通过 MCP 修改 .project.json 或 .ff/ 下的状态文件";

const assertPagePath = (relativePath: string): void => {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalized === ".project.json" || normalized.startsWith(".ff/") || normalized === ".ff") {
    throw new CliError(STATE_FILE_MESSAGE, { code: "invalid_path", hint: "写入 page.html 或 assets/ 下的文件。" });
  }
};

const resolveProjectDir = async (cwd: string, project: string): Promise<string> => {
  const dir = resolve(cwd, project);
  const info = await stat(dir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${dir}`, {
      code: "no_project",
      hint: "先调用 create_project 建项目，或检查 project 路径（相对服务启动目录）。",
    });
  }
  return dir;
};

const projectFile = async (projectDir: string, relativePath: string): Promise<string> => {
  assertPagePath(relativePath);
  try {
    return await resolveInside(projectDir, relativePath);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error), {
      code: "invalid_path",
      hint: "path 必须是项目目录内的相对路径，例如 page.html 或 assets/diagram.svg",
    });
  }
};

/* ───────── 工具 schema ───────── */

const PROJECT_PROP = { type: "string", description: "项目目录（相对服务启动目录）或绝对路径；由 create_project 创建" } as const;

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "list_templates",
    description:
      "列出可用模板（id、标题、场景、画幅、建议时长、场景说明）、领域规范（education / research / business 等）以及创作指南（overview / creation / templates / html-protocol / animation / quality-check）。选模板前先调用它。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "check_environment",
    description: "检查本机依赖：Node、Chrome（截图自检 inspect 需要）、ffmpeg / ffprobe（导出 MP4 需要）、模板目录与工作台前端。返回 inspect.ok / render.ok 与缺失项提示。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_skill",
    description:
      "读取创作规范正文：内置模板（如 math-dynamic-demo、explainer-video）、领域规范（education / research / business）或创作指南（overview / creation / templates / html-protocol / animation / quality-check）。返回完整 Markdown。",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "模板 / 领域规范 / 指南的 id，见 list_templates" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "create_project",
    description:
      "初始化或更新 flying-free 项目（写入 .project.json，不覆盖已有页面）。目录名即项目 id：以字母或数字开头，只含字母数字 . _ -。已有项目可重复调用，只更新传入的字段。",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "项目目录（相对服务启动目录或绝对路径），目录名即项目 id，例如 pythagorean" },
        template: { type: "string", description: "模板 id（见 list_templates）；省略则不绑定模板" },
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画幅；省略用模板默认画幅，否则 16:9" },
        title: { type: "string", description: "项目标题" },
      },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "read_page",
    description: "读取项目里的页面或素材文件（默认 page.html）。修改已有页面前先读它，确保 edit_page 的 old_text 是当前原文。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        path: { type: "string", description: "项目内相对路径，默认 page.html" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "write_page",
    description:
      "整页写入项目内的页面文件（默认 page.html，UTF-8）。页面必须是单文件自包含的 HTML/CSS/JS，不引外网资源；写完后用 preview_sheet 自检。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        content: { type: "string", description: "完整的页面内容（HTML 源码）" },
        path: { type: "string", description: "项目内相对路径，默认 page.html" },
      },
      required: ["project", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_page",
    description:
      "按精确文本替换修改项目内的页面文件（默认 page.html）：只改受影响的片段，不整页重写。old_text 必须在文件中恰好出现一次（或用 replace_all）；没有匹配会报错并提示先读取页面。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        old_text: { type: "string", description: "要被替换的原文片段（需与文件内容完全一致）" },
        new_text: { type: "string", description: "替换后的新文本；传空串表示删除该片段" },
        replace_all: { type: "boolean", description: "true 时替换所有匹配；默认 false 且要求唯一匹配" },
        path: { type: "string", description: "项目内相对路径，默认 page.html" },
      },
      required: ["project", "old_text", "new_text"],
      additionalProperties: false,
    },
  },
  {
    name: "preview_sheet",
    description:
      "多帧截图自检：用与导出相同的 headless Chrome 渲染路径，按成片时长等间隔截 1–12 帧并拼成一张图，直接在本结果里返回拼图图片，同时把拼图写到项目内（默认 preview.jpg）。返回画幅、时长、帧时刻、pageErrors、blockedRequests、warnings；必须实际查看返回的图片再判断是否通过。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        frames: { type: "integer", minimum: 1, maximum: 12, description: "截几帧（默认 6；长视频 30–90 秒建议 9–12）" },
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画幅；省略按页面声明的来" },
        output: { type: "string", description: "拼图输出路径（项目内相对路径），默认 preview.jpg" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "render_video",
    description:
      "把项目的 page.html 逐帧渲染并编码成 MP4（需要 Chrome + ffmpeg + ffprobe，耗时几十秒到几分钟）。只在用户明确要求成片时调用；调用前先通过 preview_sheet。返回实测宽高、fps、时长、帧数、字节数与成片路径。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        output: { type: "string", description: "成片输出路径（项目内相对路径），默认按项目标题命名" },
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画幅；省略按页面 / 项目声明" },
        fps: { type: "integer", minimum: 1, maximum: 120, description: "帧率，默认 30" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
];

/* ───────── 服务端实现 ───────── */

const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_INTERNAL_ERROR = -32603;
const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const RPC_RESOURCE_NOT_FOUND = -32002;

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

const errorResponse = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

export const createMcpServer = (options: McpServerOptions = {}): McpServer => {
  const packageRoot = options.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const cwd = options.cwd ?? process.cwd();
  const serverVersion = readServerVersion(packageRoot);
  const commands: McpCommands = {
    doctor: options.commands?.doctor ?? doctorCommand,
    templates: options.commands?.templates ?? templatesCommand,
    template: options.commands?.template ?? templateCommand,
    init: options.commands?.init ?? initCommand,
    inspect: options.commands?.inspect ?? inspectCommand,
    render: options.commands?.render ?? renderCommand,
  };

  const loadedSkills = async (): Promise<{ dir: string; index: SkillIndex } | undefined> => {
    try {
      const dir = skillsDirOf(packageRoot);
      return { dir, index: await loadSkills(dir) };
    } catch {
      return undefined;
    }
  };

  const sendProgress = (
    progressToken: unknown,
    progress: number,
    total: number | undefined,
    message: string,
  ): void => {
    if (progressToken === undefined || progressToken === null || options.notify === undefined) return;
    options.notify({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: {
        progressToken,
        progress,
        ...(total === undefined ? {} : { total }),
        message,
      },
    });
  };

  const toolError = (error: unknown): ToolResult => ({ content: [{ type: "text", text: errorText(error) }], isError: true });

  const runTool = async (name: string, args: Record<string, unknown>, progressToken: unknown): Promise<ToolResult> => {
    switch (name) {
      case "list_templates": {
        const result: TemplatesResult = await commands.templates(packageRoot);
        const guides = await loadGuides(packageRoot);
        const payload = {
          ...result,
          guides: guides.map((guide) => ({ id: guide.name, title: guide.title, description: guide.description })),
        };
        return { content: [{ type: "text", text: jsonText(payload) }] };
      }

      case "check_environment": {
        const report: DoctorReport = await commands.doctor({ packageRoot });
        return { content: [{ type: "text", text: jsonText(report) }] };
      }

      case "read_skill": {
        const skillName = requireString(args, "name").trim();
        // 1) 内置模板 / 领域规范
        try {
          const detail: TemplateResult = await commands.template(packageRoot, skillName);
          return { content: [{ type: "text", text: detail.source }] };
        } catch (error) {
          if (!(error instanceof CliError) || error.code !== "unknown_template") throw error;
        }
        // 2) 对外 Skill 指南（references/*.md 与 SKILL.md）
        const guide = (await loadGuides(packageRoot)).find((item) => item.name === skillName);
        if (guide) return { content: [{ type: "text", text: guide.source }] };
        const skills = await loadedSkills();
        const availableSkills = skills?.index.list().map((item) => item.name) ?? [];
        const availableGuides = (await loadGuides(packageRoot)).map((item) => item.name);
        throw new CliError(`没有这个模板、领域规范或指南：${skillName}`, {
          code: "unknown_template",
          hint: `可用模板 / 技能：${availableSkills.join("、")}；可用指南：${availableGuides.join("、")}（先调用 list_templates 看说明）`,
        });
      }

      case "create_project": {
        const target = requireString(args, "dir");
        const template = optionalString(args, "template");
        const canvas = optionalString(args, "canvas");
        const title = optionalString(args, "title");
        const result = await commands.init({
          cwd,
          target,
          packageRoot,
          ...(template === undefined ? {} : { template }),
          ...(canvas === undefined ? {} : { canvas }),
          ...(title === undefined ? {} : { title }),
        });
        return { content: [{ type: "text", text: jsonText(result) }] };
      }

      case "read_page": {
        const project = requireString(args, "project");
        const relativePath = optionalString(args, "path") ?? "page.html";
        const projectDir = await resolveProjectDir(cwd, project);
        const target = await projectFile(projectDir, relativePath);
        let content: string;
        try {
          content = await readFile(target, "utf8");
        } catch {
          throw new CliError(`文件不存在：${relativePath}`, {
            code: "no_page",
            hint: "先调用 write_page 写 page.html，或检查 path。",
          });
        }
        return { content: [{ type: "text", text: content }] };
      }

      case "write_page": {
        const project = requireString(args, "project");
        const content = args.content;
        if (typeof content !== "string") throw invalidArgs("参数 content 需要是字符串（完整页面源码）");
        const relativePath = optionalString(args, "path") ?? "page.html";
        const projectDir = await resolveProjectDir(cwd, project);
        const target = await projectFile(projectDir, relativePath);
        const existed = existsSync(target);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
        const bytes = Buffer.byteLength(content, "utf8");
        const lines = content === "" ? 0 : content.split(/\r?\n/).length;
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                project: basename(projectDir),
                file: relativePath,
                path: target,
                bytes,
                lines,
                created: !existed,
              }),
            },
          ],
        };
      }

      case "edit_page": {
        const project = requireString(args, "project");
        const oldText = args.old_text;
        const newText = args.new_text;
        if (typeof oldText !== "string" || oldText === "") throw invalidArgs("参数 old_text 需要是非空字符串");
        if (typeof newText !== "string") throw invalidArgs("参数 new_text 需要是字符串（可为空串表示删除）");
        if (oldText === newText) throw invalidArgs("old_text 与 new_text 相同，没有可修改的内容");
        const replaceAll = optionalBoolean(args, "replace_all") ?? false;
        const relativePath = optionalString(args, "path") ?? "page.html";
        const projectDir = await resolveProjectDir(cwd, project);
        const target = await projectFile(projectDir, relativePath);
        let current: string;
        try {
          current = await readFile(target, "utf8");
        } catch {
          throw new CliError(`文件不存在：${relativePath}`, {
            code: "no_page",
            hint: "先调用 write_page 写 page.html，或检查 path。",
          });
        }
        const occurrences = current.split(oldText).length - 1;
        if (occurrences === 0) {
          throw new CliError(`在 ${relativePath} 里没有找到 old_text 片段`, {
            code: "not_found",
            hint: "先调用 read_page 读取当前页面，把 old_text 改成文件里的原文（含空白与缩进）。",
          });
        }
        if (occurrences > 1 && !replaceAll) {
          throw new CliError(`old_text 在 ${relativePath} 里出现了 ${occurrences} 次，无法确定改哪一处`, {
            code: "ambiguous_edit",
            hint: "给 old_text 加上更多上下文使其唯一，或设置 replace_all: true 替换全部。",
          });
        }
        const updated = replaceAll
          ? current.split(oldText).join(newText)
          : current.replace(oldText, () => newText);
        await writeFile(target, updated, "utf8");
        const replacements = replaceAll ? occurrences : 1;
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                project: basename(projectDir),
                file: relativePath,
                path: target,
                replacements,
                bytes: Buffer.byteLength(updated, "utf8"),
              }),
            },
          ],
        };
      }

      case "preview_sheet": {
        const project = requireString(args, "project");
        const frames = optionalPositiveInt(args, "frames");
        const canvas = optionalString(args, "canvas");
        const output = optionalString(args, "output");
        const projectDir = await resolveProjectDir(cwd, project);
        sendProgress(progressToken, 0, undefined, "正在截图自检…");
        const result = await commands.inspect({
          projectDir,
          ...(frames === undefined ? {} : { frames }),
          ...(canvas === undefined ? {} : { canvas }),
          ...(output === undefined ? {} : { output }),
        });
        const image = await readFile(result.outputPath);
        return {
          content: [
            {
              type: "text",
              text: `${jsonText({
                ...result,
                image: { mimeType: "image/jpeg", bytes: image.length },
              })}\n拼图图片在本结果的 image 内容里；请直接查看图片，按指南 quality-check 逐项检查后再决定是否交付。`,
            },
            { type: "image", data: image.toString("base64"), mimeType: "image/jpeg" },
          ],
        };
      }

      case "render_video": {
        const project = requireString(args, "project");
        const output = optionalString(args, "output");
        const canvas = optionalString(args, "canvas");
        const fps = optionalPositiveInt(args, "fps");
        const projectDir = await resolveProjectDir(cwd, project);
        let lastPhase = "";
        let lastBucket = -1;
        const onProgress = (progress: {
          phase: string;
          done: number;
          total: number;
          text: string;
        }): void => {
          if (progress.phase !== lastPhase) {
            lastPhase = progress.phase;
            lastBucket = -1;
            sendProgress(progressToken, progress.done, progress.total > 0 ? progress.total : undefined, progress.text);
            return;
          }
          if (progress.total <= 0) return;
          const bucket = Math.floor((progress.done / progress.total) * 10);
          if (bucket === lastBucket) return;
          lastBucket = bucket;
          sendProgress(progressToken, progress.done, progress.total, progress.text);
        };
        const result = await commands.render({
          projectDir,
          ...(output === undefined ? {} : { output }),
          ...(canvas === undefined ? {} : { canvas }),
          ...(fps === undefined ? {} : { fps }),
          onProgress,
        });
        return { content: [{ type: "text", text: jsonText(result) }] };
      }

      default:
        throw new RpcError(RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
    }
  };

  const listResources = async (): Promise<ResourceDefinition[]> => {
    const resources: ResourceDefinition[] = [];
    const skills = await loadedSkills();
    if (skills) {
      for (const skill of skills.index.list()) {
        resources.push({
          uri: `flying-free://skills/${skill.name}`,
          name: skill.name,
          title: skill.meta.title ?? skill.name,
          description: skill.description,
          mimeType: "text/markdown",
        });
      }
    }
    for (const guide of await loadGuides(packageRoot)) {
      resources.push({
        uri: `flying-free://guides/${guide.name}`,
        name: guide.name,
        title: guide.title,
        description: guide.description,
        mimeType: "text/markdown",
      });
    }
    return resources;
  };

  const readResource = async (uri: string): Promise<{ contents: { uri: string; mimeType: string; text: string }[] }> => {
    const skillsPrefix = "flying-free://skills/";
    const guidesPrefix = "flying-free://guides/";
    if (uri.startsWith(skillsPrefix)) {
      const name = decodeURIComponent(uri.slice(skillsPrefix.length));
      const skills = await loadedSkills();
      const skill = skills?.index.get(name);
      if (!skills || !skill) throw new RpcError(RPC_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
      const text = await readFile(join(skills.dir, name, "SKILL.md"), "utf8");
      return { contents: [{ uri, mimeType: "text/markdown", text }] };
    }
    if (uri.startsWith(guidesPrefix)) {
      const name = decodeURIComponent(uri.slice(guidesPrefix.length));
      const guide = (await loadGuides(packageRoot)).find((item) => item.name === name);
      if (!guide) throw new RpcError(RPC_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
      return { contents: [{ uri, mimeType: "text/markdown", text: guide.source }] };
    }
    throw new RpcError(RPC_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
  };

  const handleRequest = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
        const protocolVersion =
          options.protocolVersion ??
          (requested !== undefined && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
            ? requested
            : LATEST_PROTOCOL_VERSION);
        return {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
            logging: {},
          },
          serverInfo: { name: SERVER_NAME, version: serverVersion },
          instructions: SERVER_INSTRUCTIONS,
        };
      }

      case "ping":
        return {};

      case "logging/setLevel":
        return {};

      case "tools/list":
        return { tools: TOOLS };

      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string" || name === "") throw new RpcError(RPC_INVALID_PARAMS, "tools/call 需要 name");
        if (!TOOLS.some((tool) => tool.name === name)) throw new RpcError(RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
        const args = asObject(params.arguments);
        const meta = asObject(params._meta);
        try {
          return await runTool(name, args, meta.progressToken);
        } catch (error) {
          if (error instanceof RpcError) throw error;
          return toolError(error);
        }
      }

      case "resources/list":
        return { resources: await listResources() };

      case "resources/templates/list":
        return { resourceTemplates: [] };

      case "resources/read": {
        const uri = params.uri;
        if (typeof uri !== "string" || uri === "") throw new RpcError(RPC_INVALID_PARAMS, "resources/read 需要 uri");
        return await readResource(uri);
      }

      case "prompts/list":
        return promptListResult();

      case "prompts/get": {
        const name = params.name;
        if (typeof name !== "string" || name === "") throw new RpcError(RPC_INVALID_PARAMS, "prompts/get 需要 name");
        const prompt = PROMPTS.find((item) => item.name === name);
        if (!prompt) throw new RpcError(RPC_INVALID_PARAMS, `Unknown prompt: ${name}`);
        const rawArgs = asObject(params.arguments);
        const args: Record<string, string> = {};
        for (const arg of prompt.arguments) {
          const value = rawArgs[arg.name];
          if (typeof value === "string" && value.trim() !== "") args[arg.name] = value;
          else if (arg.required === true) {
            throw new RpcError(RPC_INVALID_PARAMS, `prompts/get 缺少必填参数：${arg.name}`);
          }
        }
        return {
          description: prompt.description,
          messages: [{ role: "user", content: { type: "text", text: prompt.render(args) } }],
        };
      }

      default:
        throw new RpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  };

  const handleObject = async (message: unknown): Promise<JsonRpcResponse | null> => {
    const record = asObject(message);
    if (typeof record.method !== "string") {
      // 客户端发来的响应或无效消息：不回应
      return null;
    }
    const method = record.method;
    const hasId = record.id !== undefined;
    const id: JsonRpcId = hasId && (typeof record.id === "string" || typeof record.id === "number" || record.id === null)
      ? (record.id as JsonRpcId)
      : null;
    if (!hasId) return null; // 通知：notifications/initialized、notifications/cancelled 等无需回应

    try {
      const params = asObject(record.params);
      const result = await handleRequest(method, params);
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (error instanceof RpcError) return errorResponse(id, error.code, error.message);
      return errorResponse(id, RPC_INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
    }
  };

  const handleMessage = async (message: unknown): Promise<JsonRpcResponse | unknown[] | null> => {
    if (Array.isArray(message)) {
      const responses: unknown[] = [];
      for (const item of message) {
        const response = await handleMessage(item);
        if (response === null) continue;
        if (Array.isArray(response)) responses.push(...response);
        else responses.push(response);
      }
      return responses.length === 0 ? null : responses;
    }
    if (message === null || typeof message !== "object") {
      return errorResponse(null, RPC_INVALID_REQUEST, "Invalid Request");
    }
    return await handleObject(message);
  };

  const handleLine = async (line: string): Promise<string | null> => {
    const trimmed = line.trim();
    if (trimmed === "") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return JSON.stringify(errorResponse(null, RPC_PARSE_ERROR, "Parse error"));
    }
    const response = await handleMessage(parsed);
    return response === null ? null : JSON.stringify(response);
  };

  return { handleMessage, handleLine };
};
