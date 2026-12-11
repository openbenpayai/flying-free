/**
 * 本机服务的请求守卫：Host 白名单 + 非 GET 请求的 Origin 校验。
 *
 * 为什么只绑 127.0.0.1 还不够：浏览器里的任意网页都能向 loopback 发请求。
 * - **盲 CSRF**：简单请求（POST + `text/plain` / 表单）不需要 CORS 预检，服务端又只看 body 是不是 JSON，
 *   所以别的网站能让本机服务建目录、写端点、上传附件、起导出。Origin 校验挡这一类。
 * - **DNS rebinding**：攻击者把自己域名的 A 记录改成 127.0.0.1，页面就与本机服务同源，
 *   GET 的响应也能读（设置、项目文件、transcript）。Host 白名单挡这一类。
 *
 * 规则：
 * - 所有请求：Host 头（或 URL 的 authority）的主机名必须在白名单里（默认只有 loopback，不看端口）。
 * - 非 GET / HEAD：带 Origin 就必须是白名单里的主机名；`Sec-Fetch-Site: cross-site` 一律拒绝。
 *   没带 Origin 的（curl、Node 客户端、服务端测试）放行——浏览器跨站发非 GET 一定会带 Origin。
 *
 * 导航（点链接打开本机页面）也带 `Sec-Fetch-Site: cross-site`，所以 GET / HEAD 不做这项检查。
 */
import type { MiddlewareHandler } from "hono";

/** 默认白名单：IPv4 loopback、localhost、IPv6 loopback。 */
export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;

export interface GuardOptions {
  /** 允许的 Host 主机名（不含端口）。默认只有 loopback；绑非 loopback 时必须显式给。 */
  allowedHosts?: readonly string[];
  /** 允许的 Origin 主机名（不含端口）。默认同 `allowedHosts`（dev 的 Vite 端口也在其中）。 */
  allowedOriginHosts?: readonly string[];
  /** 关掉校验。只给明确知道后果的场景（临时局域网调试）。 */
  disabled?: boolean;
}

/**
 * Host 头 / Origin 里的主机名：去掉端口与 IPv6 方括号，小写。
 * 解析不出来就返回空串（调用方按"不在白名单"处理）。
 */
export const hostNameOf = (raw: string | null | undefined): string => {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "") return "";
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? "" : value.slice(1, end);
  }
  const colon = value.indexOf(":");
  // 只有一个冒号才当端口分隔；多个冒号是裸 IPv6（如 `::1`），按原样比对
  if (colon !== -1 && value.indexOf(":", colon + 1) === -1) return value.slice(0, colon);
  return value;
};

const urlHostOf = (url: string): string => {
  try {
    return hostNameOf(new URL(url).hostname);
  } catch {
    return "";
  }
};

export interface RequestFacts {
  method: string;
  url: string;
  host?: string | undefined;
  origin?: string | undefined;
  secFetchSite?: string | undefined;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

const lower = (values: readonly string[]): Set<string> => new Set(values.map((value) => value.trim().toLowerCase()));

/** 纯函数：只看请求事实与配置，给结论。中间件与测试共用。 */
export const checkRequest = (facts: RequestFacts, options: GuardOptions = {}): GuardVerdict => {
  if (options.disabled === true) return { ok: true };

  const allowedHosts = lower(options.allowedHosts ?? LOOPBACK_HOSTS);
  const allowedOrigins = lower(options.allowedOriginHosts ?? options.allowedHosts ?? LOOPBACK_HOSTS);

  const host = facts.host === undefined || facts.host === "" ? urlHostOf(facts.url) : hostNameOf(facts.host);
  if (!allowedHosts.has(host)) {
    return { ok: false, reason: `拒绝请求：Host「${facts.host ?? facts.url}」不在白名单，本机服务只接受 ${[...allowedHosts].join(" / ")}` };
  }

  const method = facts.method.toUpperCase();
  if (method === "GET" || method === "HEAD") return { ok: true };

  if ((facts.secFetchSite ?? "").toLowerCase() === "cross-site") {
    return { ok: false, reason: "拒绝跨站请求（Sec-Fetch-Site: cross-site）" };
  }

  const origin = facts.origin;
  if (origin !== undefined && origin !== "") {
    // `Origin: null`（沙箱 iframe / file://）解析不出主机名，按拒绝处理
    const originHost = urlHostOf(origin);
    if (originHost === "" || !allowedOrigins.has(originHost)) {
      return { ok: false, reason: `拒绝请求：Origin「${origin}」不在白名单` };
    }
  }
  return { ok: true };
};

/** Hono 中间件：必须在所有路由之前注册（静态资源也要过）。 */
export const guardMiddleware = (options: GuardOptions = {}): MiddlewareHandler => async (c, next) => {
  const verdict = checkRequest(
    {
      method: c.req.method,
      url: c.req.url,
      host: c.req.header("host"),
      origin: c.req.header("origin"),
      secFetchSite: c.req.header("sec-fetch-site"),
    },
    options,
  );
  if (!verdict.ok) return c.json({ error: verdict.reason }, 403);
  await next();
};
