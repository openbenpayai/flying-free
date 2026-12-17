#!/usr/bin/env node
/**
 * 起服务：REST + SSE。
 *
 *   npm run server                                  # 127.0.0.1:30140，打开终端里打印的带 ?token= 的地址
 *   PORT=30141 npm run server
 *   FLYING_FREE_TOKEN=xxx npm run server            # 固定令牌（Electron 就是这样注入的）
 *   FLYING_FREE_TOKEN= npm run server               # 关掉令牌：本机任何进程都能调 /api
 *   FLYING_FREE_BASE_URL=https://… FLYING_FREE_MODEL=<id> OPENAI_API_KEY=… npm run server   # 自定义端点
 */
import { startServer } from "./app.ts";

const port = Number(process.env.PORT ?? 30140);
const baseUrl = process.env.FLYING_FREE_BASE_URL;
const modelId = process.env.FLYING_FREE_MODEL;

const { close, token } = await startServer({
  port,
  ...(process.env.FLYING_FREE_PROJECT_DIR === undefined
    ? {}
    : { defaultProjectDir: process.env.FLYING_FREE_PROJECT_DIR }),
  ...(baseUrl === undefined
    ? {}
    : {
        customEndpoint: {
          id: "custom",
          protocol: "openai-completions",
          baseUrl,
          apiKey: process.env.OPENAI_API_KEY ?? "",
          models: [{ id: modelId ?? "gpt-4o-mini" }],
          contextWindow: Number(process.env.FLYING_FREE_CONTEXT_WINDOW ?? 128_000),
          maxTokens: Number(process.env.FLYING_FREE_MAX_TOKENS ?? 8192),
          reasoning: false,
        },
      }),
});

// 访问令牌：默认启动时随机生成（Electron 通过 FLYING_FREE_TOKEN 注入自己的）。
// 前端从地址栏的 ?token= 读到后存进 localStorage；本机其他进程拿不到令牌就调不动 /api。
console.log(`flying-free server: http://127.0.0.1:${port}/${token ? `?token=${token}` : ""}`);
if (!token) {
  console.warn("  ⚠ 访问令牌已关闭：本机任何进程都能调用这个服务（列目录、读项目、跑 agent）");
}
console.log("  POST   /api/sessions                      新建会话");
console.log("  GET    /api/sessions/:id                  transcript 快照");
console.log("  POST   /api/sessions/:id/messages         发消息");
console.log("  POST   /api/sessions/:id/abort            停止");
console.log("  POST   /api/sessions/:id/choices/:callId  回答 ask_choice");
console.log("  POST   /api/sessions/:id/actions          compact / set_stage");
console.log("  GET    /api/sessions/:id/events           SSE（Last-Event-ID 续传）");

const shutdown = async (): Promise<void> => {
  await close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
