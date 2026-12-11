#!/usr/bin/env node
/**
 * 起服务：REST + SSE。
 *
 *   npm run server                                  # 127.0.0.1:30140
 *   PORT=30141 npm run server
 *   FLYING_FREE_BASE_URL=https://… FLYING_FREE_MODEL=<id> OPENAI_API_KEY=… npm run server   # 自定义端点
 */
import { startServer } from "./app.ts";

const port = Number(process.env.PORT ?? 30140);
const baseUrl = process.env.FLYING_FREE_BASE_URL;
const modelId = process.env.FLYING_FREE_MODEL;

const { close } = await startServer({
  port,
  ...(process.env.FLYING_FREE_PROJECT_DIR === undefined
    ? {}
    : { defaultProjectDir: process.env.FLYING_FREE_PROJECT_DIR }),
  ...(baseUrl === undefined
    ? {}
    : {
        customEndpoint: {
          id: "custom",
          baseUrl,
          apiKey: process.env.OPENAI_API_KEY ?? "",
          modelId: modelId ?? "gpt-4o-mini",
          contextWindow: Number(process.env.FLYING_FREE_CONTEXT_WINDOW ?? 128_000),
          maxTokens: Number(process.env.FLYING_FREE_MAX_TOKENS ?? 8192),
        },
      }),
});

console.log(`flying-free server: http://127.0.0.1:${port}`);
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
