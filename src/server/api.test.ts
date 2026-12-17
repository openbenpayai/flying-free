/**
 * 创作台数据面（`/api/bootstrap` · `/api/projects/*` · `/api/settings/*` · `/api/fs/dirs`）的 HTTP 集成测试。
 * 真起 HTTP，项目目录是临时目录里的真文件。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { FileCredentialStore } from "../agent/models.ts";
import type { SkillIndex, TemplateInfo } from "../agent/skills/index.ts";
import { defaultVideoFile } from "../artifacts.ts";
import { ExportError } from "../render/export.ts";
import { createApp } from "./app.ts";
import { SessionRegistry } from "./registry.ts";

interface Harness {
  base: string;
  workCwd: string;
  projectsRoot: string;
  settingsFile: string;
  appKeysFile: string;
  keysFile: string;
  faux: ReturnType<typeof fauxProvider>;
  registry: SessionRegistry;
  close: () => Promise<void>;
}

/** 带模板库的技能索引：一个合法模板 + 一个画幅写错的（bootstrap 应把它滤掉）。 */
const templateSkills = (): SkillIndex => {
  const templates: TemplateInfo[] = [
    {
      id: "event-invite",
      title: "活动邀请卡",
      summary: "时间地点加报名入口",
      category: "活动",
      icon: "image",
      prompt: "做一张活动邀请页",
      canvas: "1:1",
      durationMs: 5000,
      length: "short",
      domain: "life",
      format: "poster",
      tags: [],
    },
    {
      id: "broken-canvas",
      title: "画幅写错的模板",
      summary: "不该出现在首屏",
      category: "测试",
      icon: "spark",
      prompt: "p",
      canvas: "21:9",
      length: "short",
      format: "explainer",
      tags: [],
    },
  ];
  const skill = { name: "event-invite", description: "做活动邀请页时读我", body: "正文", hash: "h", meta: {} };
  return {
    dir: "",
    list: () => [skill],
    get: (name) => (name === "event-invite" ? skill : undefined),
    renderIndex: () => "",
    templates: () => templates,
  };
};

