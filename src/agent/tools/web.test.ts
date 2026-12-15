import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionBus } from "../events.ts";
import { ChoiceRegistry } from "./choice.ts";
import type { ServiceKeys, ToolDeps } from "./deps.ts";
import { synthVoiceTool } from "./voice.ts";
import {
  assertPublicUrl,
  htmlToText,
  isPublicIp,
  requestPinned,
  resolvePublicUrl,
  webFetchTool,
  webSearchConfigured,
  webSearchTool,
} from "./web.ts";

type FetchFn = typeof fetch;
interface Call {
  url: string;
  init?: RequestInit;
}

const makeDeps = async (
  keys: ServiceKeys,
  respond: (call: Call) => Response | Promise<Response>,
  lookup: (host: string) => Promise<string[]> = async () => ["93.184.216.34"],
) => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-web-"));
  const bus = new SessionBus("t");
  const calls: Call[] = [];
  const fakeFetch = (async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), ...(init === undefined ? {} : { init }) };
    calls.push(call);
    return respond(call);
  }) as FetchFn;
  const deps: ToolDeps = {
    projectDir,
    session: { projectDir, markRead: () => undefined, hasRead: () => false },
    bus,
    choices: new ChoiceRegistry(bus),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
    appKeys: async () => keys,
    net: { fetch: fakeFetch, lookup },
  };
  return { deps, calls, projectDir };
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const run = async (tool: { execute: (...args: any[]) => Promise<any> }, params: unknown) =>
  tool.execute("c1", params, undefined, undefined);

/* ───────── 公网判定 ───────── */

test("isPublicIp：内网 / 回环 / 链路本地 / 元数据 / IPv6 私有都不是公网", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.equal(isPublicIp(ip), true, ip);
});

test("assertPublicUrl：协议 / 账号密码 / localhost / 解析到内网都拒绝", async () => {
  await assert.rejects(assertPublicUrl("file:///etc/passwd"), /http/);
  await assert.rejects(assertPublicUrl("ftp://example.com/x"), /http/);
  await assert.rejects(assertPublicUrl("http://user:pw@example.com"), /账号密码/);
  await assert.rejects(assertPublicUrl("http://localhost:3425/v1"), /内网/);
  await assert.rejects(assertPublicUrl("http://127.0.0.1"), /内网/);
  await assert.rejects(assertPublicUrl("http://[::1]/"), /内网/);
  await assert.rejects(assertPublicUrl("http://169.254.169.254/latest/meta-data"), /内网/);
  await assert.rejects(assertPublicUrl("http://evil.example/", async () => ["93.184.216.34", "10.0.0.5"]), /内网/, "任一解析结果是内网就拒绝");
  await assert.rejects(assertPublicUrl("not a url"), /不是合法/);
  assert.equal((await assertPublicUrl("https://example.com/a", async () => ["93.184.216.34"])).hostname, "example.com");
});

/* ───────── web_search ───────── */

test("webSearchConfigured：地址与 key 都要有，空白不算", () => {
  assert.equal(webSearchConfigured(undefined), false);
  assert.equal(webSearchConfigured({}), false);
  assert.equal(webSearchConfigured({ webSearchUrl: "https://api.tavily.com/search" }), false);
  assert.equal(webSearchConfigured({ webSearchKey: "k" }), false);
  assert.equal(webSearchConfigured({ webSearchUrl: "https://api.tavily.com/search", webSearchKey: "  " }), false);
  assert.equal(webSearchConfigured({ webSearchUrl: "https://api.tavily.com/search", webSearchKey: "k" }), true);
});

test("web_search：没配置密钥 / 地址 → 明确提示去设置", async () => {
  const { deps, calls } = await makeDeps({}, () => jsonResponse({}));
  await assert.rejects(run(webSearchTool(deps), { query: "x" }), /设置 › 密钥/);
  assert.equal(calls.length, 0);
});

test("web_search：不支持的服务商给出明确错误，且不发请求", async () => {
  const { deps, calls } = await makeDeps({ webSearchKey: "k", webSearchUrl: "https://search.unknown.io/q" }, () => jsonResponse({}));
  await assert.rejects(run(webSearchTool(deps), { query: "x" }), /暂不支持/);
  assert.equal(calls.length, 0);
});

