import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

/**
 * 前端测试（jsdom）：组件渲染 + 交互。
 * 路径锚在 web/ 上，和 vite.config.ts 一致：`vitest --config web/vitest.config.ts` 从仓库根跑也不会跑偏。
 *
 * 刻意不写 `globals: true`——测试里显式 `import { test } from "vitest"`，
 * 这样 web/tsconfig.json 不用额外注入全局类型，typecheck 也不会漏。
 */
const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: webRoot,
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