const startHarness = async (
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0] = [],
  options: { withFaux?: boolean; exportVideo?: Parameters<typeof createApp>[0]["exportVideo"]; skills?: SkillIndex } = {},
): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), "ff-api-"));
  const workCwd = join(root, "work");
  const projectsRoot = join(root, "projects");
  const settingsFile = join(root, "settings.json");
  const appKeysFile = join(root, "app-keys.json");
  const keysFile = join(root, "keys.json");
  await mkdir(workCwd, { recursive: true });
  await mkdir(projectsRoot, { recursive: true });

  const faux = fauxProvider();
  const models = createModels();
  // 端点测试要的是"只有用户端点"的 registry：faux 只给会话类用例
  if (options.withFaux !== false) models.setProvider(faux.provider);
  faux.setResponses(responses);
  const registry = new SessionRegistry({ idleMs: 60_000, sweepMs: 60_000 });
  const skills = options.skills ?? { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] };
  const app = createApp({
    registry,
    models,
    skills,
    projectsRoot,
    settingsFile,
    appKeysFile,
    keysFile,
    credentials: new FileCredentialStore(keysFile),
    resolveModel: async () => faux.getModel(),
    webDist: null,
    ...(options.exportVideo === undefined ? {} : { exportVideo: options.exportVideo }),
  });
  const { serve } = await import("@hono/node-server");
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    workCwd,
    projectsRoot,
    settingsFile,
    appKeysFile,
    keysFile,
    faux,
    registry,
    close: async () => {
      await registry.closeAll();
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const call = async (
  base: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${base}${path}`, {
    ...(init.method === undefined ? {} : { method: init.method }),
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
};

test("没选工作目录时：bootstrap 给空项目列表，项目接口 400", async () => {
  const h = await startHarness();
  try {
    const boot = await call(h.base, "/api/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.body.settings.workCwd, null);
    assert.deepEqual(boot.body.projects, []);
    assert.equal(boot.body.project, null);

    const projects = await call(h.base, "/api/projects");
    assert.equal(projects.status, 400);
    assert.match(projects.body.error, /工作目录/);
  } finally {
    await h.close();
  }
});

test("bootstrap 带导出依赖自检：render.ok 是布尔，missing 里每项有名字与安装提示", async () => {
  const h = await startHarness();
  try {
    const boot = await call(h.base, "/api/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(typeof boot.body.render.ok, "boolean");
    assert.ok(Array.isArray(boot.body.render.missing));
    for (const item of boot.body.render.missing as { name: string; hint: string }[]) {
      assert.ok(["ffmpeg", "ffprobe", "chrome"].includes(item.name), item.name);
      assert.equal(typeof item.hint, "string");
      assert.ok(item.hint.length > 0);
    }
    // 自检结果与本机一致：ok 为真时 missing 必为空
    assert.equal(boot.body.render.ok, boot.body.render.missing.length === 0);
  } finally {
    await h.close();
  }
});

test("选工作目录 → 建项目 → bootstrap 给出当前项目快照", async () => {
  const h = await startHarness();
  try {
    const patch = await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.workCwd, h.workCwd);

    const created = await call(h.base, "/api/projects", { method: "POST", body: {} });
    assert.equal(created.status, 201);
    assert.match(created.body.id, /^flying-free-\d{8}-\d{6}-\d{4}$/);
    const projectId = created.body.id as string;

    // agent 侧产物：直接写在项目目录里
    const dir = join(h.workCwd, projectId);
    await writeFile(join(dir, "page.html"), "<!doctype html><title>首页</title>", "utf8");
    await writeFile(
      join(dir, "research.json"),
      JSON.stringify({ lanes: [{ id: "l1", title: "竞品", facts: [{ claim: "首屏放价格" }] }] }),
      "utf8",
    );
    await writeFile(join(dir, "drafts.json"), JSON.stringify({ versions: [{ id: "a", name: "暖调" }] }), "utf8");

    const boot = await call(h.base, "/api/bootstrap");
    assert.equal(boot.body.settings.projectId, projectId);
    assert.equal(boot.body.projects.length, 1);
    assert.equal(boot.body.project.project.id, projectId);
    assert.equal(boot.body.project.page, "page.html");
    assert.equal(boot.body.project.workflow.stage, "revise");
    assert.equal(boot.body.project.research.lanes.length, 1);
    assert.equal(boot.body.project.drafts.versions.length, 1);
    assert.ok(boot.body.project.files.some((file: { path: string }) => file.path === "page.html"));

    // 选稿写回
    const selected = await call(h.base, `/api/projects/${projectId}/drafts/select`, {
      method: "POST",
      body: { selected: "a" },
    });
    assert.equal(selected.status, 200);
    assert.equal(selected.body.drafts.selected, "a");
    const onDisk = JSON.parse(await readFile(join(dir, "drafts.json"), "utf8")) as { selected?: string };
    assert.equal(onDisk.selected, "a");
  } finally {
    await h.close();
  }
});

test("项目内文件：文本内容可读，raw 能给 iframe 用，越界被拒", async () => {
  const h = await startHarness();
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
    const dir = join(h.workCwd, projectId);
    await writeFile(join(dir, "page.html"), "<!doctype html><h1>hi</h1>", "utf8");
    await writeFile(join(dir, "notes.txt"), "第一行", "utf8");
    await mkdir(join(h.workCwd, "outside"), { recursive: true });
    await writeFile(join(h.workCwd, "outside", "secret.txt"), "别读我", "utf8");

    const text = await call(h.base, `/api/projects/${projectId}/files/content?path=notes.txt`);
    assert.equal(text.status, 200);
    assert.equal(text.body.content, "第一行");

    const raw = await fetch(`${h.base}/api/projects/${projectId}/raw/page.html`);
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await raw.text(), /<h1>hi<\/h1>/);

    const download = await fetch(`${h.base}/api/projects/${projectId}/raw/page.html?download=1`);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);

    // 按意图命名的中文成片：快照给真实文件名，raw 路径经 URL 编码也能取到
    await writeFile(join(dir, "年度报告.mp4"), "fake-mp4");
    assert.equal((await call(h.base, `/api/projects/${projectId}`)).body.video, "年度报告.mp4");
    const videoRaw = await fetch(`${h.base}/api/projects/${projectId}/raw/${encodeURIComponent("年度报告.mp4")}`);
    assert.equal(videoRaw.status, 200);
    assert.match(videoRaw.headers.get("content-type") ?? "", /video\/mp4/);

    const escaped = await call(h.base, `/api/projects/${projectId}/files/content?path=${encodeURIComponent("../outside/secret.txt")}`);
    assert.equal(escaped.status, 400);
    assert.match(escaped.body.error, /越出项目目录/);

    const escapedRaw = await fetch(`${h.base}/api/projects/${projectId}/raw/..%2F..%2Fetc%2Fpasswd`);
    assert.equal(escapedRaw.status, 400);

    const binary = await call(h.base, `/api/projects/${projectId}/files/content?path=nope.bin`);
    assert.equal(binary.status, 404);
  } finally {
    await h.close();
  }
});

test("项目重命名与归档；非法项目 id 400，不存在的项目 404", async () => {
  const h = await startHarness();
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;

    const renamed = await call(h.base, `/api/projects/${projectId}`, { method: "PATCH", body: { title: " 咖啡上市页 " } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.title, "咖啡上市页");

    const listed = await call(h.base, "/api/projects");
    assert.equal(listed.body.projects[0].title, "咖啡上市页");

    await call(h.base, `/api/projects/${projectId}`, { method: "PATCH", body: { archived: true } });
    assert.equal((await call(h.base, "/api/projects")).body.projects.length, 0);
    assert.equal((await call(h.base, "/api/projects?archived=1")).body.projects.length, 1);

    assert.equal((await call(h.base, "/api/projects/..%2Fetc")).status, 400);
    assert.equal((await call(h.base, "/api/projects/p-nope")).status, 404);
  } finally {
    await h.close();
  }
});

test("模板：bootstrap 给出模板库（画幅写错的滤掉）；建项目带 template / canvas 写进元信息；不存在的模板与非法画幅 400", async () => {
  const h = await startHarness([], { skills: templateSkills() });
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });

    const boot = await call(h.base, "/api/bootstrap");
    assert.equal(boot.status, 200);
    assert.deepEqual(
      boot.body.templates.map((item: { id: string }) => item.id),
      ["event-invite"],
      "画幅不合法的模板不进首屏模板库",
    );

    const created = await call(h.base, "/api/projects", {
      method: "POST",
      body: { title: "市集邀请", template: "event-invite", canvas: "1:1" },
    });
    assert.equal(created.status, 201);
    const projectId = created.body.id as string;
    const metaFile = join(h.workCwd, projectId, ".project.json");
    const meta = JSON.parse(await readFile(metaFile, "utf8")) as Record<string, unknown>;
    assert.equal(meta.template, "event-invite");
    assert.equal(meta.canvas, "1:1");

    const snapshot = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(snapshot.body.project.template, "event-invite");
    assert.equal(snapshot.body.project.canvas, "1:1");
    assert.equal((await call(h.base, "/api/projects")).body.projects[0].canvas, "1:1");

    const unknown = await call(h.base, "/api/projects", { method: "POST", body: { template: "nope" } });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error, /没有这个模板/);
    const badCanvas = await call(h.base, "/api/projects", { method: "POST", body: { canvas: "21:9" } });
    assert.equal(badCanvas.status, 400);
    assert.match(badCanvas.body.error, /不支持的画幅/);

    // 手改坏的元信息不该把画幅带歪
    await writeFile(metaFile, JSON.stringify({ ...meta, canvas: "21:9" }), "utf8");
    const after = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(after.body.project.canvas, undefined);
    assert.equal(after.body.project.template, "event-invite");
  } finally {
    await h.close();
  }
});

test("密钥：TTS / 搜索密钥合并写入、空串清除，只回末四位", async () => {
  const h = await startHarness();
  try {
    const tts = await call(h.base, "/api/settings/keys", {
      method: "PUT",
      body: { ttsKey: "sk-tts-9999", ttsUrl: "https://tts.example/v1" },
    });
    assert.equal(tts.status, 200);
    assert.deepEqual(tts.body.ttsKey, { set: true, hint: "9999" });
    assert.equal(tts.body.ttsUrl, "https://tts.example/v1");
    assert.deepEqual(tts.body.webSearchKey, { set: false });

    const keepKey = await call(h.base, "/api/settings/keys", { method: "PUT", body: { webSearchUrl: "https://search.example" } });
    assert.deepEqual(keepKey.body.ttsKey, { set: true, hint: "9999" }, "只改一个字段不能把另一个抹掉");
    assert.equal(keepKey.body.webSearchUrl, "https://search.example");

    const cleared = await call(h.base, "/api/settings/keys", { method: "PUT", body: { ttsKey: "" } });
    assert.deepEqual(cleared.body.ttsKey, { set: false });
    assert.equal(cleared.body.ttsUrl, "https://tts.example/v1");

    const reread = await call(h.base, "/api/settings/keys");
    assert.deepEqual(reread.body.ttsKey, { set: false });
  } finally {
    await h.close();
  }
});

test("LLM 端点：增 / 改 / 删，密钥只进 keys.json，一个端点多个模型随端点出现与消失", async () => {
  const h = await startHarness([], { withFaux: false });
  // 掩码只给末四位：按真实密钥算，不写死
  const apiKey = "sk-custom-4321";
  const hint = apiKey.length > 4 ? apiKey.slice(-4) : "····";
  try {
    assert.deepEqual((await call(h.base, "/api/endpoints")).body.endpoints, []);
    assert.deepEqual((await call(h.base, "/api/models")).body.models, [], "没配端点就没有模型");

    const created = await call(h.base, "/api/endpoints", {
      method: "POST",
      body: {
        name: "DeepSeek",
        protocol: "openai-completions",
        baseUrl: "https://llm.example/v1",
        models: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner", name: "深度推理" }],
        apiKey,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.endpoint.id, "deepseek");
    assert.equal(created.body.endpoint.name, "DeepSeek");
    assert.equal(created.body.endpoint.protocol, "openai-completions");
    assert.deepEqual(created.body.endpoint.models, [{ id: "deepseek-chat" }, { id: "deepseek-reasoner", name: "深度推理" }]);
    assert.deepEqual(created.body.endpoint.key, { set: true, hint });
    assert.equal(JSON.stringify(created.body).includes(apiKey), false, "密钥不回传");
    assert.equal((await readFile(h.settingsFile, "utf8")).includes(apiKey), false, "密钥不进 settings.json");

    const keys = JSON.parse(await readFile(h.keysFile, "utf8")) as Record<string, { key?: string }>;
    assert.equal(keys.deepseek?.key, apiKey);

    // 模型随端点出现：一个端点下的多个模型都在目录里
    const models = (await call(h.base, "/api/models")).body.models as { provider: string; id: string; name: string }[];
    assert.deepEqual(
      models.map((model) => `${model.provider}/${model.id}`),
      ["deepseek/deepseek-chat", "deepseek/deepseek-reasoner"],
    );
    assert.equal(models[1]?.name, "深度推理");

    // 同名再加一个：id 自动加后缀；旧版单模型请求体仍兼容
    const second = await call(h.base, "/api/endpoints", {
      method: "POST",
      body: { name: "DeepSeek", baseUrl: "https://other.example/v1", modelId: "m2" },
    });
    assert.equal(second.body.endpoint.id, "deepseek-2");
    assert.equal(second.body.endpoint.protocol, "openai-completions", "未给协议默认 Chat Completions");
    assert.deepEqual(second.body.endpoint.models, [{ id: "m2" }]);
    assert.deepEqual(second.body.endpoint.key, { set: false }, "不给密钥就是 keyless");

    // 没名字时端点 id 取地址主机名
    const hostNamed = await call(h.base, "/api/endpoints", {
      method: "POST",
      body: { baseUrl: "https://gateway.example/v1", models: [{ id: "x" }] },
    });
    assert.equal(hostNamed.body.endpoint.id, "gateway-example");
    await call(h.base, "/api/endpoints/gateway-example", { method: "DELETE" });

    // 改端点：不给 apiKey 保留原密钥；换协议 + 改模型 + Anthropic 地址去掉误填的 /v1
    const updated = await call(h.base, "/api/endpoints/deepseek", {
      method: "PUT",
      body: {
        protocol: "anthropic-messages",
        baseUrl: "https://api.anthropic.com/v1/",
        models: [{ id: "claude-sonnet-4-5" }, { id: "claude-opus-4-1", name: "Opus" }],
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.endpoint.protocol, "anthropic-messages");
    assert.equal(updated.body.endpoint.baseUrl, "https://api.anthropic.com");
    assert.deepEqual(
      updated.body.endpoint.models.map((model: { id: string }) => model.id),
      ["claude-sonnet-4-5", "claude-opus-4-1"],
    );
    assert.deepEqual(updated.body.endpoint.key, { set: true, hint }, "改配置不动密钥");
    assert.equal(updated.body.endpoint.contextWindow, 128_000, "没给的数值走默认");

    // 非法地址 / 空模型 / 未知协议被拒
    assert.equal(
      (await call(h.base, "/api/endpoints/deepseek", {
        method: "PUT",
        body: { baseUrl: "ftp://x", models: [{ id: "m" }] },
      })).status,
      400,
    );
    assert.equal(
      (await call(h.base, "/api/endpoints/deepseek", { method: "PUT", body: { baseUrl: "https://x", models: [] } })).status,
      400,
    );
    assert.equal(
      (await call(h.base, "/api/endpoints/deepseek", { method: "PUT", body: { baseUrl: "https://x", modelId: "" } })).status,
      400,
    );
    assert.equal(
      (await call(h.base, "/api/endpoints/deepseek", {
        method: "PUT",
        body: { baseUrl: "https://x", protocol: "grpc", models: [{ id: "m" }] },
      })).status,
      400,
    );
    assert.equal(
      (await call(h.base, "/api/endpoints/nope", { method: "PUT", body: { baseUrl: "https://x", models: [{ id: "m" }] } })).status,
      404,
    );

    // 默认模型指向被删的端点时一并清空
    await call(h.base, "/api/settings", { method: "PATCH", body: { defaultModel: { provider: "deepseek", model: "claude-opus-4-1" } } });
    const removed = await call(h.base, "/api/endpoints/deepseek", { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.endpoints.length, 1);
    assert.equal(removed.body.defaultModel, null);

    const keysAfter = JSON.parse(await readFile(h.keysFile, "utf8")) as Record<string, { key?: string }>;
    assert.equal(keysAfter.deepseek, undefined, "删端点连密钥一起清");
    assert.deepEqual(
      (await call(h.base, "/api/models")).body.models.map((model: { provider: string; id: string }) => `${model.provider}/${model.id}`),
      ["deepseek-2/m2"],
    );
  } finally {
    await h.close();
  }
});

test("探测模型列表：按协议带鉴权头、支持复用已存密钥、上游错误 502 且不回显密钥", async () => {
  const requests: { url: string; headers: Headers }[] = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? "", headers: new Headers(req.headers as Record<string, string>) });
    if (req.headers["x-api-key"] === "bad-key" || req.headers.authorization === "Bearer bad-key") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid key bad-key" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: [
          {
            id: "chat-only",
            display_name: "Chat Only",
            context_window: 128_000,
            reasoning: true,
            native_endpoints: ["/v1/chat/completions"],
          },
          { id: "responses-only", native_endpoints: ["/v1/responses"] },
          { id: "messages-only", native_endpoints: ["/v1/messages"] },
          { id: "all", native_endpoints: ["/v1/chat/completions", "/v1/responses", "/v1/messages"] },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const upstream = `http://127.0.0.1:${port}`;
  const h = await startHarness([], { withFaux: false });
  try {
    // OpenAI 兼容：GET {baseUrl}/models + Bearer；按协议过滤 native_endpoints
    const chat = await call(h.base, "/api/endpoints/probe", {
      method: "POST",
      body: { baseUrl: `${upstream}/v1`, protocol: "openai-completions", apiKey: "sk-probe-secret" },
    });
    assert.equal(chat.status, 200);
    assert.deepEqual(
      chat.body.models.map((model: { id: string }) => model.id),
      ["all", "chat-only"],
    );
    const chatOnly = chat.body.models.find((model: { id: string }) => model.id === "chat-only");
    assert.equal(chatOnly.name, "Chat Only");
    assert.equal(chatOnly.contextWindow, 128_000);
    assert.equal(chatOnly.reasoning, true);
    assert.equal(requests.at(-1)?.url, "/v1/models");
    assert.equal(requests.at(-1)?.headers.get("authorization"), "Bearer sk-probe-secret");

    // OpenAI Responses：过滤出支持 /responses 的
    const responses = await call(h.base, "/api/endpoints/probe", {
      method: "POST",
      body: { baseUrl: `${upstream}/v1`, protocol: "openai-responses", apiKey: "sk-probe-secret" },
    });
    assert.deepEqual(
      responses.body.models.map((model: { id: string }) => model.id),
      ["all", "responses-only"],
    );

    // Anthropic Messages：baseUrl 是根（误填 /v1 也能兼容），走 x-api-key + anthropic-version，探测 /v1/models
    const anthropic = await call(h.base, "/api/endpoints/probe", {
      method: "POST",
      body: { baseUrl: `${upstream}/v1/`, protocol: "anthropic-messages", apiKey: "sk-ant-secret" },
    });
    assert.equal(anthropic.status, 200);
    assert.deepEqual(
      anthropic.body.models.map((model: { id: string }) => model.id),
      ["all", "messages-only"],
    );
    assert.equal(requests.at(-1)?.url, "/v1/models");
    assert.equal(requests.at(-1)?.headers.get("x-api-key"), "sk-ant-secret");
    assert.equal(requests.at(-1)?.headers.get("anthropic-version"), "2023-06-01");
    assert.equal(requests.at(-1)?.headers.get("authorization"), null);

    // 编辑已有端点：apiKey 省略 → 用 keys.json 里已存的密钥
    await call(h.base, "/api/endpoints", {
      method: "POST",
      body: { name: "Stored", baseUrl: `${upstream}/v1`, models: [{ id: "chat-only" }], apiKey: "sk-stored-key" },
    });
    const reused = await call(h.base, "/api/endpoints/probe", {
      method: "POST",
      body: { baseUrl: `${upstream}/v1`, protocol: "openai-completions", endpointId: "stored" },
    });
    assert.equal(reused.status, 200);
    assert.equal(requests.at(-1)?.headers.get("authorization"), "Bearer sk-stored-key");

    // 上游 401：502 + 可读原因，且错误里不能回显密钥
    const failed = await call(h.base, "/api/endpoints/probe", {
      method: "POST",
      body: { baseUrl: `${upstream}/v1`, protocol: "openai-completions", apiKey: "bad-key" },
    });
    assert.equal(failed.status, 502);
    assert.match(failed.body.error, /HTTP 401/);
    assert.match(failed.body.error, /invalid key \*\*\*/);
    assert.equal(JSON.stringify(failed.body).includes("bad-key"), false);
  } finally {
    await h.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("目录浏览与新建目录", async () => {
  const h = await startHarness();
  try {
    await mkdir(join(h.workCwd, "child"), { recursive: true });

    const listing = await call(h.base, `/api/fs/dirs?path=${encodeURIComponent(h.workCwd)}`);
    assert.equal(listing.status, 200);
    assert.equal(listing.body.path, h.workCwd);
    assert.deepEqual(listing.body.dirs.map((dir: { name: string }) => dir.name), ["child"]);

    const created = await call(h.base, "/api/fs/dirs", { method: "POST", body: { path: h.workCwd, name: "新目录" } });
    assert.equal(created.status, 201);
    assert.equal(created.body.path, join(h.workCwd, "新目录"));

    assert.equal((await call(h.base, "/api/fs/dirs", { method: "POST", body: { path: h.workCwd, name: "新目录" } })).status, 409);
    assert.equal((await call(h.base, "/api/fs/dirs", { method: "POST", body: { path: h.workCwd, name: "../x" } })).status, 400);
    assert.equal((await call(h.base, "/api/fs/dirs?path=/definitely/not/here")).status, 404);
  } finally {
    await h.close();
  }
});

test("旧版 customEndpoint：启动时迁移成端点，密钥沿用 keys.json 里的旧条目", async () => {
  const h = await startHarness([], { withFaux: false });
  try {
    await writeFile(
      h.settingsFile,
      JSON.stringify({ customEndpoint: { baseUrl: "https://legacy.example/v1", modelId: "legacy-model" } }),
      "utf8",
    );
    await writeFile(h.keysFile, JSON.stringify({ custom: { type: "api_key", key: "sk-legacy-abcd" } }), "utf8");

    const listed = await call(h.base, "/api/endpoints");
    assert.equal(listed.body.endpoints.length, 1);
    assert.equal(listed.body.endpoints[0].id, "custom");
    assert.deepEqual(listed.body.endpoints[0].key, { set: true, hint: "abcd" });
    assert.deepEqual(
      (await call(h.base, "/api/models")).body.models.map((model: { provider: string; id: string }) => `${model.provider}/${model.id}`),
      ["custom/legacy-model"],
    );
  } finally {
    await h.close();
  }
});

test("会话绑项目：建会话写进项目目录；write_file 发 project_changed；停用的工具不出现在声明里", async () => {
  const h = await startHarness([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "page.html", content: "<!doctype html><title>x</title>" })]),
    fauxAssistantMessage("写好了"),
  ]);
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
    await call(h.base, "/api/settings", { method: "PATCH", body: { disabledTools: ["read_skill"] } });

    const created = await call(h.base, "/api/sessions", { method: "POST", body: {} });
    assert.equal(created.status, 200);
    assert.equal(created.body.projectId, projectId);
    assert.equal(created.body.projectDir, join(h.workCwd, projectId));

    const snapshot = await call(h.base, `/api/sessions/${created.body.id}`);
    assert.equal(snapshot.body.projectId, projectId);

    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/sessions/${created.body.id}/events`, { signal: controller.signal });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string, timeoutMs = 4000): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return true;
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), 200)),
        ]);
        if (value) buffer += decoder.decode(value, { stream: true });
        if (done && !buffer.includes(needle)) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return buffer.includes(needle);
    };

    assert.ok(await readUntil("event: open"));
    await call(h.base, `/api/sessions/${created.body.id}/messages`, { method: "POST", body: { text: "做一页" } });
    assert.ok(await readUntil('"project_changed"'), `应该收到 project_changed，实际缓冲：${buffer.slice(-400)}`);
    assert.ok(await readUntil('"run_end"'));
    controller.abort();

    const page = await readFile(join(h.workCwd, projectId, "page.html"), "utf8");
    assert.match(page, /<title>x<\/title>/);

    // 项目快照能立刻看到产物
    const project = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(project.body.page, "page.html");
  } finally {
    await h.close();
  }
});

test("设置 › 最大回合数：默认 60；PATCH 校验范围，改完立即作用到已开会话", async () => {
  const h = await startHarness([
    fauxAssistantMessage([fauxToolCall("list_dir", { path: "." })]),
    fauxAssistantMessage([fauxToolCall("list_dir", { path: "." })]),
  ]);
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    assert.equal((await call(h.base, "/api/settings")).body.maxTurns, 60);

    for (const bad of [0, 501, 1.5, "80"]) {
      const rejected = await call(h.base, "/api/settings", { method: "PATCH", body: { maxTurns: bad } });
      assert.equal(rejected.status, 400, `非法值 ${String(bad)} 应被拒`);
    }
    assert.equal((await call(h.base, "/api/settings")).body.maxTurns, 60, "非法值不落盘");

    // 先用默认上限开会话，再改设置：新上限要立刻作用到这条已开的会话
    const created = await call(h.base, "/api/sessions", { method: "POST", body: {} });
    const id = created.body.id as string;
    const saved = await call(h.base, "/api/settings", { method: "PATCH", body: { maxTurns: 2 } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.maxTurns, 2);
    assert.equal((await call(h.base, "/api/settings")).body.maxTurns, 2);

    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/sessions/${id}/events`, { signal: controller.signal });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string, timeoutMs = 4000): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return true;
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), 200)),
        ]);
        if (value) buffer += decoder.decode(value, { stream: true });
        if (done && !buffer.includes(needle)) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return buffer.includes(needle);
    };

    assert.ok(await readUntil("event: open"));
    await call(h.base, `/api/sessions/${id}/messages`, { method: "POST", body: { text: "列目录" } });
    assert.ok(await readUntil("超过 2 轮，本次运行结束"), `提示要带当前配置的轮数，实际缓冲：${buffer.slice(-400)}`);
    assert.ok(await readUntil("可在 设置 › 常规 › 运行 中调整「单次运行最大回合数」"), `提示要告诉用户去哪改，实际缓冲：${buffer.slice(-400)}`);
    assert.ok(await readUntil('"run_end"'));
    controller.abort();
  } finally {
    await h.close();
  }
});

