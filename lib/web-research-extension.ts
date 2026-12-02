import { Type } from "typebox";
import { defineTool, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { readAppKeys } from "./app-keys.ts";

/**
 * Read-only web research tools for a studio project's research stage (改进 5).
 *
 * Two tools:
 * - web_search: queries a search gateway. Configure with FLYING_FREE_SEARCH_URL (a JSON
 *   endpoint expecting {query,count} and returning {results:[{title,url,snippet}]},
 *   which matches Tavily/Serper-shaped proxies) plus optional FLYING_FREE_SEARCH_KEY
 *   sent as a bearer token. Without a URL it reports that search is unconfigured
 *   rather than pretending to have results.
 * - web_fetch: GETs a URL and returns readable text (tags stripped), truncated.
 *
 * Fetch is allowed to any http(s) host; search only reaches the configured
 * gateway. Neither writes files, so research subagents stay read-only.
 */

export const WEB_RESEARCH_EXTENSION_NAME = "flying-free:web-research";

const MAX_FETCH_CHARS = 20_000;
const MAX_RESULTS = 10;
const FETCH_TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 15_000;

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type SearchProvider = "generic" | "tavily" | "serper" | "bocha";

/** Which request/response shape the configured endpoint speaks. */
function searchProvider(endpoint: string): SearchProvider {
  const forced = process.env.FLYING_FREE_SEARCH_PROVIDER?.trim().toLowerCase();
  if (forced === "tavily" || forced === "serper" || forced === "generic" || forced === "bocha") return forced;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    if (host.endsWith("tavily.com")) return "tavily";
    if (host.endsWith("serper.dev")) return "serper";
    // Bocha (博查): a domestic (China) web-search API that returns Bing-shaped results.
    if (host.endsWith("bocha.cn") || host.endsWith("bochaai.com")) return "bocha";
  } catch {
    // Not a URL: fall through to the generic shape.
  }
  return "generic";
}

const NOT_CONFIGURED =
  "联网检索未配置。在「设置 › 密钥 › 联网搜索」里填 API 密钥和地址即可（会话启动时读取），"
  + "或用环境变量 FLYING_FREE_SEARCH_URL / FLYING_FREE_SEARCH_KEY 写进 .env.local。"
  + "支持博查（https://api.bocha.cn/v1/web-search）、Tavily（https://api.tavily.com/search）、"
  + "Serper（https://google.serper.dev/search）"
  + "或自建网关（入参 {query,count}，返回 {results:[{title,url,snippet}]}）。";

/** The web-search endpoint + key: environment variables win, else the app-keys file. */
function resolveSearchConfig(): { endpoint?: string; key?: string } {
  const envEndpoint = process.env.FLYING_FREE_SEARCH_URL?.trim();
  const envKey = process.env.FLYING_FREE_SEARCH_KEY?.trim();
  if (envEndpoint) return { endpoint: envEndpoint, key: envKey };
  try {
    const keys = readAppKeys();
    return { endpoint: keys.webSearchUrl, key: keys.webSearchKey };
  } catch {
    return {};
  }
}

