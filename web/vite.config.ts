import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 前端 dev server：/api 全部代理到 Hono（127.0.0.1:30140），SSE 不缓冲。
 * 构建产物在 web/dist，由 Hono 自己托管（见 src/server/app.ts 的 serveStatic）。
 *
 * 路径都锚在 web/ 目录上：`vite --config web/vite.config.ts` 从仓库根跑也不会跑偏。
 */
const webRoot = fileURLToPath(new URL(".", import.meta.url));
const apiTarget = process.env.FLYING_FREE_API ?? "http://127.0.0.1:30140";

export default defineConfig({
  root: webRoot,
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
        // SSE：不能压缩、不能攒着不发
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            if (proxyRes.headers["content-type"]?.includes("text/event-stream")) {
              proxyRes.headers["cache-control"] = "no-cache, no-transform";
              proxyRes.headers["x-accel-buffering"] = "no";
            }
          });
        },
      },
    },
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
});
