#!/usr/bin/env node
// flying-free 的 npx / 全局命令入口：把子命令转发给 CLI / MCP 实现。
//
// 实现是 TypeScript 源码（src/cli/index.ts、src/mcp/index.ts）。npm 包安装后在
// node_modules 下，Node 不允许剥离那里的 .ts 类型，所以发布前会编译成
// dist/cli/index.js、dist/mcp/index.js（scripts/build-server.mjs）；在源码仓库里直接跑
// 这个脚本时没有 dist/，回退到 Node 的类型剥离直接跑 TS 源码，无需先构建。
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
  npx flying-free <子命令> [参数]

子命令：
  doctor [--json]                        检查 Node / Chrome / ffmpeg 等依赖
  skills [--json]                        列出内置创作能力文档
  skill <id> [--json]                    输出某份能力文档的完整 Markdown
  init <目录> [--canvas 16:9] [--title <标题>] [--json]
                                         初始化项目（写入 .project.json）
  lint [目录] [--detail summary|full] [--json]
                                         静态工程检查（不启动 Chrome、不写工程）
  timeline [目录] [--detail summary|full] [--json]
                                         时间轴分析（场景 / 旁白 / 音轨 / 字幕 / 冲突）
  build [目录] [--dry-run] [--detail summary|full] [--json]
                                         组装多场景工程 page.html（--dry-run 只校验）
  check [目录] [--preset quick|standard|refine] [--detail summary|full] [--json]
                                         一次完成静态 + 浏览器运行时综合质量检查
  inspect [目录] [--detail summary|full] [--frames 6] [--canvas 16:9] [--entry page.html] [--output preview.jpg] [--json]
                                         多帧截图拼图 + 页面报错 / 外网请求检查
  render [目录] [--output 成片.mp4] [--canvas 16:9] [--resolution 1080p] [--fps 30] [--json]
                                         导出 MP4
  voice [目录] --text <文案> [--id <分句id>] [--engine edge|minimax|doubao|say] [--voice <音色>] [--rate 0.95] [--json]
                                         合成旁白并测量时长（默认 Edge TTS）
  preview [目录] [--port 4173] [--no-open] [--json]
                                         启动交互页面预览（本地静态服务）
  viewer status [--json]                 查看共享 Viewer 后台服务状态
  viewer stop [--json]                   停止共享 Viewer 后台服务
  mcp                                    以 MCP Server（stdio）方式运行，供外部 Agent 调用
  help, -h, --help                       显示帮助
  -v, --version                          显示版本

子命令参数详情：npx flying-free <子命令> --help

环境变量：
  FLYING_FREE_HOME       作品根目录（默认 ~/flying-free）

要求：Node.js >= 22.19.0。截图自检另需 Chrome / Chromium / Edge 之一；导出成片另需 ffmpeg（含 ffprobe）。`;

const SUBCOMMANDS = new Set([
  "doctor",
  "skills",
  "skill",
  "init",
  "lint",
  "timeline",
  "build",
  "check",
  "inspect",
  "render",
  "voice",
  "preview",
  "viewer",
  "mcp",
  "help",
]);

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

const rawArgs = process.argv.slice(2);
const first = rawArgs[0];
if (first === undefined || first === "help" || first === "-h" || first === "--help") {
  console.log(usage);
  process.exit(0);
}
if (first === "-v" || first === "--version") {
  console.log(pkg.version);
  process.exit(0);
}
if (!SUBCOMMANDS.has(first)) {
  console.error(`[flying-free] 不认识的子命令：${first}\n`);
  console.error(usage);
  process.exit(2);
}
runSubcommand(rawArgs);