/* ───────── 接回历史（resume）───────── */

test("接回历史：刷新页面 / 服务重启后 resume 接回磁盘上最近一次有对话的会话，空壳会话跳过", async () => {
  const h = await startHarness([fauxAssistantMessage("好的")]);
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;

    const created = await call(h.base, "/api/sessions", { method: "POST", body: {} });
    assert.equal(created.body.resumed, false, "不带 resume 就是新建");
    const sessionId = created.body.id as string;
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "做一页咖啡上市页" } });
    await waitIdle(h.base, sessionId);

    // 再白建一个空壳（刷新页面的老行为留下的那种）：只有 system / note，更新时间更晚
    const shell = (await call(h.base, "/api/sessions", { method: "POST", body: {} })).body.id as string;
    assert.notEqual(shell, sessionId);
    const shellText = JSON.stringify((await call(h.base, `/api/sessions/${shell}`)).body.messages);
    assert.ok(!shellText.includes("做一页咖啡上市页"));

    // 服务重启：内存里的会话全没了
    await h.registry.closeAll();
    assert.equal((await call(h.base, `/api/sessions/${sessionId}`)).status, 404);

    const resumed = await call(h.base, "/api/sessions", { method: "POST", body: { resume: true } });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.id, sessionId, "接回的是有对话的那个，不是更晚的空壳");
    assert.equal(resumed.body.resumed, true);

    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    assert.equal(snapshot.status, 200);
    assert.match(JSON.stringify(snapshot.body.messages), /做一页咖啡上市页/, "历史从 JSONL 回到了 transcript");
    assert.equal(snapshot.body.projectId, projectId);
  } finally {
    await h.close();
  }
});

