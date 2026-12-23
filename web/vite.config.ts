import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Viewer 前端构建配置：产物在 web/dist（viewer.html + assets/），由 src/viewer/server.ts 托管。
 * 路径锚在 web/ 目录上：`vite --config web/vite.config.ts` 从仓库根跑也不会跑偏。
 */
const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: webRoot,
  base: "./",
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        viewer: fileURLToPath(new URL("./viewer.html", import.meta.url)),
      },
    },
  },
});
