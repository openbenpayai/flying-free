/**
 * `token.ts`：令牌的三个来源（Electron 注入 / 地址栏 `?token=` / localStorage）、
 * 请求头与 URL 的附加方式。
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { authHeaders, getToken, rememberTokenFromUrl, setToken, withToken } from "./token.ts";

type WithDesktop = Window & { flyingFreeDesktop?: { token?: unknown } };

const desktop = (token: unknown): void => {
  (window as WithDesktop).flyingFreeDesktop = { token };
};

/** 带空格和 & 的令牌：查询参数里必须被编码。 */
const TRICKY = "t k&n";
const TRICKY_ENCODED = encodeURIComponent(TRICKY);

describe("token", () => {
  beforeEach(() => {
    setToken("");
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    setToken("");
    window.localStorage.clear();
    delete (window as WithDesktop).flyingFreeDesktop;
    window.history.replaceState({}, "", "/");
  });

  test("没有令牌：不加请求头，URL 原样", () => {
    expect(getToken()).toBe("");
    expect(authHeaders()).toEqual({});
    expect(withToken("/api/bootstrap")).toBe("/api/bootstrap");
    expect(withToken("/api/projects/p1/raw/index.html?download=1")).toBe("/api/projects/p1/raw/index.html?download=1");
  });

  test("setToken：写进 localStorage 并被读到；空串清除", () => {
    setToken("  s3cret  ");
    expect(getToken()).toBe("s3cret");
    expect(window.localStorage.getItem("flying-free:token")).toBe("s3cret");
    expect(authHeaders()).toEqual({ "x-flying-free-token": "s3cret" });

    setToken("");
    expect(getToken()).toBe("");
    expect(window.localStorage.getItem("flying-free:token")).toBeNull();
  });

  test("Electron 注入的令牌优先于 localStorage（HTTP 上拿不到，所以它才是可信来源）", () => {
    setToken("from-storage");
    desktop("from-electron");
    expect(getToken()).toBe("from-electron");

    desktop(undefined);
    expect(getToken()).toBe("from-storage");

    desktop(42);
    expect(getToken()).toBe("from-storage");
  });

  test("rememberTokenFromUrl：地址栏带 token 时记住并抹掉，其他查询参数留着", () => {
    window.history.replaceState({}, "", "/studio?token=abc123&tab=files");
    rememberTokenFromUrl();
    expect(getToken()).toBe("abc123");
    expect(window.location.search).toBe("?tab=files");
    expect(window.location.pathname).toBe("/studio");
  });

  test("rememberTokenFromUrl：没有 token 参数就什么都不做；空 token 不覆盖已存的", () => {
    setToken("kept");
    window.history.replaceState({}, "", "/studio?tab=files");
    rememberTokenFromUrl();
    expect(getToken()).toBe("kept");
    expect(window.location.search).toBe("?tab=files");

    window.history.replaceState({}, "", "/studio?token=");
    rememberTokenFromUrl();
    expect(getToken()).toBe("kept");
    expect(window.location.search).toBe("");
  });

  test("withToken：有令牌时按 ? / & 追加并编码", () => {
    setToken(TRICKY);
    expect(withToken("/api/sessions/s1/events")).toBe(`/api/sessions/s1/events?token=${TRICKY_ENCODED}`);
    expect(withToken("/api/sessions/s1/events?after=7")).toBe(`/api/sessions/s1/events?after=7&token=${TRICKY_ENCODED}`);
  });
});