test("接回历史：内存里还开着的会话原样给回，状态机不重复挂（不会多落 note）", async () => {
  const h = await startHarness([fauxAssistantMessage("好的")]);
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    await call(h.base, "/api/projects", { method: "POST", body: {} });
    const sessionId = (await call(h.base, "/api/sessions", { method: "POST", body: {} })).body.id as string;
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "做一页" } });
    await waitIdle(h.base, sessionId);

    const before = (await call(h.base, `/api/sessions/${sessionId}`)).body.messages as unknown[];
    const again = await call(h.base, "/api/sessions", { method: "POST", body: { resume: true } });
    assert.equal(again.body.id, sessionId);
    assert.equal(again.body.resumed, true);

    const after = (await call(h.base, `/api/sessions/${sessionId}`)).body.messages as unknown[];
    assert.equal(after.length, before.length, "重复接回不能再往 transcript 里追加 system / note");
  } finally {
    await h.close();
  }
});

test("接回历史：没有任何对话时沿用已有的空会话；换项目不会接回别的项目的会话", async () => {
  const h = await startHarness();
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const first = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
    const second = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;

    const a = (await call(h.base, "/api/sessions", { method: "POST", body: { projectId: first } })).body.id as string;
    // 项目一个对话都没有：resume 沿用前端记住的那个（属于本项目），而不是每次都新建一个空壳
    const again = await call(h.base, "/api/sessions", { method: "POST", body: { projectId: first, sessionId: a, resume: true } });
    assert.equal(again.body.id, a);
    assert.equal(again.body.resumed, true);

    // 别的项目的会话：不接（当成不存在），按本项目新建
    const other = await call(h.base, "/api/sessions", { method: "POST", body: { projectId: second, sessionId: a, resume: true } });
    assert.equal(other.status, 200);
    assert.notEqual(other.body.id, a);
    assert.equal(other.body.projectId, second);

    // 只给 sessionId（不带 resume）且不属于本项目 → 404；id 不合法 → 400
    assert.equal((await call(h.base, "/api/sessions", { method: "POST", body: { projectId: second, sessionId: a } })).status, 404);
    assert.equal((await call(h.base, "/api/sessions", { method: "POST", body: { sessionId: "../../etc/passwd" } })).status, 400);
  } finally {
    await h.close();
  }
});