test("web_search：Tavily —— Bearer 鉴权、max_results、结构化 details", async () => {
  const { deps, calls } = await makeDeps({ webSearchKey: "tvly-SECRET", webSearchUrl: "https://api.tavily.com/search" }, () =>
    jsonResponse({ results: [{ title: "A", url: "https://a.com", content: "内容A" }, { title: "B", url: "https://b.com", content: "内容B" }] }),
  );
  const result = await run(webSearchTool(deps), { query: "咖啡", count: 2 });
  const call = calls[0];
  assert.equal(call?.url, "https://api.tavily.com/search");
  assert.equal((call?.init?.headers as Record<string, string>).authorization, "Bearer tvly-SECRET");
  assert.deepEqual(JSON.parse(String(call?.init?.body)), { query: "咖啡", max_results: 2 });
  assert.deepEqual(result.details.results, [
    { title: "A", url: "https://a.com", snippet: "内容A" },
    { title: "B", url: "https://b.com", snippet: "内容B" },
  ]);
  assert.match(result.content[0].text, /1\. A\n\s+https:\/\/a\.com/);
  assert.ok(!JSON.stringify(result).includes("SECRET"), "结果里不能带密钥");
});

test("web_search：博查 —— data.webPages.value，优先 summary", async () => {
  const { deps } = await makeDeps({ webSearchKey: "k", webSearchUrl: "https://api.bocha.cn/v1/web-search" }, () =>
    jsonResponse({ data: { webPages: { value: [{ name: "标题", url: "https://x.cn", snippet: "短", summary: "长摘要" }] } } }),
  );
  const result = await run(webSearchTool(deps), { query: "q" });
  assert.deepEqual(result.details.results, [{ title: "标题", url: "https://x.cn", snippet: "长摘要" }]);
});

test("web_search：Serper —— X-API-KEY、organic", async () => {
  const { deps, calls } = await makeDeps({ webSearchKey: "sk", webSearchUrl: "https://google.serper.dev/search" }, () =>
    jsonResponse({ organic: [{ title: "T", link: "https://t.com", snippet: "S" }] }),
  );
  const result = await run(webSearchTool(deps), { query: "q", count: 3 });
  assert.equal((calls[0]?.init?.headers as Record<string, string>)["x-api-key"], "sk");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { q: "q", num: 3 });
  assert.equal(result.details.results[0].url, "https://t.com");
});

test("web_search：无结果、HTTP 错误、摘要截断", async () => {
  const keys = { webSearchKey: "k", webSearchUrl: "https://api.tavily.com/search" };
  const empty = await makeDeps(keys, () => jsonResponse({ results: [] }));
  const none = await run(webSearchTool(empty.deps), { query: "冷门" });
  assert.match(none.content[0].text, /没有搜到结果/);
  assert.deepEqual(none.details.results, []);

  const failing = await makeDeps(keys, () => new Response("quota exceeded", { status: 429 }));
  await assert.rejects(run(webSearchTool(failing.deps), { query: "x" }), /HTTP 429：quota exceeded/);

  const long = await makeDeps(keys, () => jsonResponse({ results: [{ title: "L", url: "https://l.com", content: "字".repeat(1000) }] }));
  const hit = (await run(webSearchTool(long.deps), { query: "x" })).details.results[0];
  assert.ok(hit.snippet.length <= 301);
});

test("web_search：已中止的 signal 直接抛错，不发请求", async () => {
  const { deps, calls } = await makeDeps({ webSearchKey: "k", webSearchUrl: "https://api.tavily.com/search" }, () => jsonResponse({}));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(webSearchTool(deps).execute("c", { query: "x" }, controller.signal, undefined));
  assert.equal(calls.length, 0);
});

/* ───────── web_fetch ───────── */

test("htmlToText：去脚本样式 / 标签，解实体，取 title", () => {
  const { title, text } = htmlToText(
    `<html><head><title>咖啡 &amp; 茶</title><style>p{}</style></head><body><script>alert(1)</script><h1>标题</h1><p>第一段&nbsp;内容</p><p>第二段</p></body></html>`,
  );
  assert.equal(title, "咖啡 & 茶");
  assert.ok(!text.includes("alert") && !text.includes("p{}"));
  assert.match(text, /标题\n+第一段 内容\n+第二段/);
});

