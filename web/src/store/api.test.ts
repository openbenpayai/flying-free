/**
 * `api.ts`：状态码 → ApiError、错误体里的 `error` 字段、网络层失败、401 统一拦截。
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, ApiError, setUnauthorizedHandler } from "./api.ts";
import { json, stubFetch } from "../test/helpers.ts";

afterEach(() => {
  setUnauthorizedHandler(undefined);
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

  test("各接口的路径与请求体", async () => {
    const fetchMock = stubFetch(() => json({ ok: true }));

    await api.createSession({ projectId: "p1", projectDir: "/tmp/p1" });
    await api.sendMessage("s1", "hi", "steer");
    await api.abort("s1");
    await api.answerChoice("s1", "c1", { selectedIds: ["a"] });
    await api.answerChoice("s1", "c1", { cancel: true });
    await api.compact("s1");
    await api.setStage("s1", "research", "去查资料");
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
      ["/api/sessions/s1", "DELETE", null],
    ]);
  });
});
