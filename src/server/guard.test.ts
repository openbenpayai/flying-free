/**
 * 请求守卫（`guard.ts`）：Host 白名单 + 非 GET 的 Origin 校验 + `/api/*` 的访问令牌。
 * 纯函数部分直接测；中间件部分真起 HTTP，用裸 `node:http` 伪造 Host / Origin（fetch 不让改 Host）。
 */
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { Hono } from "hono";
import { checkRequest, guardMiddleware, hostNameOf, LOOPBACK_HOSTS, TOKEN_HEADER } from "./guard.ts";

/* ───────── hostNameOf ───────── */

test("hostNameOf：去端口、去 IPv6 方括号、小写；解析不出来给空串", () => {
  assert.equal(hostNameOf("127.0.0.1:30140"), "127.0.0.1");
  assert.equal(hostNameOf("LocalHost:5173"), "localhost");
  assert.equal(hostNameOf("[::1]:30140"), "::1");
  assert.equal(hostNameOf("::1"), "::1");
  assert.equal(hostNameOf("evil.com"), "evil.com");
  assert.equal(hostNameOf("evil.com:30140"), "evil.com");
  assert.equal(hostNameOf(""), "");
  assert.equal(hostNameOf(undefined), "");
  assert.equal(hostNameOf("[::1"), "");
});

/* ───────── checkRequest ───────── */

const facts = (over: Partial<Parameters<typeof checkRequest>[0]> = {}): Parameters<typeof checkRequest>[0] => ({
  method: "GET",
  url: "http://127.0.0.1:30140/api/bootstrap",
  host: "127.0.0.1:30140",
  ...over,
});

test("Host：loopback 的三种写法都放行，别的域名一律拒绝（DNS rebinding）", () => {
  for (const host of ["127.0.0.1:30140", "localhost:30140", "[::1]:30140"]) {
    assert.deepEqual(checkRequest(facts({ host })), { ok: true }, host);
  }
  for (const host of ["evil.com", "evil.com:30140", "127.0.0.1.evil.com", "192.168.1.5:30140"]) {
    const verdict = checkRequest(facts({ host }));
    assert.equal(verdict.ok, false, host);
  }
  // 没带 Host 头（直接调 app.fetch）时退回 URL 的 authority
  assert.deepEqual(checkRequest(facts({ host: undefined })), { ok: true });
  assert.equal(checkRequest(facts({ host: undefined, url: "http://evil.com:30140/api/bootstrap" })).ok, false);
});

test("Origin：非 GET 带跨站 Origin 拒绝；GET 不看 Origin（点链接打开页面不能被拦）", () => {
  assert.equal(checkRequest(facts({ method: "POST", origin: "https://evil.com" })).ok, false);
  assert.equal(checkRequest(facts({ method: "POST", origin: "http://evil.com:30140" })).ok, false);
  assert.equal(checkRequest(facts({ method: "POST", origin: "null" })).ok, false);
  // 导航 / 图片：GET 不做 Origin 与 Sec-Fetch-Site 检查
  assert.deepEqual(checkRequest(facts({ method: "GET", origin: "https://evil.com", secFetchSite: "cross-site" })), { ok: true });
  assert.deepEqual(checkRequest(facts({ method: "HEAD", secFetchSite: "cross-site" })), { ok: true });
});

test("Origin：本机页面（任何端口，含 Vite dev）放行；不带 Origin 的客户端放行", () => {
  for (const origin of ["http://127.0.0.1:30140", "http://localhost:5173", "http://[::1]:30140"]) {
    assert.deepEqual(checkRequest(facts({ method: "POST", origin })), { ok: true }, origin);
  }
  assert.deepEqual(checkRequest(facts({ method: "POST" })), { ok: true });
  assert.deepEqual(checkRequest(facts({ method: "DELETE" })), { ok: true });
});

test("Sec-Fetch-Site: cross-site 的非 GET 即使没带 Origin 也拒绝", () => {
  assert.equal(checkRequest(facts({ method: "POST", secFetchSite: "cross-site" })).ok, false);
  assert.deepEqual(checkRequest(facts({ method: "POST", secFetchSite: "same-origin" })), { ok: true });
  assert.deepEqual(checkRequest(facts({ method: "POST", secFetchSite: "none" })), { ok: true });
});

test("配置：allowedHosts 覆盖默认值；disabled 关掉全部检查", () => {
  const lan = { allowedHosts: ["127.0.0.1", "192.168.1.5"], allowedOriginHosts: ["127.0.0.1", "192.168.1.5"] };
  assert.deepEqual(checkRequest(facts({ host: "192.168.1.5:30140" }), lan), { ok: true });
  assert.equal(checkRequest(facts({ host: "localhost:30140" }), lan).ok, false);
  assert.deepEqual(checkRequest(facts({ host: "evil.com", method: "POST", origin: "https://evil.com" }), { disabled: true }), { ok: true });
  assert.ok(LOOPBACK_HOSTS.includes("127.0.0.1"));
});

