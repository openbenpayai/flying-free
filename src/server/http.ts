/**
 * 路由共用的 HTTP 小工具：JSON 响应与统一的错误映射。
 */
import { DirError } from "./dirs.ts";
import { HttpError } from "./registry.ts";

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const errorResponse = (error: unknown): Response => {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  if (error instanceof DirError) return json({ error: error.message }, error.status);
  const message = error instanceof Error ? error.message : String(error);
  // 路径守卫与类型校验抛的是普通 Error：越界 / 非法路径是客户端问题，不该是 500
  if (/越出项目目录|必须是项目内相对路径|路径不能为空|不是文本文件/.test(message)) {
    return json({ error: message }, 400);
  }
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return json({ error: message }, 404);
  return json({ error: message }, 500);
};