/* ───────── 阶段状态机：/actions ───────── */

const waitIdle = async (base: string, sessionId: string): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const snapshot = await call(base, `/api/sessions/${sessionId}`);
    if (snapshot.body.running === false) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("会话一直没有空闲");
};

const startProjectSession = async (h: Harness) => {
  await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
  const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
  const created = await call(h.base, "/api/sessions", { method: "POST", body: {} });
  return { projectId, sessionId: created.body.id as string, projectDir: join(h.workCwd, projectId) };
};

const stageOf = async (h: Harness, projectId: string): Promise<string> =>
  (await call(h.base, `/api/projects/${projectId}`)).body.workflow.stage;

test("阶段：建会话后状态机落盘到 .ff/state，.ff 不出现在文件树；动作 confirm_brief → directions", async () => {
  const h = await startHarness([fauxAssistantMessage("这是三个方向")]);
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const onDisk = JSON.parse(await readFile(join(projectDir, ".ff", "state", "workflow-state.json"), "utf8"));
    assert.equal(onDisk.stage, "brief");
    assert.equal(await stageOf(h, projectId), "brief");
    const files = (await call(h.base, `/api/projects/${projectId}`)).body.files as { path: string }[];
    assert.ok(!files.some((file) => file.path.startsWith(".ff")));

    const confirm = await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "confirm_brief" } });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.body.stage, "directions");
    assert.equal(confirm.body.transition.reason, "brief_confirmed");
    await waitIdle(h.base, sessionId);

    assert.equal(await stageOf(h, projectId), "directions");
    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    const roles = (snapshot.body.messages as { role: string }[]).map((message) => message.role);
    assert.ok(roles.includes("note"), "动作与迁移都要落 note");
    assert.ok(roles.includes("user"), "用户做了什么要让模型知道");
  } finally {
    await h.close();
  }
});

test("阶段：动作在错误阶段 409 且不改状态；未实现的动作 501；未知动作 400", async () => {
  const h = await startHarness();
  try {
    const { projectId, sessionId } = await startProjectSession(h);
    const wrong = await call(h.base, `/api/sessions/${sessionId}/actions`, {
      method: "POST",
      body: { type: "select_draft", draftId: "A" },
    });
    assert.equal(wrong.status, 409);
    assert.match(wrong.body.error, /方向/);
    assert.equal(await stageOf(h, projectId), "brief");

    // revert 依赖快照，还没实现
    const response = await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "revert" } });
    assert.equal(response.status, 501);
    const unknown = await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "nope" } });
    assert.equal(unknown.status, 400);
  } finally {
    await h.close();
  }
});

test("导出中断：状态停在「交付」但没有 job 时，读项目把它退回「修改」（否则再也导不出去）", async () => {
  const h = await startHarness([], { withFaux: false });
  try {
    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
    const projectDir = join(h.workCwd, projectId);
    await mkdir(join(projectDir, ".ff", "state"), { recursive: true });
    await writeFile(
      join(projectDir, ".ff", "state", "workflow-state.json"),
      JSON.stringify({
        version: 1,
        stage: "deliver",
        enteredAt: 1,
        runsInStage: 0,
        draftsReady: true,
        recent: [],
        revision: 3,
      }),
    );

    // 模拟"导出到一半进程被杀"：状态是交付，但服务端没有任何导出 job
    const snapshot = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.body.workflow.stage, "revise", "没人收尾的「交付」要退回「修改」，用户才能重新导出");

    const onDisk = JSON.parse(await readFile(join(projectDir, ".ff", "state", "workflow-state.json"), "utf8"));
    assert.equal(onDisk.stage, "revise", "回退要落盘，不能只在内存里");
    // 再读一次是幂等的：不能每读一次就动一次状态
    const again = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(again.body.workflow.stage, "revise");
  } finally {
    await h.close();
  }
});

test("阶段：select_draft 没有草稿 404 不迁移；有草稿则写回 drafts.json 并进入 generate；重复选 409", async () => {
  const h = await startHarness([fauxAssistantMessage("方向"), fauxAssistantMessage("开始生成")]);
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });

    assert.equal((await act({ type: "skip_brief" })).status, 200);
    await waitIdle(h.base, sessionId);

    const noDrafts = await act({ type: "select_draft", draftId: "b" });
    assert.equal(noDrafts.status, 404);
    assert.equal(await stageOf(h, projectId), "directions");

    assert.equal((await act({ type: "select_draft", draftId: " " })).status, 400);

    await writeFile(
      join(projectDir, "drafts.json"),
      JSON.stringify({ versions: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }),
    );
    const picked = await act({ type: "select_draft", draftId: "b" });
    assert.equal(picked.status, 200);
    assert.equal(picked.body.stage, "generate");
    await waitIdle(h.base, sessionId);

    assert.equal(JSON.parse(await readFile(join(projectDir, "drafts.json"), "utf8")).selected, "b");
    const state = JSON.parse(await readFile(join(projectDir, ".ff", "state", "workflow-state.json"), "utf8"));
    assert.equal(state.stage, "generate");
    assert.equal(state.selectedDraftId, "b");

    assert.equal((await act({ type: "select_draft", draftId: "a" })).status, 409, "已经过了选稿阶段");
  } finally {
    await h.close();
  }
});

