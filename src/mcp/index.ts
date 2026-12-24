/**
 * `flying-free mcp`：以 MCP Server（stdio）方式运行。
 *
 * 传输：stdin / stdout 每行一条 JSON-RPC 消息（UTF-8，MCP stdio transport）。
 * stdout 只能出现 JSON-RPC 帧——启动、报错与调试信息一律写 stderr，否则客户端会解析失败。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readSavedWorkCwd, resolveWorkspaceDir } from "../locations.ts";
import { closeAllBrowsers } from "../render/chrome.ts";
import { createMcpServer } from "./server.ts";

const USAGE = `用法：npx flying-free mcp

以 MCP Server（stdio）方式运行，供 Claude Desktop / Claude Code / Codex / Cursor 等客户端调用。
把下面这段加进客户端的 MCP 配置即可（无需给 flying-free 配置模型或密钥）：

{
  "mcpServers": {
    "flying-free": {
      "command": "npx",
      "args": ["-y", "flying-free", "mcp"]
    }
  }
}

能力（18 个 MCP 工具）：
  Tools      项目与产物  manage_project / get_project / save_drafts / open_viewer /
                         confirm_visual_review
             页面与声音  check_environment / read_skill / read_page / update_page / preview_sheet /
                         synth_voice / synth_audio / render_video
             工程管理    manage_scenes / manage_assets / manage_versions / manage_captions /
                         build_composition
  默认路径   工具默认 MCP（CLI 兜底）；已安装 Skill 时优先读 Skill 文件，否则 read_skill；
             简单作品单页，分幕作品多场景；build_composition 默认组装并自检；
             synth_voice 默认同步生成字幕；preview_sheet 默认 standard
  Resources  flying-free://skills/<id>
  Prompts    create-teaching-animation / create-product-launch-film /
             create-data-story / create-interactive-quiz
  作品目录   默认 ~/flying-free（FLYING_FREE_HOME > settings.json 的 workCwd > 默认）
  Viewer     独立共享后台服务（默认优先 127.0.0.1:31415，被占用自动回退备用端口）；
             多个 MCP 进程 / Agent 共用同一服务与作品库，关闭 Agent 后仍可访问；
             用 npx flying-free viewer status / stop 查看或停止
`;

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (args.includes("-v") || args.includes("--version")) {
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version?: string };
  process.stdout.write(`${pkg.version ?? "unknown"}\n`);
  process.exit(0);
}

const writeMessage = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

// 作品根目录优先级：FLYING_FREE_HOME > settings.json 里保存的 workCwd > ~/flying-free
// 不再跟着 MCP 客户端的启动目录走；工具里的 project 参数仍可直接给绝对路径。
const workspace = resolveWorkspaceDir({ saved: await readSavedWorkCwd() });
const server = createMcpServer({ cwd: workspace, notify: writeMessage });

const processLine = async (line: string): Promise<void> => {
  try {
    const response = await server.handleLine(line);
    if (response !== null) process.stdout.write(`${response}\n`);
  } catch (error) {
    process.stderr.write(`[flying-free mcp] 处理消息失败：${error instanceof Error ? error.message : String(error)}\n`);
  }
};

let buffer = "";
const pendingLines = new Set<Promise<void>>();
const trackLine = (line: string): void => {
  const task = processLine(line).finally(() => pendingLines.delete(task));
  pendingLines.add(task);
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) trackLine(line);
});
process.stdin.on("end", () => {
  if (buffer.trim() !== "") trackLine(buffer);
  buffer = "";
  // 输入结束：等在途请求跑完，再关掉复用的 Chrome（不要在请求中途把页面掐掉）
  void Promise.allSettled([...pendingLines])
    .then(() => closeAllBrowsers())
    .catch(() => undefined);
});

if (process.env.FLYING_FREE_MCP_DEBUG === "1") {
  process.stderr.write("[flying-free mcp] stdio server ready\n");
}
