/**
 * `flying-free preview <目录>`：只读静态服务，把项目里的 page.html 和相对资源直接给浏览器访问。
 * 不需要模型、不需要令牌，绑定 127.0.0.1；只支持 GET / HEAD，路径不越出项目目录。
 */
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { resolveInside } from "../agent/tools/path-guard.ts";
import { PAGE_FILE } from "../artifacts.ts";
import { contentTypeOf } from "../server/project.ts";
import { CliError } from "./errors.ts";

export const PREVIEW_DEFAULT_PORT = 4173;

export interface PreviewServerOptions {
  projectDir: string;
  port?: number;
  host?: string;
}

export interface PreviewServer {
  project: string;
  dir: string;
  url: string;
  port: number;
  close: () => Promise<void>;
}

const sendText = (res: ServerResponse, status: number, text: string): void => {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
};

export const startPreviewServer = async (options: PreviewServerOptions): Promise<PreviewServer> => {
  const root = resolve(options.projectDir);
  const info = await stat(root).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${options.projectDir}`, { code: "no_project" });
  }
  if (!existsSync(join(root, PAGE_FILE))) {
    throw new CliError(`项目里还没有 ${PAGE_FILE}，先写出页面再启动预览。`, { code: "no_page" });
  }
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? PREVIEW_DEFAULT_PORT;

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("allow", "GET, HEAD");
        sendText(res, 405, "preview 只支持 GET / HEAD");
        return;
      }
      const url = new URL(req.url ?? "/", `http://${host}`);
      let relative: string;
      try {
        relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      } catch {
        sendText(res, 400, "路径不合法");
        return;
      }
      if (relative === "") relative = PAGE_FILE;
      let target: string;
      try {
        target = await resolveInside(root, relative);
      } catch (error) {
        sendText(res, 403, error instanceof Error ? error.message : "路径越出项目目录");
        return;
      }
      const file = await readFile(target).catch(() => undefined);
      if (file === undefined) {
        sendText(res, 404, `文件不存在：${relative}`);
        return;
      }
      res.writeHead(200, {
        "content-type": contentTypeOf(relative),
        "content-length": String(file.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : file);
    } catch (error) {
      sendText(res, 500, error instanceof Error ? error.message : "预览服务出错");
    }
  };

  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") {
        rejectListen(new CliError(`端口 ${port} 已被占用`, { code: "port_in_use", hint: `换一个端口：--port ${port + 1}` }));
      } else {
        rejectListen(new CliError(`启动预览服务失败：${error.message}`, { code: "preview_failed" }));
      }
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : port;
  const hostForUrl = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    project: basename(root),
    dir: root,
    url: `http://${hostForUrl}:${actualPort}/`,
    port: actualPort,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
};