test("阶段：新会话沿用项目已有的阶段（状态是项目级的，不随会话重置）", async () => {
  const h = await startHarness([fauxAssistantMessage("方向")]);
  try {
    const { projectId, sessionId } = await startProjectSession(h);
    await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "confirm_brief" } });
    await waitIdle(h.base, sessionId);

    const second = await call(h.base, "/api/sessions", { method: "POST", body: { projectId } });
    assert.equal(second.status, 200);
    assert.equal(await stageOf(h, projectId), "directions");
    const wrong = await call(h.base, `/api/sessions/${second.body.id}/actions`, { method: "POST", body: { type: "confirm_brief" } });
    assert.equal(wrong.status, 409);
  } finally {
    await h.close();
  }
});

/* ───────── 选择卡驱动阶段动作（ask_choice 选项带 action） ───────── */

const pendingChoiceId = async (h: Harness, sessionId: string): Promise<string> => {
  let toolCallId = "";
  await waitFor(async () => {
    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    toolCallId = (snapshot.body.pendingChoices as string[])[0] ?? "";
    return toolCallId !== "";
  }, "ask_choice 挂起");
  return toolCallId;
};

test("选择卡：选中带 action 的选项 → 服务端推进阶段，且不再补一条 user 消息", async () => {
  const h = await startHarness([
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "这份理解对吗？",
        options: [
          { id: "ok", label: "确认无误", action: "confirm_brief" },
          { id: "change", label: "需要调整" },
        ],
      }),
    ]),
    fauxAssistantMessage("好的，我来出方向"),
  ]);
  try {
    const { projectId, sessionId } = await startProjectSession(h);
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "做一条小鱼游泳的短片" } });
    const toolCallId = await pendingChoiceId(h, sessionId);

    const answered = await call(h.base, `/api/sessions/${sessionId}/choices/${toolCallId}`, {
      method: "POST",
      body: { selectedIds: ["ok"] },
    });
    assert.equal(answered.status, 200);
    await waitIdle(h.base, sessionId);

    assert.equal(await stageOf(h, projectId), "directions");
    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    const text = JSON.stringify(snapshot.body.messages);
    assert.match(text, /确认无误/, "工具结果要告诉模型用户选了什么");
    assert.ok(!text.includes("需求已确认，请给出方向草稿"), "选择卡驱动的动作不再补 user 消息");
    assert.match(text, /好的，我来出方向/, "模型在同一轮里接着做下一阶段");
  } finally {
    await h.close();
  }
});

test("选择卡：不带 action 的选项不动阶段；阶段已被另一个入口推进时，这张卡自动解掉（幂等）", async () => {
  const h = await startHarness([
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "这份理解对吗？",
        options: [
          { id: "ok", label: "确认无误", action: "confirm_brief" },
          { id: "change", label: "需要调整" },
        ],
      }),
    ]),
    fauxAssistantMessage("好的"),
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "还要再确认一次吗？",
        options: [
          { id: "ok", label: "确认", action: "confirm_brief" },
          { id: "change", label: "改一下" },
        ],
      }),
    ]),
    fauxAssistantMessage("收到"),
  ]);
  try {
    const { projectId, sessionId } = await startProjectSession(h);
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "做一条短片" } });
    const first = await pendingChoiceId(h, sessionId);

    const plain = await call(h.base, `/api/sessions/${sessionId}/choices/${first}`, {
      method: "POST",
      body: { selectedIds: ["change"] },
    });
    assert.equal(plain.status, 200);
    await waitIdle(h.base, sessionId);
    assert.equal(await stageOf(h, projectId), "brief", "普通选项不推进阶段");

    // 第二张卡在「简报」阶段又挂了 confirm_brief：从阶段条手动推进同一个决定，
    // 这张卡要跟着解掉（模型不能一直等一张已经做完的卡），再点一次也不报错
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "再确认一次" } });
    const second = await pendingChoiceId(h, sessionId);
    assert.equal((await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "confirm_brief" } })).status, 200);
    await waitIdle(h.base, sessionId);
    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    assert.ok(
      !(snapshot.body.pendingChoices as string[]).includes(second),
      "同一个决定已经从别的入口做完，这张卡不能还挂着（否则 agent 一直等、用户再点就 409）",
    );
    const again = await call(h.base, `/api/sessions/${sessionId}/choices/${second}`, {
      method: "POST",
      body: { selectedIds: ["ok"] },
    });
    assert.equal(again.status, 200, "重复回答已经结束的选择是幂等的");
    assert.equal(again.body.alreadyResolved, true);
    assert.equal(await stageOf(h, projectId), "directions", "幂等重放不能把阶段再推一次");
  } finally {
    await h.close();
  }
});

test("选择卡：选中 select_draft:<id> → 写回 drafts.json 并推进到「生成」；drafts.json 里没有的方向 400 且保持挂起", async () => {
  const h = await startHarness([
    fauxAssistantMessage("好的"),
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "选哪个方向？",
        options: [
          { id: "a", label: "A 暖调叙事", action: "select_draft:A" },
          { id: "b", label: "B 深色科技感", action: "select_draft:B" },
          { id: "more", label: "这批都不合适，再来一批", action: "request_more_directions" },
        ],
      }),
    ]),
    fauxAssistantMessage("好，开始生成"),
  ]);
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "skip_brief" } });
    await waitIdle(h.base, sessionId);
    await writeFile(join(projectDir, "drafts.json"), JSON.stringify({ versions: [{ id: "A", name: "A" }] }));

    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "给方向" } });
    const toolCallId = await pendingChoiceId(h, sessionId);
    const answer = (selectedIds: string[]) =>
      call(h.base, `/api/sessions/${sessionId}/choices/${toolCallId}`, { method: "POST", body: { selectedIds } });

    const missing = await answer(["b"]);
    assert.equal(missing.status, 400, "drafts.json 里没有 B");
    assert.match(missing.body.error, /没有这个方向/);
    assert.equal(await stageOf(h, projectId), "directions", "失败的选择不改阶段");

    const picked = await answer(["a"]);
    assert.equal(picked.status, 200);
    await waitIdle(h.base, sessionId);

    assert.equal(await stageOf(h, projectId), "generate");
    const drafts = JSON.parse(await readFile(join(projectDir, "drafts.json"), "utf8"));
    assert.equal(drafts.selected, "A", "选稿要写回 drafts.json");
    const text = JSON.stringify((await call(h.base, `/api/sessions/${sessionId}`)).body.messages);
    assert.ok(!text.includes("我选方向 A"), "选择卡驱动的动作不再补 user 消息");
  } finally {
    await h.close();
  }
});

