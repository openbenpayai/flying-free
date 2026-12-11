/**
 * 本机服务的请求守卫：Host 白名单 + 非 GET 请求的 Origin 校验 + `/api/*` 的访问令牌。
 *
 * 为什么只绑 127.0.0.1 还不够：浏览器里的任意网页都能向 loopback 发请求。
 * - **盲 CSRF**：简单请求（POST + `text/plain` / 表单）不需要 CORS 预检，服务端又只看 body 是不是 JSON，
 *   所以别的网站能让本机服务建目录、写端点、上传附件、起导出。Origin 校验挡这一类。
 * - **DNS rebinding**：攻击者把自己域名的 A 记录改成 127.0.0.1，页面就与本机服务同源，
 *   GET 的响应也能读（设置、项目文件、transcript）。Host 白名单挡这一类。
 * - **本机其他进程**：curl / 别的应用 / 同一台机器上的其他用户都能直接打 loopback，
 *   而这个服务能列目录、读项目文件、拿你的 key 跑 agent。访问令牌挡这一类——
 *   令牌只经 Electron 主进程 → 渲染进程，或启动时终端打印的 URL 交给前端，HTTP 上拿不到。
 *
 * 规则：
 * - 所有请求：Host 头（或 URL 的 authority）的主机名必须在白名单里（默认只有 loopback，不看端口）。
 * - 配了令牌：`/api/*` 的每个请求都要带上（请求头 `x-flying-free-token` 或 `?token=`，
 *   后者给 EventSource / iframe / `<video>` 这些不能设请求头的场合）。静态资源不要令牌，
 *   这样页面外壳能加载出来、提示用户去拿令牌。
 * - 非 GET / HEAD：带 Origin 就必须是白名单里的主机名；`Sec-Fetch-Site: cross-site` 一律拒绝。
 *   没带 Origin 的（curl、Node 客户端、服务端测试）放行——浏览器跨站发非 GET 一定会带 Origin。
 *
 * 导航（点链接打开本机页面）也带 `Sec-Fetch-Site: cross-site`，所以 GET / HEAD 不做这项检查。
 */
import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/** 默认白名单：IPv4 loopback、localhost、IPv6 loopback。 */
export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;

/** 访问令牌的请求头；不能设请求头的场合（EventSource / iframe / 媒体标签）走 `?token=`。 */
export const TOKEN_HEADER = "x-flying-free-token";
export const TOKEN_QUERY = "token";

export interface GuardOptions {
  /** 允许的 Host 主机名（不含端口）。默认只有 loopback；绑非 loopback 时必须显式给。 */
  allowedHosts?: readonly string[];
  /** 允许的 Origin 主机名（不含端口）。默认同 `allowedHosts`（dev 的 Vite 端口也在其中）。 */
  allowedOriginHosts?: readonly string[];
  /** 访问令牌：设了就要求 `/api/*` 的每个请求都带上；不给 = 不校验令牌（`createApp` 的默认，测试与内嵌调用不受影响）。 */
  token?: string;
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

const urlPathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
};

/** 只有 API 要令牌；静态资源不要（页面外壳要能加载出来，才能提示用户去拿令牌）。 */
const needsToken = (path: string): boolean => path === "/api" || path.startsWith("/api/");

/** 定长比较，避免按字节猜令牌。 */
const tokenMatches = (presented: string | undefined, expected: string): boolean => {
  if (presented === undefined || presented === "") return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

export interface RequestFacts {
  method: string;
  url: string;
  /** 请求路径；不给就按 URL 解析。 */
  path?: string | undefined;
  host?: string | undefined;
  origin?: string | undefined;
  secFetchSite?: string | undefined;
  /** 请求带上来的令牌（请求头或查询参数）。 */
  token?: string | undefined;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string; status: 401 | 403 };

const lower = (values: readonly string[]): Set<string> => new Set(values.map((value) => value.trim().toLowerCase()));

/** 纯函数：只看请求事实与配置，给结论。中间件与测试共用。 */
export const checkRequest = (facts: RequestFacts, options: GuardOptions = {}): GuardVerdict => {
  if (options.disabled === true) return { ok: true };

  const allowedHosts = lower(options.allowedHosts ?? LOOPBACK_HOSTS);
  const allowedOrigins = lower(options.allowedOriginHosts ?? options.allowedHosts ?? LOOPBACK_HOSTS);

  const host = facts.host === undefined || facts.host === "" ? urlHostOf(facts.url) : hostNameOf(facts.host);
  if (!allowedHosts.has(host)) {
    return { ok: false, status: 403, reason: `拒绝请求：Host「${facts.host ?? facts.url}」不在白名单，本机服务只接受 ${[...allowedHosts].join(" / ")}` };
  }

  if (options.token !== undefined && options.token !== "" && needsToken(facts.path ?? urlPathOf(facts.url))) {
    if (!tokenMatches(facts.token, options.token)) {
      return {
        ok: false,
        status: 401,
        reason: `需要访问令牌：带上请求头 ${TOKEN_HEADER}（或 ?${TOKEN_QUERY}=）；启动服务的终端里打印了带令牌的地址`,
      };
    }
  }

  const method = facts.method.toUpperCase();
  if (method === "GET" || method === "HEAD") return { ok: true };

  if ((facts.secFetchSite ?? "").toLowerCase() === "cross-site") {
    return { ok: false, status: 403, reason: "拒绝跨站请求（Sec-Fetch-Site: cross-site）" };
  }

  const origin = facts.origin;
  if (origin !== undefined && origin !== "") {
    // `Origin: null`（沙箱 iframe / file://）解析不出主机名，按拒绝处理
    const originHost = urlHostOf(origin);
    if (originHost === "" || !allowedOrigins.has(originHost)) {
      return { ok: false, status: 403, reason: `拒绝请求：Origin「${origin}」不在白名单` };
    }
  }
  return { ok: true };
};

/** Hono 中间件：必须在所有路由之前注册（静态资源也要过守卫）。 */
export const guardMiddleware = (options: GuardOptions = {}): MiddlewareHandler => async (c, next) => {
  const verdict = checkRequest(
    {
      method: c.req.method,
      url: c.req.url,
      path: c.req.path,
      host: c.req.header("host"),
      origin: c.req.header("origin"),
      secFetchSite: c.req.header("sec-fetch-site"),
      token: c.req.header(TOKEN_HEADER) ?? c.req.query(TOKEN_QUERY),
    },
    options,
  );
  if (!verdict.ok) return c.json({ error: verdict.reason }, verdict.status);
  await next();
};
