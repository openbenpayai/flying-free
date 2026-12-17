#!/usr/bin/env node
// flying-free 的 npx / 全局命令入口：启动本地服务，并（默认）打开系统浏览器。
//
//   npx flying-free
//   npx flying-free --port 30141 --no-open
//
// 服务本身是 TypeScript 源码（src/server/index.ts）。npm 包里的版本安装后在
// node_modules 下，Node 不允许剥离那里的 .ts 类型，所以发布前会编译成
// dist/server/index.js（scripts/build-server.mjs）；在仓库里直接跑这个脚本时
// 没有 dist/，回退到 Node 的类型剥离直接跑 TS 源码，无需先构建。
// 这里只做四件事：检查 Node 版本、起子进程、从它打印的启动行里拿带访问令牌
// 的地址、替用户打开浏览器。
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const MIN_NODE = [22, 19, 0];

const compareVersions = (a, b) => {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const nodeVersion = process.versions.node.split(".").map(Number);
if (compareVersions(nodeVersion, MIN_NODE) < 0) {
  console.error(
    `flying-free 需要 Node.js >= ${MIN_NODE.join(".")}，当前是 v${process.versions.node}。\n` +
      "请升级 Node（https://nodejs.org）后重新运行。",
  );
  process.exit(1);
}

const usage = `flying-free v${pkg.version} — 用自然语言把想法变成可交互、可导出的可视化页面

用法：
  npx flying-free [选项]                 启动工作台（默认）
  npx flying-free <子命令> [参数]        命令行 / 外部 Agent 工具

子命令：
  doctor [--json]                        检查 Node / Chrome / ffmpeg 等依赖
  templates [--json]                     列出可用模板与领域规范
  template <id> [--json]                 输出模板 / 领域规范的完整创作规范
  init <目录> [--template <id>] [--canvas 16:9] [--title <标题>] [--json]
                                         初始化项目（写入 .project.json）
  inspect [目录] [--frames 6] [--output preview.jpg] [--json]
                                         多帧截图拼图 + 页面报错 / 外网请求检查
  render [目录] [--output 成片.mp4] [--canvas 16:9] [--json]
                                         导出 MP4
  preview [目录] [--port 4173] [--no-open]
                                         启动交互页面预览（本地静态服务）
  studio <目录> [--port 30140] [--no-open]
                                         在 flying-free 工作台打开项目
  mcp                                    以 MCP Server（stdio）方式运行，供外部 Agent 调用

子命令参数详情：npx flying-free <子命令> --help

工作台选项：
  --port <端口>          服务端口（默认 30140，同环境变量 PORT）
  --project-dir <目录>   默认工作目录（同环境变量 FLYING_FREE_PROJECT_DIR）
  --no-open              启动后不自动打开浏览器
  -h, --help             显示帮助
  -v, --version          显示版本

环境变量：
  FLYING_FREE_TOKEN      固定访问令牌（不设则每次启动随机生成；设为空串则关闭令牌）
  FLYING_FREE_PROJECT_DIR 默认工作目录
  PORT                   服务端口

要求：Node.js >= 22.19.0。截图自检另需 Chrome / Chromium / Edge 之一；导出成片另需 ffmpeg（含 ffprobe）。`;

let port;
let projectDir;
let shouldOpen = !process.env.CI;
const rawArgs = process.argv.slice(2);

const SUBCOMMANDS = new Set(["doctor", "templates", "template", "init", "inspect", "render", "preview", "studio", "mcp", "help"]);

/**
 * 子命令转发到源码或编译产物：
 * - `mcp` 走 src/mcp/index.ts（发布包 dist/mcp/index.js），stdio 必须保持干净；
 * - 其余 CLI 子命令走 src/cli/index.ts（发布包 dist/cli/index.js）。
 * 发布包里 Node 不允许剥离 node_modules 下 .ts 的类型，所以发布包用编译产物。
 */
const runSubcommand = (cliArgs) => {
  const isMcp = cliArgs[0] === "mcp";
  const candidates = isMcp
    ? [
        { file: join(packageRoot, "dist", "mcp", "index.js"), args: [] },
        { file: join(packageRoot, "src", "mcp", "index.ts"), args: ["--experimental-strip-types"] },
      ]
    : [
        { file: join(packageRoot, "dist", "cli", "index.js"), args: [] },
        { file: join(packageRoot, "src", "cli", "index.ts"), args: ["--experimental-strip-types"] },
      ];
  const target = candidates.find((candidate) => existsSync(candidate.file));
  if (!target) {
    console.error(
      `[flying-free] 包不完整：缺少 ${isMcp ? "dist/mcp/index.js（发布包）或 src/mcp/index.ts（源码仓库）" : "dist/cli/index.js（发布包）或 src/cli/index.ts（源码仓库）"}。请重新安装。`,
    );
    process.exit(1);
  }
  const forwarded = isMcp ? cliArgs.slice(1) : cliArgs;
  const child = spawn(process.execPath, [...target.args, target.file, ...forwarded], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }
  child.on("error", (error) => {
    console.error(`[flying-free] 子命令启动失败：${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
};

if (rawArgs[0] !== undefined && SUBCOMMANDS.has(rawArgs[0])) {
  if (rawArgs[0] === "help") {
    console.log(usage);
    process.exit(0);
  }
  runSubcommand(rawArgs);
  // runSubcommand 会一直挂到子进程退出；这里用 await 等价方式等它：顶层不返回，不再往下解析
} else {

/** 取 `--flag value` 或 `--flag=value` 的值，返回 [值, 消耗的参数个数]。 */
const takeValue = (index, flag, inline) => {
  if (inline !== undefined) return [inline, 1];
  const value = rawArgs[index + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error(`[flying-free] ${flag} 需要一个值\n`);
    console.error(usage);
    process.exit(2);
  }
  return [value, 2];
};

for (let i = 0; i < rawArgs.length; ) {
  const arg = rawArgs[i];
  if (arg === "-h" || arg === "--help") {
    console.log(usage);
    process.exit(0);
  } else if (arg === "-v" || arg === "--version") {
    console.log(pkg.version);
    process.exit(0);
  } else if (arg === "--no-open") {
    shouldOpen = false;
    i += 1;
  } else if (arg === "--port" || arg.startsWith("--port=")) {
    const inline = arg === "--port" ? undefined : arg.slice("--port=".length);
    const [raw, used] = takeValue(i, "--port", inline);
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      console.error(`[flying-free] 端口无效：${raw}（应为 1–65535 的整数）`);
      process.exit(2);
    }
    port = parsed;
    i += used;
  } else if (arg === "--project-dir" || arg.startsWith("--project-dir=")) {
    const inline = arg === "--project-dir" ? undefined : arg.slice("--project-dir=".length);
    [projectDir] = takeValue(i, "--project-dir", inline);
    i += arg === "--project-dir" ? 2 : 1;
  } else {
    console.error(`[flying-free] 不认识的参数：${arg}\n`);
    console.error(usage);
    process.exit(2);
  }
}

const candidates = [
  { file: join(packageRoot, "dist", "server", "index.js"), args: [] },
  { file: join(packageRoot, "src", "server", "index.ts"), args: ["--experimental-strip-types"] },
];
const target = candidates.find((candidate) => existsSync(candidate.file));
if (!target) {
  console.error(
    "[flying-free] 包不完整：缺少 dist/server/index.js（发布包）或 src/server/index.ts（源码仓库）。请重新安装。",
  );
  process.exit(1);
}
if (!existsSync(join(packageRoot, "web", "dist", "index.html"))) {
  console.error(`[flying-free] 包不完整：缺少 web/dist/index.html。请重新安装。`);
  process.exit(1);
}

const env = { ...process.env };
if (port !== undefined) env.PORT = String(port);
if (projectDir !== undefined) env.FLYING_FREE_PROJECT_DIR = projectDir;

function openBrowser(url) {
  const [command, commandArgs] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const opener = spawn(command, commandArgs, { stdio: "ignore", detached: true });
    opener.on("error", () => {
      console.warn(`\n[flying-free] 没能自动打开浏览器，请手动访问：${url}`);
    });
    opener.unref();
  } catch {
    console.warn(`\n[flying-free] 没能自动打开浏览器，请手动访问：${url}`);
  }
}

const child = spawn(process.execPath, [...target.args, target.file], {
  cwd: process.cwd(),
  env,
  stdio: ["inherit", "pipe", "inherit"],
});

let opened = false;
let buffer = "";
let opening = shouldOpen;
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (opened || !opening) continue;
    const match = /flying-free server: (http:\/\/\S+)/.exec(line);
    if (match) {
      opened = true;
      openBrowser(match[1]);
    }
  }
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("error", (error) => {
  console.error(`[flying-free] 启动服务失败：${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    // 被信号结束（比如 Ctrl+C）：把同一个信号作用回自己，退出状态与直接跑服务一致
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
}