test("选稿双入口：从右侧面板选定方向 → 推进阶段、解掉对话里那张卡，agent 不会卡在等待里", async () => {
  const h = await startHarness([
    fauxAssistantMessage("好的"),
    fauxAssistantMessage([
      fauxToolCall("ask_choice", {
        question: "选哪个方向？",
        options: [
          { id: "a", label: "A 暖调叙事", action: "select_draft:A" },
          { id: "b", label: "B 深色科技感", action: "select_draft:B" },
        ],
      }),
    ]),
    fauxAssistantMessage("好，按 A 开始生成"),
  ]);
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    await call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body: { type: "skip_brief" } });
    await waitIdle(h.base, sessionId);
    await writeFile(join(projectDir, "drafts.json"), JSON.stringify({ versions: [{ id: "A", name: "A" }, { id: "B", name: "B" }] }));

    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "给方向" } });
    const toolCallId = await pendingChoiceId(h, sessionId);

    // 用户没点对话里的卡，而是从右侧选稿面板选了 A
    const picked = await call(h.base, `/api/sessions/${sessionId}/actions`, {
      method: "POST",
      body: { type: "select_draft", draftId: "A" },
    });
    assert.equal(picked.status, 200);
    await waitIdle(h.base, sessionId);

    assert.equal(await stageOf(h, projectId), "generate");
    const snapshot = await call(h.base, `/api/sessions/${sessionId}`);
    assert.ok(
      !(snapshot.body.pendingChoices as string[]).includes(toolCallId),
      "面板选完，对话里那张卡必须一起解掉，否则 agent 一直挂着等用户再选一次",
    );
    // 卡解掉之后 agent 应该收到"用户选了 A"并接着往下做
    assert.match(JSON.stringify(snapshot.body.messages), /按 A 开始生成/, "agent 要能继续，而不是卡在等待里");

    // 用户手快点到那张已经解掉的卡：幂等，不报错、不重复推进
    const again = await call(h.base, `/api/sessions/${sessionId}/choices/${toolCallId}`, {
      method: "POST",
      body: { selectedIds: ["a"] },
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.alreadyResolved, true);
    assert.equal(await stageOf(h, projectId), "generate");
  } finally {
    await h.close();
  }
});

test("选择卡：选中 start_export → 服务端起导出 job（生成 / 修改阶段），完成后回到修改；阶段不对 409 且保持挂起", async () => {
  const h = await startHarness(
    [
      fauxAssistantMessage([
        fauxToolCall("ask_choice", {
          question: "这份理解对吗？",
          options: [
            { id: "export", label: "导出成片", action: "start_export" },
            { id: "tweak", label: "先改几处" },
          ],
        }),
      ]),
      fauxAssistantMessage("好的"),
      fauxAssistantMessage("方向"),
      fauxAssistantMessage("生成"),
      fauxAssistantMessage([
        fauxToolCall("ask_choice", {
          question: "第一版好了，下一步？",
          options: [
            { id: "export", label: "导出成片", action: "start_export" },
            { id: "tweak", label: "先改几处" },
          ],
        }),
      ]),
      fauxAssistantMessage("导出中"),
    ],
    {
      exportVideo: async (options) => {
        const mp4 = await defaultVideoFile(options.projectDir);
        await writeFile(join(options.projectDir, mp4), "fake-mp4");
        return {
          mp4,
          width: 1080,
          height: 1920,
          fps: 30,
          durationMs: 1000,
          totalFrames: 30,
          bytes: 8,
          durationSource: "data-duration",
          warnings: [],
          elapsedMs: 5,
        };
      },
    },
  );
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });

    // 简报阶段：选项上的 start_export 校验不过，选择保持挂起
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "做一条短片" } });
    const early = await pendingChoiceId(h, sessionId);
    const wrong = await call(h.base, `/api/sessions/${sessionId}/choices/${early}`, { method: "POST", body: { selectedIds: ["export"] } });
    assert.equal(wrong.status, 409);
    assert.ok(((await call(h.base, `/api/sessions/${sessionId}`)).body.pendingChoices as string[]).includes(early));
    // 改选普通选项把这一轮收掉
    assert.equal((await call(h.base, `/api/sessions/${sessionId}/choices/${early}`, { method: "POST", body: { selectedIds: ["tweak"] } })).status, 200);
    await waitIdle(h.base, sessionId);

    await toGenerate(h, projectDir, sessionId);
    await writeFile(join(projectDir, "page.html"), "<!doctype html>");
    await writeFile(join(projectDir, "brief.json"), JSON.stringify({ title: "年度报告" }));
    await call(h.base, `/api/sessions/${sessionId}/messages`, { method: "POST", body: { text: "可以导出了吗" } });
    const toolCallId = await pendingChoiceId(h, sessionId);

    const started = await call(h.base, `/api/sessions/${sessionId}/choices/${toolCallId}`, { method: "POST", body: { selectedIds: ["export"] } });
    assert.equal(started.status, 200);
    assert.equal(await stageOf(h, projectId), "deliver", "起导出后进入交付");
    await waitFor(async () => (await stageOf(h, projectId)) === "revise", "导出完成后回到修改");
    assert.equal((await call(h.base, `/api/projects/${projectId}`)).body.video, "年度报告.mp4");
    // 导出 job 不经过 /actions
    assert.ok(!(await act({ type: "cancel_export" })).body?.ok);
  } finally {
    await h.close();
  }
});

/* ───────── 导出成片 ───────── */

