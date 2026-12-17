/**
 * `api.ts`：状态码 → ApiError、错误体里的 `error` 字段、网络层失败、401 统一拦截、
 * 以及各接口的路径与请求体（含项目 / 设置 / 密钥）。
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, ApiError, previewFileUrl, projectFileUrl, setUnauthorizedHandler } from "./api.ts";
import { setToken } from "./token.ts";
import { json, stubFetch } from "../test/helpers.ts";

afterEach(() => {
  setUnauthorizedHandler(undefined);
  setToken("");
});

describe("api", () => {
  test("成功：返回解析后的 JSON", async () => {
    stubFetch(() => json({ id: "s1", revision: 3 }));
    await expect(api.getSession("s1")).resolves.toEqual({ id: "s1", revision: 3 });
  });

  test("空响应体：返回 undefined（DELETE 204 之类）", async () => {
    stubFetch(() => new Response("", { status: 200 }));
    await expect(api.deleteSession("s1")).resolves.toBeUndefined();
  });

  test("请求默认带 content-type: application/json", async () => {
    const fetchMock = stubFetch(() => json({ ok: true }));
    await api.sendMessage("s1", "hi");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(init.method).toBe("POST");
  });

  test("失败：status 与服务端给的 error 文案", async () => {
    stubFetch(() => json({ error: "会话不存在" }, 404));
    await expect(api.getSession("nope")).rejects.toMatchObject({ name: "ApiError", status: 404, message: "会话不存在" });
  });

  test("失败但没有 error 字段：兜底文案带状态码", async () => {
    stubFetch(() => new Response("<html>502</html>", { status: 502 }));
    await expect(api.getSession("s1")).rejects.toMatchObject({ status: 502, message: "请求失败（502）" });
  });

  test("非 JSON 响应体不抛解析错误", async () => {
    stubFetch(() => new Response("plain text", { status: 400 }));
    await expect(api.getSession("s1")).rejects.toBeInstanceOf(ApiError);
  });

  test("网络层失败：status 0（结果不明，不能自动重发）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(api.sendMessage("s1", "hi")).rejects.toMatchObject({ status: 0, message: "Failed to fetch" });
  });

  test("401：调统一拦截器，并抛 ApiError(401)", async () => {
    stubFetch(() => json({ error: "未登录" }, 401));
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    await expect(api.getSession("s1")).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  test("会话接口的路径与请求体", async () => {
    const fetchMock = stubFetch(() => json({ ok: true }));

    await api.createSession({ projectId: "p1", projectDir: "/tmp/p1" });
    await api.sendMessage("s1", "hi", "steer");
    await api.abort("s1");
    await api.answerChoice("s1", "c1", { selectedIds: ["a"] });
    await api.answerChoice("s1", "c1", { cancel: true });
    await api.compact("s1");
    await api.setStage("s1", "research", "去查资料");
    await api.workflowAction("s1", { type: "select_draft", draftId: "b" });
    await api.setSessionModel("s1", "anthropic", "claude");
    await api.deleteSession("s1");

    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method, init?.body ? JSON.parse(String(init.body)) : null]);
    expect(calls).toEqual([
      ["/api/sessions", "POST", { projectId: "p1", projectDir: "/tmp/p1" }],
      ["/api/sessions/s1/messages", "POST", { text: "hi", policy: "steer" }],
      ["/api/sessions/s1/abort", "POST", null],
      ["/api/sessions/s1/choices/c1", "POST", { selectedIds: ["a"] }],
      ["/api/sessions/s1/choices/c1", "POST", { cancel: true }],
      ["/api/sessions/s1/actions", "POST", { type: "compact" }],
      ["/api/sessions/s1/actions", "POST", { type: "set_stage", stage: "research", instruction: "去查资料" }],
      ["/api/sessions/s1/actions", "POST", { type: "select_draft", draftId: "b" }],
      ["/api/sessions/s1/actions", "POST", { type: "set_model", provider: "anthropic", model: "claude" }],
      ["/api/sessions/s1", "DELETE", null],
    ]);
  });

  test("项目 / 设置 / 密钥接口的路径与请求体", async () => {
    const fetchMock = stubFetch(() => json({ ok: true }));

    await api.bootstrap();
    await api.getProject("p1");
    await api.createProject({ title: "新项目" });
    await api.patchProject("p1", { title: "改名", archived: true });
    await api.selectDraft("p1", "a");
    await api.readProjectFile("p1", "research.json");
    await api.listProjects(true);
    await api.patchSettings({ workCwd: "/work" });
    await api.listDirs("/work");
    await api.createDir("/work", "新目录");
    await api.createEndpoint({ baseUrl: "https://llm.example/v1", models: [{ id: "m" }] });
    await api.updateEndpoint("deepseek", { baseUrl: "https://llm.example/v2", models: [{ id: "m" }] });
    await api.probeEndpoint({ baseUrl: "https://llm.example/v1", protocol: "openai-completions", apiKey: "k" });
    await api.deleteEndpoint("deepseek");
    await api.updateAppKeys({ ttsKey: "sk-y" });

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      String(url),
      init?.method ?? "GET",
      init?.body ? JSON.parse(String(init.body)) : null,
    ]);
    expect(calls.map(([url, method]) => `${method} ${url}`)).toEqual([
      "GET /api/bootstrap",
      "GET /api/projects/p1",
      "POST /api/projects",
      "PATCH /api/projects/p1",
      "POST /api/projects/p1/drafts/select",
      "GET /api/projects/p1/files/content?path=research.json",
      "GET /api/projects?archived=1",
      "PATCH /api/settings",
      "GET /api/fs/dirs?path=%2Fwork",
      "POST /api/fs/dirs",
      "POST /api/endpoints",
      "PUT /api/endpoints/deepseek",
      "POST /api/endpoints/probe",
      "DELETE /api/endpoints/deepseek",
      "PUT /api/settings/keys",
    ]);
    // 有 body 的请求必须是 JSON（按方法 + 路径找，PATCH/GET 同路径不串）
    const bodyOf = (method: string, url: string): unknown =>
      calls.find(([u, m]) => u === url && m === method)?.[2];
    expect(bodyOf("PATCH", "/api/projects/p1")).toEqual({ title: "改名", archived: true });
    expect(bodyOf("POST", "/api/projects")).toEqual({ title: "新项目" });
    expect(bodyOf("POST", "/api/fs/dirs")).toEqual({ path: "/work", name: "新目录" });
    expect(bodyOf("POST", "/api/endpoints")).toEqual({ baseUrl: "https://llm.example/v1", models: [{ id: "m" }] });
    expect(bodyOf("PUT", "/api/endpoints/deepseek")).toEqual({ baseUrl: "https://llm.example/v2", models: [{ id: "m" }] });
    expect(bodyOf("POST", "/api/endpoints/probe")).toEqual({
      baseUrl: "https://llm.example/v1",
      protocol: "openai-completions",
      apiKey: "k",
    });
    expect(bodyOf("DELETE", "/api/endpoints/deepseek")).toBe(null);
  });

  test("建项目：选了模板就带上模板 id 与画幅（服务端写进 .project.json，模型据此出页）", async () => {
    const fetchMock = stubFetch(() => json({ ok: true }));

    await api.createProject();
    await api.createProject({ title: "市集邀请", template: "event-invite", canvas: "1:1" });

    const bodies = fetchMock.mock.calls
      .filter(([url, init]) => String(url) === "/api/projects" && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([{}, { title: "市集邀请", template: "event-invite", canvas: "1:1" }]);
  });

  test("projectFileUrl：逐段编码路径，可带下载参数与版本戳", () => {
    expect(projectFileUrl("p1", "page.html")).toBe("/api/projects/p1/raw/page.html");
    expect(projectFileUrl("p 1", "drafts/a b.html", true)).toBe("/api/projects/p%201/raw/drafts/a%20b.html?download=1");
    expect(projectFileUrl("p1", "page.html", false, "1000-120")).toBe(
      "/api/projects/p1/raw/page.html?v=1000-120",
    );
  });

  test("previewFileUrl：拼在预览前缀后面，相对资源才能继承凭据", () => {
    expect(previewFileUrl("/preview/k1/p1", "page.html")).toBe("/preview/k1/p1/page.html");
    expect(previewFileUrl("/preview/k1/p1", "drafts/a b.html", "1000-120")).toBe(
      "/preview/k1/p1/drafts/a%20b.html?v=1000-120",
    );
  });

  test("有令牌：fetch 带请求头；iframe / 播放器 / 下载的 URL 带 ?token=", async () => {
    setToken("tok en");
    const fetchMock = stubFetch(() => json({ ok: true }));
    await api.sendMessage("s1", "hi");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["x-flying-free-token"]).toBe("tok en");

    // 这些标签不能设请求头，只能走查询参数
    expect(projectFileUrl("p1", "page.html")).toBe("/api/projects/p1/raw/page.html?token=tok%20en");
    expect(projectFileUrl("p1", "page.html", true)).toBe("/api/projects/p1/raw/page.html?download=1&token=tok%20en");
  });
});
