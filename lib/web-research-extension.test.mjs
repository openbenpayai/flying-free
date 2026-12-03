import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebResearchExtension } from "./web-research-extension.ts";

// The extension falls back to the user's app-keys.json when no environment
// variable names an endpoint, so point the agent dir at an empty folder: a
// machine with a real web-search key would otherwise run these tests against
// the live provider instead of the fixtures below.
const emptyAgentDir = mkdtempSync(join(tmpdir(), "flying-free-web-research-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = emptyAgentDir;
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(emptyAgentDir, { recursive: true, force: true });
});

/** Collect the tools the extension registers, so a test can call them directly. */
function tools() {
  const captured = new Map();
  createWebResearchExtension().factory({ registerTool: (def) => captured.set(def.name, def) });
  return captured;
}

/** A tiny search endpoint: records the request, replies with `reply`. */
async function withServer(reply, fn) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      seen.push({ headers: req.headers, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}/search`, seen);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const saved = { ...process.env };
function setEnv(patch) {
  for (const key of ["FLYING_FREE_SEARCH_URL", "FLYING_FREE_SEARCH_KEY", "FLYING_FREE_SEARCH_PROVIDER"]) delete process.env[key];
  Object.assign(process.env, patch);
}
test.afterEach(() => {
  process.env = { ...saved };
});

test("unconfigured search explains where to set the key", async () => {
  setEnv({});
  const result = await tools().get("web_search").execute("t", { query: "太阳" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /\.env\.local/);
});

test("a generic gateway gets {query,count} and its results array", async () => {
  await withServer({ results: [{ title: "太阳", url: "https://x/1", snippet: "等离子体" }] }, async (url, seen) => {
    setEnv({ FLYING_FREE_SEARCH_URL: url, FLYING_FREE_SEARCH_PROVIDER: "generic", FLYING_FREE_SEARCH_KEY: "k" });
    const result = await tools().get("web_search").execute("t", { query: "太阳", count: 3 });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /太阳/);
    assert.deepEqual(seen[0].body, { query: "太阳", count: 3 });
    assert.equal(seen[0].headers.authorization, "Bearer k");
  });
});

test("tavily gets max_results and a Bearer key, content maps to snippet", async () => {
  await withServer({ results: [{ title: "引力", url: "https://x/2", content: "把物质拉成球形" }] }, async (url, seen) => {
    setEnv({ FLYING_FREE_SEARCH_URL: url, FLYING_FREE_SEARCH_PROVIDER: "tavily", FLYING_FREE_SEARCH_KEY: "tvly-1" });
    const result = await tools().get("web_search").execute("t", { query: "引力", count: 4 });
    assert.match(result.content[0].text, /把物质拉成球形/);
    assert.equal(seen[0].body.max_results, 4);
    assert.equal(seen[0].body.count, undefined);
    assert.equal(seen[0].headers.authorization, "Bearer tvly-1");
  });
});

test("serper gets q/num and an X-API-KEY header, organic maps to results", async () => {
  await withServer({ organic: [{ title: "自转", link: "https://x/3", snippet: "一天不是二十四小时" }] }, async (url, seen) => {
    setEnv({ FLYING_FREE_SEARCH_URL: url, FLYING_FREE_SEARCH_PROVIDER: "serper", FLYING_FREE_SEARCH_KEY: "s-1" });
    const result = await tools().get("web_search").execute("t", { query: "自转", count: 2 });
    assert.match(result.content[0].text, /一天不是二十四小时/);
    assert.equal(seen[0].body.q, "自转");
    assert.equal(seen[0].body.num, 2);
    assert.equal(seen[0].headers["x-api-key"], "s-1");
  });
});

test("a provider that needs a key says so", async () => {
  setEnv({ FLYING_FREE_SEARCH_URL: "https://api.tavily.com/search", FLYING_FREE_SEARCH_PROVIDER: "tavily" });
  const result = await tools().get("web_search").execute("t", { query: "x" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /FLYING_FREE_SEARCH_KEY/);
});

test("web_fetch refuses a non-http url", async () => {
  const result = await tools().get("web_fetch").execute("t", { url: "file:///etc/passwd" });
  assert.equal(result.isError, true);
});