const waitFor = async (check: () => Promise<boolean>, what: string, timeoutMs = 4000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待超时：${what}`);
};

const toGenerate = async (h: Harness, projectDir: string, sessionId: string): Promise<void> => {
  const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });
  assert.equal((await act({ type: "skip_brief" })).status, 200);
  await waitIdle(h.base, sessionId);
  await writeFile(join(projectDir, "drafts.json"), JSON.stringify({ versions: [{ id: "a", name: "A" }] }));
  assert.equal((await act({ type: "select_draft", draftId: "a" })).status, 200);
  await waitIdle(h.base, sessionId);
};

test("导出：阶段不对 409；没有 page.html 404；成功 → 进度 / 完成事件、回到修改、项目快照有按标题命名的成片", async () => {
  const progress: string[] = [];
  const h = await startHarness([fauxAssistantMessage("方向"), fauxAssistantMessage("生成")], {
    exportVideo: async (options) => {
      options.onProgress?.({ phase: "preflight", done: 0, total: 0, text: "打开页面…" });
      options.onProgress?.({ phase: "render", done: 30, total: 30, text: "渲染 30 / 30 帧" });
      progress.push(String(options.canvas ?? "默认"));
      const mp4 = await defaultVideoFile(options.projectDir);
      await writeFile(join(options.projectDir, mp4), "fake-mp4");
      return {
        mp4,
        width: 1080,
        height: 1920,
        fps: 30,
        durationMs: 1000,
        totalFrames: 30,
        bytes: 8,
        durationSource: "data-duration",
        warnings: [],
        elapsedMs: 5,
      };
    },
  });
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });

    const early = await act({ type: "start_export" });
    assert.equal(early.status, 409, "简报阶段不能导出");
    assert.match(early.body.error, /生成.*修改/);

    await toGenerate(h, projectDir, sessionId);
    const noPage = await act({ type: "start_export" });
    assert.equal(noPage.status, 404);
    assert.match(noPage.body.error, /page\.html/);
    assert.equal(await stageOf(h, projectId), "generate", "失败的请求不改阶段");

    await writeFile(join(projectDir, "page.html"), "<!doctype html>");
    await writeFile(join(projectDir, "brief.json"), JSON.stringify({ title: "年度报告" }));
    const started = await act({ type: "start_export", canvas: "9:16" });
    assert.equal(started.status, 200);
    assert.equal(started.body.stage, "deliver");
    assert.ok(typeof started.body.jobId === "string");
    assert.deepEqual(progress, ["9:16"]);

    await waitFor(async () => (await stageOf(h, projectId)) === "revise", "导出完成后回到修改");
    const project = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(project.body.video, "年度报告.mp4");

    const notes = (await call(h.base, `/api/sessions/${sessionId}`)).body.messages.filter((message: { role: string }) => message.role === "note");
    const stages = notes.map((note: { meta: { type: string; to?: string } }) => note.meta).filter((meta: { type: string }) => meta.type === "stage_changed").map((meta: { to?: string }) => meta.to);
    assert.deepEqual(stages.slice(-2), ["deliver", "revise"]);
    assert.ok(notes.some((note: { meta: { action?: string } }) => note.meta.action === "start_export"));
  } finally {
    await h.close();
  }
});

test("导出：项目级互斥（第二个 409 export_busy）；取消 → 失败事件并回到修改；没有 job 时取消 409", async () => {
  let started = (): void => undefined;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = await startHarness([fauxAssistantMessage("方向"), fauxAssistantMessage("生成")], {
    exportVideo: (options) =>
      new Promise((_resolve, reject) => {
        started();
        options.signal?.addEventListener("abort", () => {
          const error = new Error("导出已取消");
          error.name = "ExportError";
          reject(error);
        });
      }),
  });
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });
    await toGenerate(h, projectDir, sessionId);
    await writeFile(join(projectDir, "page.html"), "<!doctype html>");

    const first = await act({ type: "start_export" });
    assert.equal(first.status, 200);
    await began;
    const second = await act({ type: "start_export" });
    assert.equal(second.status, 409);
    assert.match(second.body.error, /export_busy/);

    assert.equal((await act({ type: "cancel_export" })).status, 200);
    await waitFor(async () => (await stageOf(h, projectId)) === "revise", "取消后回到修改");
    assert.equal((await act({ type: "cancel_export" })).status, 409, "job 已经结束");
  } finally {
    await h.close();
  }
});

test("导出：导出失败（缺 ffmpeg）→ 错误事件带安装建议，阶段回到修改", async () => {
  const h = await startHarness([fauxAssistantMessage("方向"), fauxAssistantMessage("生成")], {
    exportVideo: async () => {
      throw new ExportError("missing_deps", "导出需要的外部依赖缺失：ffmpeg", "ffmpeg：brew install ffmpeg");
    },
  });
  try {
    const { projectId, sessionId, projectDir } = await startProjectSession(h);
    const act = (body: unknown) => call(h.base, `/api/sessions/${sessionId}/actions`, { method: "POST", body });
    await toGenerate(h, projectDir, sessionId);
    await writeFile(join(projectDir, "page.html"), "<!doctype html>");

    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/sessions/${sessionId}/events`, { signal: controller.signal });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string): Promise<boolean> => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return true;
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), 200)),
        ]);
        if (value) buffer += decoder.decode(value, { stream: true });
        if (done && !buffer.includes(needle)) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return buffer.includes(needle);
    };
    assert.ok(await readUntil("event: open"));

    assert.equal((await act({ type: "start_export" })).status, 200);
    assert.ok(await readUntil('"export_error"'), `应该收到 export_error，实际：${buffer.slice(-300)}`);
    assert.match(buffer, /brew install ffmpeg/);
    controller.abort();

    await waitFor(async () => (await stageOf(h, projectId)) === "revise", "失败后回到修改");
  } finally {
    await h.close();
  }
});

test("附件上传：存进项目 assets/，同名不覆盖，可预览可下载；类型 / 大小 / 数量 / 脏文件名被拒", async () => {
  const h = await startHarness();
  try {
    // 没选工作目录 / 没建项目：400
    const noProject = await fetch(`${h.base}/api/studio/assets`, { method: "POST", body: new FormData() });
    assert.equal(noProject.status, 400);

    await call(h.base, "/api/settings", { method: "PATCH", body: { workCwd: h.workCwd } });
    const projectId = (await call(h.base, "/api/projects", { method: "POST", body: {} })).body.id as string;
    const dir = join(h.workCwd, projectId);

    const upload = async (files: File[], field = "files"): Promise<{ status: number; body: any }> => {
      const form = new FormData();
      for (const file of files) form.append(field, file);
      const response = await fetch(`${h.base}/api/studio/assets`, { method: "POST", body: form });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : undefined };
    };

    // 正常上传：落盘 + 返回 path / url
    const ok = await upload([new File(["hello"], "logo.png", { type: "image/png" })]);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.assets.length, 1);
    assert.equal(ok.body.assets[0].path, "assets/logo.png");
    assert.equal(ok.body.assets[0].mime, "image/png");
    assert.equal(await readFile(join(dir, "assets", "logo.png"), "utf8"), "hello");

    // 返回的 url 能直接取到（预览 / 下载都走 raw）
    const raw = await fetch(`${h.base}${ok.body.assets[0].url}`);
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get("content-type") ?? "", /image\/png/);

    // 同名不覆盖：第二次变成 logo-1.png，两个文件都在
    const again = await upload([new File(["second"], "logo.png", { type: "image/png" })]);
    assert.equal(again.body.assets[0].path, "assets/logo-1.png");
    assert.equal(await readFile(join(dir, "assets", "logo.png"), "utf8"), "hello");
    assert.equal(await readFile(join(dir, "assets", "logo-1.png"), "utf8"), "second");

    // 脏文件名：目录部分被丢掉，只落在 assets/ 里
    const dirty = await upload([new File(["x"], "../../evil.png", { type: "image/png" })]);
    assert.equal(dirty.status, 201);
    assert.equal(dirty.body.assets[0].path, "assets/evil.png");
    assert.equal(await readFile(join(dir, "assets", "evil.png"), "utf8"), "x");

    // 多个文件一次传
    const many = await upload([
      new File(["a"], "a.txt", { type: "text/plain" }),
      new File(["b"], "b.txt", { type: "text/plain" }),
    ]);
    assert.equal(many.status, 201);
    assert.deepEqual(many.body.assets.map((asset: { path: string }) => asset.path), ["assets/a.txt", "assets/b.txt"]);

    // 不支持的类型 415；空文件 400；超限 413；太多文件 400
    assert.equal((await upload([new File(["x"], "run.exe", { type: "application/octet-stream" })])).status, 415);
    assert.equal((await upload([new File([], "empty.png", { type: "image/png" })])).status, 400);
    const big = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    assert.equal((await upload([big])).status, 413);
    const eleven = Array.from({ length: 11 }, (_, index) => new File(["x"], `f${index}.txt`, { type: "text/plain" }));
    assert.equal((await upload(eleven)).status, 400);

    // 没有文件 400；不是 multipart 400
    assert.equal((await upload([])).status, 400);
    const notForm = await fetch(`${h.base}/api/studio/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [] }),
    });
    assert.equal(notForm.status, 400);

    // 指定 projectId：写到那个项目里
    const other = (await call(h.base, "/api/projects", { method: "POST", body: { title: "另一个" } })).body.id as string;
    const form = new FormData();
    form.append("projectId", other);
    form.append("files", new File(["other"], "note.md", { type: "text/markdown" }));
    const targeted = await fetch(`${h.base}/api/studio/assets`, { method: "POST", body: form });
    assert.equal(targeted.status, 201);
    assert.equal(await readFile(join(h.workCwd, other, "assets", "note.md"), "utf8"), "other");

    // 附件进文件树（文件面板能看到）
    const snapshot = await call(h.base, `/api/projects/${projectId}`);
    assert.ok(snapshot.body.files.some((file: { path: string }) => file.path === "assets/logo.png"));
  } finally {
    await h.close();
  }
});
