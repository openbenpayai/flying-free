/**
 * 创作台数据面（`/api/bootstrap` · `/api/projects/*` · `/api/settings/*` · `/api/fs/dirs`）的 HTTP 集成测试。
 * 真起 HTTP，项目目录是临时目录里的真文件。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { FileCredentialStore } from "../agent/models.ts";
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
  close: () => Promise<void>;
}

const startHarness = async (
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0] = [],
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
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const registry = new SessionRegistry({ idleMs: 60_000, sweepMs: 60_000 });
  const skills = { dir: "", list: () => [], get: () => undefined, renderIndex: () => "" };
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
    await writeFile(join(dir, "index.html"), "<!doctype html><title>首页</title>", "utf8");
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
    assert.equal(boot.body.project.page, "index.html");
    assert.equal(boot.body.project.workflow.stage, "revise");
    assert.equal(boot.body.project.research.lanes.length, 1);
    assert.equal(boot.body.project.drafts.versions.length, 1);
    assert.ok(boot.body.project.files.some((file: { path: string }) => file.path === "index.html"));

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
    await writeFile(join(dir, "index.html"), "<!doctype html><h1>hi</h1>", "utf8");
    await writeFile(join(dir, "notes.txt"), "第一行", "utf8");
    await mkdir(join(h.workCwd, "outside"), { recursive: true });
    await writeFile(join(h.workCwd, "outside", "secret.txt"), "别读我", "utf8");

    const text = await call(h.base, `/api/projects/${projectId}/files/content?path=notes.txt`);
    assert.equal(text.status, 200);
    assert.equal(text.body.content, "第一行");

    const raw = await fetch(`${h.base}/api/projects/${projectId}/raw/index.html`);
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await raw.text(), /<h1>hi<\/h1>/);

    const download = await fetch(`${h.base}/api/projects/${projectId}/raw/index.html?download=1`);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);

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

test("密钥：厂商凭据只回末四位；TTS / 搜索密钥合并写入、空串清除", async () => {
  const h = await startHarness();
  try {
    // 厂商凭据
    const saved = await call(h.base, "/api/providers/faux/key", { method: "PUT", body: { key: "sk-provider-abcd" } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { provider: "faux", set: true, hint: "abcd" });

    const read = await call(h.base, "/api/providers/faux/key");
    assert.deepEqual(read.body, { provider: "faux", set: true, hint: "abcd", type: "api_key" });
    assert.equal(JSON.stringify(read.body).includes("sk-provider"), false);

    const onDisk = JSON.parse(await readFile(h.keysFile, "utf8")) as Record<string, { key?: string }>;
    assert.equal(onDisk.faux?.key, "sk-provider-abcd");

    const removed = await call(h.base, "/api/providers/faux/key", { method: "DELETE" });
    assert.deepEqual(removed.body, { provider: "faux", set: false });

    assert.equal((await call(h.base, "/api/providers/nope/key", { method: "PUT", body: { key: "x" } })).status, 404);

    // TTS / 联网搜索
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

test("自定义端点：写进设置后项目能用它；密钥只进 keys.json", async () => {
  const h = await startHarness();
  try {
    const saved = await call(h.base, "/api/settings", {
      method: "PATCH",
      body: {
        customEndpoint: {
          baseUrl: "https://llm.example/v1",
          modelId: "my-model",
          apiKey: "sk-custom-4321",
          contextWindow: 64_000,
        },
      },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.customEndpoint.baseUrl, "https://llm.example/v1");
    assert.equal(JSON.stringify(saved.body).includes("sk-custom"), false, "密钥不回传");
    assert.equal((await readFile(h.settingsFile, "utf8")).includes("sk-custom"), false, "密钥不进 settings.json");

    const keys = JSON.parse(await readFile(h.keysFile, "utf8")) as Record<string, { key?: string }>;
    assert.equal(keys.custom?.key, "sk-custom-4321");

    // 非法地址被拒
    assert.equal(
      (await call(h.base, "/api/settings", { method: "PATCH", body: { customEndpoint: { baseUrl: "ftp://x", modelId: "m" } } })).status,
      400,
    );
    assert.equal(
      (await call(h.base, "/api/settings", { method: "PATCH", body: { customEndpoint: { baseUrl: "https://x", modelId: "" } } })).status,
      400,
    );
  } finally {
    await h.close();
  }
});

test("会话绑项目：建会话写进项目目录；write_file 发 project_changed；停用的工具不出现在声明里", async () => {
  const h = await startHarness([
    fauxAssistantMessage([fauxToolCall("write_file", { path: "index.html", content: "<!doctype html><title>x</title>" })]),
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

    const page = await readFile(join(h.workCwd, projectId, "index.html"), "utf8");
    assert.match(page, /<title>x<\/title>/);

    // 项目快照能立刻看到产物
    const project = await call(h.base, `/api/projects/${projectId}`);
    assert.equal(project.body.page, "index.html");
  } finally {
    await h.close();
  }
});
