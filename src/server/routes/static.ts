/**
 * 前端静态资源（`web/dist`）。
 *
 * 必须注册在 API 路由之后：`/api/*` 永不落到静态文件。
 * root 用绝对路径——`serveStatic` 在**请求时**才 join(root, path)，相对路径会跟着 cwd 变。
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";

/** `null` = 不托管静态资源（测试用 / 没构建过前端）；目录里没有 index.html 也一样不注册。 */
export const registerStatic = (app: Hono, webDist: string | null): void => {
  if (!webDist || !existsSync(join(webDist, "index.html"))) return;
  app.use("/*", serveStatic({ root: webDist }));
  // SPA 兜底：非 /api 的 GET 一律回 index.html
  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api/")) return c.notFound();
    return serveStatic({ root: webDist, path: "index.html" })(c, async () => {
      c.notFound();
    });
  });
};