test("web_fetch：读网页转文本，details 带结构化 results", async () => {
  const { deps, calls } = await makeDeps({}, () => new Response("<title>T</title><p>正文</p>", { headers: { "content-type": "text/html; charset=utf-8" } }));
  const result = await run(webFetchTool(deps), { url: "https://example.com/a" });
  assert.match(result.content[0].text, /# T\nhttps:\/\/example\.com\/a\n\n正文/);
  assert.equal(result.details.results[0].url, "https://example.com/a");
  assert.equal((calls[0]?.init as RequestInit).redirect, "manual");
});

test("web_fetch：内网地址、localhost、非 http 协议都不发请求", async () => {
  const { deps, calls } = await makeDeps({}, () => new Response("secret"));
  for (const url of ["http://127.0.0.1:30140/api/settings", "http://localhost/x", "http://169.254.169.254/", "file:///etc/passwd"]) {
    await assert.rejects(run(webFetchTool(deps), { url }), /内网|http/, url);
  }
  assert.equal(calls.length, 0);
});

test("web_fetch：域名解析到内网 → 拒绝（DNS 指向内网）", async () => {
  const { deps, calls } = await makeDeps({}, () => new Response("x"), async () => ["192.168.0.10"]);
  await assert.rejects(run(webFetchTool(deps), { url: "https://rebind.example.com" }), /内网/);
  assert.equal(calls.length, 0);
});

test("web_fetch：公网地址 302 到内网 → 在第二跳被拦；正常跳转放行", async () => {
  const bad = await makeDeps({}, (call) =>
    call.url.startsWith("https://example.com")
      ? new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } })
      : new Response("LEAK"),
  );
  await assert.rejects(run(webFetchTool(bad.deps), { url: "https://example.com/go" }), /内网/);
  assert.equal(bad.calls.length, 1, "内网那一跳不能真的发出去");

  const good = await makeDeps({}, (call) =>
    call.url.endsWith("/old")
      ? new Response(null, { status: 301, headers: { location: "/new" } })
      : new Response("到了", { headers: { "content-type": "text/plain" } }),
  );
  const result = await run(webFetchTool(good.deps), { url: "https://example.com/old" });
  assert.match(result.content[0].text, /https:\/\/example\.com\/new/);
});

test("web_fetch：重定向死循环在上限处停下", async () => {
  const { deps, calls } = await makeDeps({}, () => new Response(null, { status: 302, headers: { location: "https://example.com/loop" } }));
  await assert.rejects(run(webFetchTool(deps), { url: "https://example.com/loop" }), /重定向次数过多/);
  assert.equal(calls.length, 4);
});

test("web_fetch：二进制拒绝、HTTP 错误、超长截断并标注", async () => {
  const bin = await makeDeps({}, () => new Response("x", { headers: { "content-type": "image/png" } }));
  await assert.rejects(run(webFetchTool(bin.deps), { url: "https://example.com/a.png" }), /不是文本内容/);

  const missing = await makeDeps({}, () => new Response("nope", { status: 404 }));
  await assert.rejects(run(webFetchTool(missing.deps), { url: "https://example.com/x" }), /HTTP 404/);

  const big = await makeDeps({}, () => new Response("字".repeat(5000), { headers: { "content-type": "text/plain" } }));
  const result = await run(webFetchTool(big.deps), { url: "https://example.com/big", maxChars: 1000 });
  assert.equal(result.details.truncated, true);
  assert.equal(result.details.chars, 1000);
  assert.match(result.content[0].text, /内容已截断/);
});

/* ───────── 钉死 IP 的请求（防 DNS rebinding）───────── */

const startEcho = async (): Promise<{ port: number; close: () => Promise<void> }> => {
  const server = http.createServer((request, response) => {
    if (request.url === "/empty") {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`host=${request.headers.host} path=${request.url} ua=${request.headers["user-agent"] ?? ""}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

test("resolvePublicUrl：返回校验过的地址，assertPublicUrl 仍然只给 URL", async () => {
  const resolved = await resolvePublicUrl("https://example.com/a", async () => ["93.184.216.34"]);
  assert.equal(resolved.url.hostname, "example.com");
  assert.deepEqual(resolved.addresses, ["93.184.216.34"]);
  assert.equal((await assertPublicUrl("https://example.com/a", async () => ["93.184.216.34"])).hostname, "example.com");
});

test("requestPinned：连的是给定地址，不再解析 DNS；Host / 路径 / 头按 URL 来", async () => {
  const server = await startEcho();
  try {
    // 主机名在 DNS 里根本不存在：能拿到响应，说明连接走的是钉死的 127.0.0.1
    const response = await requestPinned(new URL(`http://pinned.invalid:${server.port}/x?y=1`), ["127.0.0.1"], {
      headers: { "user-agent": "pinned-test" },
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `host=pinned.invalid:${server.port} path=/x?y=1 ua=pinned-test`);

    // 无 body 的状态码不抛
    const empty = await requestPinned(new URL(`http://pinned.invalid:${server.port}/empty`), ["127.0.0.1"]);
    assert.equal(empty.status, 204);
    assert.equal(empty.body, null);
  } finally {
    await server.close();
  }
});

test("requestPinned：给定地址连不上就失败，不会退回 DNS 解析", async () => {
  // 192.0.2.1 是 TEST-NET-1，不可达；主机名换成能解析的也没用
  await assert.rejects(
    requestPinned(new URL("http://example.com/"), ["192.0.2.1"], { signal: AbortSignal.timeout(1500) }),
    (error: unknown) => error instanceof Error,
  );
});

