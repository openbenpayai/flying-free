/**
 * 预览专用的只读资源通道（`/preview/<key>/<projectId>/<path>`）。
 *
 * 为什么需要它：画布 iframe 指向 `index.html` 时，页面里的 `assets/style.css`、`pic.svg` 是**相对路径**，
 * 浏览器解析出来的新请求不会带上主页面的 `?token=`，于是 `/api/...` 上的令牌校验把它们全挡成 401
 * （样式不生效、图片空白，而视频导出走 `file://` 又是好的——预览和成片看起来不一样）。
 *
 * 解决方式不是关掉鉴权，而是把凭据放进**路径**：相对路径会原样继承路径前缀，所以
 * `assets/style.css` 自然变成 `/preview/<key>/<projectId>/assets/style.css`，一样带着凭据。
 *
 * 边界：
 * - 只读：只放行 GET / HEAD，且不带 `download`（下载仍走 `/api/projects/:id/raw/*`）。
 * - 范围最小：`<key>` 是 `HMAC(进程密钥, projectId)`，只对这一个项目有效；别的项目换 key 也对不上。
 * - 进程密钥 = 访问令牌（没配令牌时随机生成），不落盘、不进日志。
 * - 路径仍过 `resolveProjectFile`：越出项目目录（含符号链接）一律 400。
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
import type { RouteContext } from "./context.ts";
import { errorResponse } from "./http.ts";
import { contentTypeOf, resolveProjectFile } from "./project.ts";

/** 预览地址的前缀；`previewBaseOf` 与路由必须一致。 */
export const PREVIEW_PREFIX = "/preview";

/** 进程级预览密钥：优先用访问令牌，没配令牌也要有（否则 key 可猜）。 */
export const createPreviewSecret = (token: string | undefined): string =>
  token !== undefined && token !== "" ? `token:${token}` : `random:${randomBytes(24).toString("base64url")}`;

/** 一个项目的预览 key：换项目就换 key，泄露一个不影响别的项目。 */
export const previewKeyOf = (secret: string, projectId: string): string =>
  createHmac("sha256", secret).update(`preview:${projectId}`).digest("hex").slice(0, 32);

export const previewKeyMatches = (presented: string, expected: string): boolean => {
  if (presented === "") return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** 前端拼预览地址用的前缀：`/preview/<key>/<projectId>`。 */
export const previewBaseOf = (secret: string, projectId: string): string =>
  `${PREVIEW_PREFIX}/${previewKeyOf(secret, projectId)}/${encodeURIComponent(projectId)}`;

export const registerPreview = (app: Hono, ctx: RouteContext): void => {
  // HEAD 也要放行：`<video>` / 预取会先探一次
  app.on(["GET", "HEAD"], `${PREVIEW_PREFIX}/:key/:id/*`, async (c) => {
    try {
      const key = c.req.param("key") ?? "";
      const projectId = c.req.param("id") ?? "";
      const expected = previewKeyOf(ctx.previewSecret, projectId);
      if (!previewKeyMatches(key, expected)) {
        // 不区分"key 错"和"项目不存在"：不给探测者任何信息
        return c.json({ error: "预览地址无效或已过期" }, 404);
      }
      const { projectDir } = await ctx.requireProject(projectId);
      const prefix = `${PREVIEW_PREFIX}/${key}/${projectId}/`;
      const relativePath = decodeURIComponent(c.req.path.slice(c.req.path.indexOf(prefix) + prefix.length));
      if (relativePath === "") return c.json({ error: "缺少文件路径" }, 400);
      const absolute = await resolveProjectFile(projectDir, relativePath);
      const body = await readFile(absolute).catch(() => undefined);
      if (!body) return c.json({ error: `文件不存在：${relativePath}` }, 404);
      return new Response(c.req.method === "HEAD" ? null : body, {
        headers: {
          "content-type": contentTypeOf(relativePath),
          // 版本戳在查询串上，这里不缓存，免得改完还看到旧图
          "cache-control": "no-store",
          // 预览页要能被工作台 iframe 嵌；不允许被别的站点嵌（同源以外一律拒绝）
          "x-frame-options": "SAMEORIGIN",
        },
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  // 预览通道只读：其他方法明确拒绝，而不是落到 SPA 兜底里回 index.html
  app.all(`${PREVIEW_PREFIX}/*`, (c) => c.json({ error: "预览通道只支持 GET / HEAD" }, 405));
};
