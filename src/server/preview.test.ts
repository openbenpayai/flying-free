/**
 * 预览通道（`preview.ts`）：页面里的相对资源必须能加载。
 *
 * 这一组测试防的是"改完预览里 CSS 不生效、图片空白"：iframe 指向 index.html 时，
 * 页面里的 `assets/style.css` 是相对路径，解析出来的新请求不带主页面上的 `?token=`，
 * 于是被令牌校验挡成 401。预览通道把凭据放进路径，相对路径自然继承。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { createApp } from "./app.ts";
import { SessionRegistry } from "./registry.ts";

const TOKEN = "preview-test-token";
/** 前端 fetch 走请求头；iframe / `<video>` 这些标签不能设请求头，只能靠 URL。 */
const authHeaders = { "x-flying-free-token": TOKEN };

interface Harness {
  base: string;
  /** 带令牌的 API 调用（前端 `api.ts` 的做法） */
  api: (path: string, init?: RequestInit) => Promise<Response>;
  close: () => Promise<void>;
}

const setup = async (): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), "ff-preview-"));
  const workCwd = join(root, "work");
  const configDir = join(root, "config");
  const projectDir = join(workCwd, "p1");
  await mkdir(join(projectDir, "assets"), { recursive: true });
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(projectDir, "index.html"),
    '<!doctype html><link rel="stylesheet" href="assets/style.css"><img src="assets/pic.svg">',
  );
  await writeFile(join(projectDir, "assets", "style.css"), "body{color:red}");
  await writeFile(join(projectDir, "assets", "pic.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");

  const models = createModels();
  const registry = new SessionRegistry({ idleMs: 60_000, sweepMs: 60_000 });
  const skills = { dir: "", list: () => [], get: () => undefined, renderIndex: () => "", templates: () => [] };
  const app = createApp({
    registry,
    models,
    skills,
    projectsRoot: join(root, "projects"),
    settingsFile: join(configDir, "settings.json"),
    appKeysFile: join(configDir, "app-keys.json"),
    keysFile: join(configDir, "keys.json"),
    resolveModel: async () => {
      throw new Error("这个测试不需要模型");
    },
    // 关键：开着令牌校验。预览通道正是在"开了令牌"的前提下要能正常加载素材
    security: { token: TOKEN },
  });
  const { serve } = await import("@hono/node-server");
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  const close = async (): Promise<void> => {
    await registry.closeAll();
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  try {
    // 工作目录与当前项目：走真实设置接口，和界面一致
    const patched = await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders },
      body: JSON.stringify({ workCwd, projectId: "p1" }),
    });
    assert.equal(patched.status, 200, "设置接口要能写工作目录（带令牌）");
  } catch (error) {
    await close();
    throw error;
  }

  return {
    base,
    api: (path, init) => fetch(`${base}${path}`, { ...init, headers: { ...authHeaders, ...(init?.headers ?? {}) } }),
    close,
  };
};

/** 从快照里拿真正的预览前缀（key 是进程内算的，测试不自己猜）。 */
const previewBaseOf = async (server: Harness): Promise<string> => {
  const response = await server.api("/api/projects/p1");
  assert.equal(response.status, 200);
  const snapshot = (await response.json()) as { previewBase?: string | null };
  assert.ok(snapshot.previewBase, "快照必须带 previewBase，前端才能拼出不会 401 的预览地址");
  return snapshot.previewBase;
};

test("预览通道：页面与它引用的相对资源都能打开（地址里不带令牌）", async () => {
  const server = await setup();
  try {
    const previewBase = await previewBaseOf(server);

    // 主页面
    const page = await fetch(`${server.base}${previewBase}/index.html`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);

    // 页面里的相对路径：assets/style.css / assets/pic.svg 解析成 <previewBase>/assets/...
    for (const [path, type] of [
      ["assets/style.css", /text\/css/],
      ["assets/pic.svg", /image\/svg/],
    ] as const) {
      const asset = await fetch(`${server.base}${previewBase}/${path}`);
      assert.equal(asset.status, 200, `${path} 必须能加载，否则预览里样式和图片是空的`);
      assert.match(asset.headers.get("content-type") ?? "", type);
    }

    // 同一个文件走 /api 仍然要令牌：预览通道没有把鉴权关掉
    const api = await fetch(`${server.base}/api/projects/p1/raw/index.html`);
    assert.equal(api.status, 401);
  } finally {
    await server.close();
  }
});

test("预览通道：key 只对所属项目有效，key 不对一律当不存在", async () => {
  const server = await setup();
  try {
    const previewBase = await previewBaseOf(server);
    const wrongKey = previewBase.replace(/\/preview\/[0-9a-f]+/, "/preview/00000000000000000000000000000000");
    const response = await fetch(`${server.base}${wrongKey}/index.html`);
    assert.equal(response.status, 404, "key 不对就当不存在，不给探测者信息");
  } finally {
    await server.close();
  }
});

test("预览通道：只读——非 GET/HEAD 一律 405，越界路径一律 400", async () => {
  const server = await setup();
  try {
    const previewBase = await previewBaseOf(server);
    const write = await fetch(`${server.base}${previewBase}/index.html`, { method: "POST", body: "x" });
    assert.equal(write.status, 405);

    const escape = await fetch(`${server.base}${previewBase}/..%2f..%2fetc%2fpasswd`);
    assert.equal(escape.status, 400, "越出项目目录的路径必须被挡下");

    const head = await fetch(`${server.base}${previewBase}/assets/style.css`, { method: "HEAD" });
    assert.equal(head.status, 200);
  } finally {
    await server.close();
  }
});