test("web_fetch：不注入 fetch 时走钉死地址（生产路径），不会回落到全局 fetch", async () => {
  const projectDir = await mkdtemp(join(tmpdir(), "ff-web-pinned-"));
  const deps: ToolDeps = {
    projectDir,
    session: { projectDir, markRead: () => undefined, hasRead: () => false },
    bus: new SessionBus("t"),
    choices: new ChoiceRegistry(new SessionBus("t")),
    skills: { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] },
    // 只给 lookup：校验通过（TEST-NET-1 是公网地址），随后连接必然失败
    net: { lookup: async () => ["192.0.2.1"] },
  };
  const tool = webFetchTool(deps);
  await assert.rejects(tool.execute("c1", { url: "http://example.com/" }, AbortSignal.timeout(1500), undefined));
});

/* ───────── synth_voice ───────── */

const MP3_HEX = Buffer.from("ID3-fake-audio").toString("hex");
const TTS_KEYS = { ttsKey: "tts-SECRET", ttsUrl: "https://api.minimax.cn/v1/t2a_v2" };

test("synth_voice：MiniMax —— 请求体 / 鉴权，十六进制音频写进项目目录并发 project_changed", async () => {
  const { deps, calls, projectDir } = await makeDeps(TTS_KEYS, () => jsonResponse({ data: { audio: MP3_HEX }, base_resp: { status_code: 0 } }));
  const events: string[] = [];
  deps.bus.subscribe(({ event }) => events.push(event.type));

  const result = await run(synthVoiceTool(deps), { text: "你好，咖啡", path: "assets/voice-1.mp3", speed: 1.2 });
  const body = JSON.parse(String(calls[0]?.init?.body));
  assert.equal(body.text, "你好，咖啡");
  assert.equal(body.voice_setting.speed, 1.2);
  assert.equal(body.audio_setting.format, "mp3");
  assert.equal((calls[0]?.init?.headers as Record<string, string>).authorization, "Bearer tts-SECRET");
  assert.equal((await readFile(join(projectDir, "assets", "voice-1.mp3"))).toString(), "ID3-fake-audio");
  assert.deepEqual(result.details, { path: "assets/voice-1.mp3", bytes: 14, chars: 5, format: "mp3" });
  assert.ok(events.includes("project_changed"));
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.deepEqual(await readdir(join(projectDir, "assets")), ["voice-1.mp3"], "不留 .tmp");
});

test("synth_voice：参数校验 —— 空文本 / 超长 / 非 mp3 / 越界路径，都不发请求", async () => {
  const { deps, calls } = await makeDeps(TTS_KEYS, () => jsonResponse({}));
  const tool = synthVoiceTool(deps);
  await assert.rejects(run(tool, { text: "  ", path: "a.mp3" }), /不能为空/);
  await assert.rejects(run(tool, { text: "字".repeat(5001), path: "a.mp3" }), /太长/);
  await assert.rejects(run(tool, { text: "x", path: "a.wav" }), /\.mp3/);
  await assert.rejects(run(tool, { text: "x", path: "../outside.mp3" }), /项目目录|相对路径/);
  assert.equal(calls.length, 0);
});

test("synth_voice：没配置 / 不支持的服务商 / 服务端错误码 / 无音频 / HTTP 错误", async () => {
  const none = await makeDeps({}, () => jsonResponse({}));
  await assert.rejects(run(synthVoiceTool(none.deps), { text: "x", path: "a.mp3" }), /设置 › 密钥/);

  const other = await makeDeps({ ttsKey: "k", ttsUrl: "https://tts.tencentcloudapi.com" }, () => jsonResponse({}));
  await assert.rejects(run(synthVoiceTool(other.deps), { text: "x", path: "a.mp3" }), /暂不支持.*MiniMax/);
  assert.equal(other.calls.length, 0);

  const coded = await makeDeps(TTS_KEYS, () => jsonResponse({ base_resp: { status_code: 1004, status_msg: "鉴权失败" } }));
  await assert.rejects(run(synthVoiceTool(coded.deps), { text: "x", path: "a.mp3" }), /1004.*鉴权失败/);

  const empty = await makeDeps(TTS_KEYS, () => jsonResponse({ data: {}, base_resp: { status_code: 0 } }));
  await assert.rejects(run(synthVoiceTool(empty.deps), { text: "x", path: "a.mp3" }), /没有返回音频/);

  const http = await makeDeps(TTS_KEYS, () => new Response("rate limited", { status: 429 }));
  await assert.rejects(run(synthVoiceTool(http.deps), { text: "x", path: "a.mp3" }), /HTTP 429/);
  await assert.rejects(readFile(join(http.projectDir, "a.mp3")), "失败时不能留下半个文件");
});