/* ───────── 访问令牌 ───────── */

test("令牌：/api/* 必须带对令牌（401）；静态资源不要令牌；没配就不校验", () => {
  const guarded = { token: "s3cret" };
  // 不带 / 带错 / 只差前缀
  for (const token of [undefined, "", "wrong", "s3cre", "s3cretX"]) {
    const verdict = checkRequest(facts({ token }), guarded);
    assert.equal(verdict.ok, false, String(token));
    assert.equal(verdict.ok === false ? verdict.status : 0, 401);
  }
  // 带对：GET 与 POST 都放行
  assert.deepEqual(checkRequest(facts({ token: "s3cret" }), guarded), { ok: true });
  assert.deepEqual(checkRequest(facts({ method: "POST", token: "s3cret" }), guarded), { ok: true });
  // 页面外壳与静态资源不要令牌（不然前端没法提示用户去拿令牌）
  for (const path of ["/", "/index.html", "/assets/index-abc.js"]) {
    assert.deepEqual(checkRequest(facts({ path, token: undefined }), guarded), { ok: true }, path);
  }
  // `path` 不给就按 URL 解析
  assert.equal(checkRequest(facts({ url: "http://127.0.0.1:30140/api/settings" }), guarded).ok, false);
  assert.deepEqual(checkRequest(facts({ url: "http://127.0.0.1:30140/" }), guarded), { ok: true });
  // 没配令牌 / 配成空串 = 不校验
  assert.deepEqual(checkRequest(facts({ token: undefined })), { ok: true });
  assert.deepEqual(checkRequest(facts({ token: undefined }), { token: "" }), { ok: true });
});

test("令牌：Host 不在白名单时仍然先被 Host 挡住（403，不会泄露令牌是否存在）", () => {
  const verdict = checkRequest(facts({ host: "evil.com:30140", token: "s3cret" }), { token: "s3cret" });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.ok === false ? verdict.status : 0, 403);
});

/* ───────── 中间件（真 HTTP）───────── */

const startGuarded = async (options: Parameters<typeof guardMiddleware>[0] = {}): Promise<{ port: number; close: () => Promise<void> }> => {
  const app = new Hono();
  app.use("*", guardMiddleware(options));
  app.get("/api/thing", (c) => c.json({ ok: true }));
  app.post("/api/thing", async (c) => c.json({ ok: true, body: await c.req.text() }));
  app.get("/", (c) => c.html("<html>shell</html>"));
  const { serve } = await import("@hono/node-server");
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    close: async () => {
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const raw = async (
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path ?? "/api/thing", headers: options.headers ?? {} },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    request.on("error", reject);
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });

test("真 HTTP：伪造 Host（rebinding）403；跨站简单 POST（text/plain + JSON 体）403；本机同源照常 200", async () => {
  const server = await startGuarded();
  try {
    // 1) DNS rebinding：Host 是攻击者域名，路径是真实 API
    const rebound = await raw(server.port, { headers: { host: "evil.com:30140" } });
    assert.equal(rebound.status, 403);
    assert.match(rebound.body, /Host/);

    // 2) 盲 CSRF：简单请求（不需要预检），body 是 JSON 文本
    const csrf = await raw(server.port, {
      method: "POST",
      headers: { "content-type": "text/plain;charset=UTF-8", origin: "https://evil.com" },
      body: JSON.stringify({ path: "/", name: "pwned" }),
    });
    assert.equal(csrf.status, 403);
    assert.match(csrf.body, /Origin/);

    // 3) 正常：本机页面同源 POST，body 照样能解析
    const sameOrigin = await raw(server.port, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` },
      body: JSON.stringify({ ok: 1 }),
    });
    assert.equal(sameOrigin.status, 200);
    assert.deepEqual(JSON.parse(sameOrigin.body), { ok: true, body: '{"ok":1}' });

    // 4) 正常：GET 不带 Origin（导航 / curl）
    assert.equal((await raw(server.port, {})).status, 200);
  } finally {
    await server.close();
  }
});

test("真 HTTP：配了令牌时 /api 无令牌 401，请求头与 ?token= 都认，页面外壳照常 200", async () => {
  const server = await startGuarded({ token: "s3cret" });
  try {
    // 本机其他进程：Host / Origin 都挑不出毛病，但没有令牌
    const anonymous = await raw(server.port, {});
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.body, /令牌/);

    const wrong = await raw(server.port, { headers: { [TOKEN_HEADER]: "nope" } });
    assert.equal(wrong.status, 401);

    // 前端 fetch：请求头
    const withHeader = await raw(server.port, { headers: { [TOKEN_HEADER]: "s3cret" } });
    assert.equal(withHeader.status, 200);

    // EventSource / iframe / <video>：查询参数
    const withQuery = await raw(server.port, { path: "/api/thing?token=s3cret" });
    assert.equal(withQuery.status, 200);

    // 页面外壳不要令牌
    const shell = await raw(server.port, { path: "/" });
    assert.equal(shell.status, 200);
  } finally {
    await server.close();
  }
});
