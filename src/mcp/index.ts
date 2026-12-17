/**
 * `flying-free mcp`：以 MCP Server（stdio）方式运行。
 *
 * 传输：stdin / stdout 每行一条 JSON-RPC 消息（UTF-8，MCP stdio transport）。
 * stdout 只能出现 JSON-RPC 帧——启动、报错与调试信息一律写 stderr，否则客户端会解析失败。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

能力：
  Tools      list_templates / check_environment / read_skill / create_project /
             read_page / write_page / edit_page / preview_sheet / render_video
  Resources  flying-free://skills/<id>、flying-free://guides/<name>
  Prompts    create-teaching-animation / create-product-launch-film /
             create-data-story / create-interactive-quiz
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

const server = createMcpServer({ cwd: process.cwd(), notify: writeMessage });

const processLine = async (line: string): Promise<void> => {
  try {
    const response = await server.handleLine(line);
    if (response !== null) process.stdout.write(`${response}\n`);
  } catch (error) {
    process.stderr.write(`[flying-free mcp] 处理消息失败：${error instanceof Error ? error.message : String(error)}\n`);
  }
};

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) void processLine(line);
});
process.stdin.on("end", () => {
  if (buffer.trim() !== "") void processLine(buffer);
  buffer = "";
});

if (process.env.FLYING_FREE_MCP_DEBUG === "1") {
  process.stderr.write("[flying-free mcp] stdio server ready\n");
}