async function runSearch(query: string, count: number): Promise<{ results: SearchResult[] } | { error: string }> {
  const { endpoint, key } = resolveSearchConfig();
  if (!endpoint) return { error: NOT_CONFIGURED };

  const provider = searchProvider(endpoint);
  if (provider !== "generic" && !key) {
    return { error: `${provider} 需要 FLYING_FREE_SEARCH_KEY（API key）。` };
  }

  const limit = Math.min(count, MAX_RESULTS);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  let body: Record<string, unknown>;
  if (provider === "tavily") {
    headers.Authorization = `Bearer ${key}`;
    body = { query, max_results: limit, search_depth: "basic", include_answer: false };
  } else if (provider === "serper") {
    headers["X-API-KEY"] = String(key);
    body = { q: query, num: limit };
  } else if (provider === "bocha") {
    headers.Authorization = `Bearer ${key}`;
    body = { query, count: limit, summary: true, freshness: "noLimit" };
  } else {
    if (key) headers.Authorization = `Bearer ${key}`;
    body = { query, count: limit };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return { error: `搜索服务返回 HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ""}` };
    }
    const payload = (await res.json()) as Record<string, unknown>;
    // Each provider nests its hits differently; normalise to title/url/snippet.
    if (provider === "bocha") {
      const data = payload.data as Record<string, unknown> | undefined;
      const webPages = data?.webPages as Record<string, unknown> | undefined;
      const rows = Array.isArray(webPages?.value) ? webPages.value : [];
      if (!Array.isArray(webPages?.value)) {
        return { error: "博查返回格式不符（没有 data.webPages.value 数组）" };
      }
      const results: SearchResult[] = rows.slice(0, MAX_RESULTS).map((item) => {
        const entry = item as Record<string, unknown>;
        return {
          title: typeof entry.name === "string" ? entry.name : "",
          url: typeof entry.url === "string" ? entry.url : "",
          snippet: typeof entry.snippet === "string"
            ? entry.snippet
            : typeof entry.summary === "string" ? entry.summary : "",
        };
      });
      return { results };
    }
    const rows = provider === "serper"
      ? (Array.isArray(payload.organic) ? payload.organic : [])
      : (Array.isArray(payload.results) ? payload.results : []);
    if (!rows.length && !Array.isArray(payload.organic) && !Array.isArray(payload.results)) {
      return { error: "搜索服务返回格式不符（没有 results / organic 数组）" };
    }
    const results: SearchResult[] = rows.slice(0, MAX_RESULTS).map((item) => {
      const entry = item as Record<string, unknown>;
      const text = typeof entry.snippet === "string"
        ? entry.snippet
        : typeof entry.content === "string"
          ? entry.content
          : typeof entry.description === "string" ? entry.description : "";
      return {
        title: typeof entry.title === "string" ? entry.title : "",
        url: typeof entry.url === "string" ? entry.url : (typeof entry.link === "string" ? entry.link : ""),
        snippet: text,
      };
    });
    return { results };
  } catch (error) {
    return { error: `搜索失败: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

async function runFetch(url: string): Promise<{ text: string; url: string } | { error: string }> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { error: "无效的 URL" }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: "只支持 http(s) URL" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(parsed, {
      headers: { "User-Agent": "flying-free-research/1.0", Accept: "text/html,text/plain,*/*" },
      signal: controller.signal,
    });
    if (!res.ok) return { error: `抓取失败 HTTP ${res.status}` };
    const type = res.headers.get("content-type") ?? "";
    const raw = await res.text();
    const text = type.includes("html") ? stripHtml(raw) : raw.trim();
    return { text: text.slice(0, MAX_FETCH_CHARS), url: parsed.toString() };
  } catch (error) {
    return { error: `抓取失败: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

export function createWebResearchExtension(): InlineExtension {
  return {
    name: WEB_RESEARCH_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.registerTool(defineTool({
        name: "web_search",
        label: "Web Search",
        description: "Search the web for facts, numbers or sources during research. Returns titles, URLs and snippets. Read-only. Use it to ground a science/explainer script in verifiable facts.",
        promptSnippet: "Search the web for grounded facts and sources (read-only)",
        promptGuidelines: [
          "Use web_search to gather verifiable facts and cite the source URL.",
          "Do not invent data; if a search is unavailable, say so instead of guessing.",
        ],
        parameters: Type.Object({
          query: Type.String({ description: "Search query." }),
          count: Type.Optional(Type.Number({ description: "How many results (default 5, max 10)." })),
        }),
        async execute(_id, params) {
          const out = await runSearch(params.query, typeof params.count === "number" ? params.count : 5);
          if ("error" in out) {
            return { content: [{ type: "text", text: out.error }], details: undefined, isError: true };
          }
          if (!out.results.length) {
            return { content: [{ type: "text", text: "没有找到结果。" }], details: undefined };
          }
          const text = out.results
            .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
            .join("\n\n");
          return { content: [{ type: "text", text }], details: { results: out.results } };
        },
      }));

      pi.registerTool(defineTool({
        name: "web_fetch",
        label: "Web Fetch",
        description: "Fetch a URL and return its readable text (HTML tags stripped, truncated). Read-only. Use it to open a search result and confirm details.",
        promptSnippet: "Fetch a URL's readable text (read-only)",
        parameters: Type.Object({
          url: Type.String({ description: "http(s) URL to fetch." }),
        }),
        async execute(_id, params) {
          const out = await runFetch(params.url);
          if ("error" in out) {
            return { content: [{ type: "text", text: out.error }], details: undefined, isError: true };
          }
          return { content: [{ type: "text", text: out.text }], details: { url: out.url } };
        },
      }));
    },
  };
}
