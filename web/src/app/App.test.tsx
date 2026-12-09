/**
 * `App.tsx` / `AppShell.tsx` 冒烟：整棵组件树能挂起来，boot 会跑，Toast / 主题 / 浮层都在。
 *
 * 这是"页面测试"的兜底：单组件都测过了，这里保证拼在一起不炸。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import { FakeEventSource, json, stubEventSource, stubFetch } from "../test/helpers.ts";
import { useSessionStore } from "../store/sessionStore.ts";
import { useUiStore } from "../store/uiStore.ts";

/** 整棵树里设置 / 目录浮层也挂在 DOM 上（靠 CSS 显隐），所以输入框和按钮按 id 取。 */
const prompt = (): HTMLTextAreaElement => document.getElementById("prompt") as HTMLTextAreaElement;
const generateButton = (): HTMLButtonElement => document.getElementById("generateBtn") as HTMLButtonElement;
const stream = (): HTMLElement => document.querySelector(".stream") as HTMLElement;

const bootOk = () =>
  stubFetch((url) => {
    if (String(url) === "/api/sessions") {
      return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
    }
    return json({ id: "s1", revision: 1, running: false, messages: [], pendingChoices: [] });
  });

describe("App", () => {
  test("整棵树挂载：三栏骨架 + 顶栏 + 阶段条 + 输入框 + 工作台", async () => {
    stubEventSource();
    bootOk();
    render(<App />);

    expect(document.getElementById("app")).toBeInTheDocument();
    expect(document.querySelector(".topbar")).toBeInTheDocument();
    expect(document.querySelector(".rail")).toBeInTheDocument();
    expect(document.querySelector(".work")).toBeInTheDocument();
    expect(document.querySelector(".panel")).toBeInTheDocument();
    expect(prompt()).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(document.getElementById("toast")).toBeInTheDocument();

    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
  });

  test("启动就 boot：建会话 + 接 SSE", async () => {
    stubEventSource();
    bootOk();
    render(<App />);

    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.last().url).toBe("/api/sessions/s1/events");
  });

  test("后端没起：显示未连接提示，输入框仍可用（演示内容）", async () => {
    stubEventSource();
    stubFetch(() => json({ error: "fetch failed" }, 502));
    render(<App />);

    await waitFor(() => expect(useSessionStore.getState().bootError).toBe("fetch failed"));
    expect(screen.getByText(/未连接后端（fetch failed）/)).toBeInTheDocument();
    expect(generateButton()).toBeDisabled();
  });

  test("首屏：真实会话没消息时显示 hero，演示 empty 隐藏对话流", async () => {
    stubEventSource();
    bootOk();
    render(<App />);

    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
    expect(document.querySelector(".hero-wrap")).toBeInTheDocument();
    expect(document.querySelector(".stream")).toHaveAttribute("hidden");
    expect(document.querySelectorAll(".suggestion")).toHaveLength(4);
  });

  test("点建议 chip → 文案进输入框", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    await user.click(document.querySelectorAll(".suggestion")[0] as HTMLElement);
    expect(prompt().value).toContain("做一页咖啡新品上市落地页");
  });

  test("有真实消息后 hero 消失、对话流出现", async () => {
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    act(() => {
      useSessionStore.setState({
        items: [{ key: "k1", kind: "user", text: "做一页落地页", timestamp: 1 }],
      });
    });

    expect(document.querySelector(".hero-wrap")).toBeNull();
    expect(document.querySelector(".stream")).not.toHaveAttribute("hidden");
    expect(screen.getByText("做一页落地页")).toBeInTheDocument();
  });

  test("顶栏：收起 / 展开项目栏", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);

    const toggle = document.getElementById("railToggle") as HTMLElement;
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(useUiStore.getState().railCollapsed).toBe(true);
    expect(document.getElementById("app")).toHaveClass("is-rail-collapsed");
  });

  test("顶栏：主题按钮在浅色 / 深色之间切，并写到 localStorage", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);

    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    await user.click(document.getElementById("themeBtn") as HTMLElement);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(document.documentElement).toHaveClass("dark");
    expect(window.localStorage.getItem("studio:theme")).toBe("dark");
  });

  test("顶栏：设置按钮打开设置面板，Esc 关闭", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);

    await user.click(document.getElementById("settingsBtn") as HTMLElement);
    expect(document.getElementById("settings")).toHaveClass("is-open");
    await user.keyboard("{Escape}");
    expect(document.getElementById("settings")).not.toHaveClass("is-open");
  });

  test("顶栏：演示状态切换驱动右侧面板", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);

    await user.click(document.querySelector('[data-set-state="drafts"]') as HTMLElement);
    expect(useUiStore.getState().demoState).toBe("drafts");
    expect(useUiStore.getState().tab).toBe("drafts");
    expect(document.getElementById("app")).toHaveAttribute("data-state", "drafts");
    expect(document.querySelector('[data-panel="drafts"]')).not.toHaveAttribute("hidden");
  });

  test("Toast：两个 store 的提示共用一个位置（uiStore 优先）", () => {
    stubEventSource();
    bootOk();
    render(<App />);

    act(() => {
      useSessionStore.setState({ toast: "会话提示" });
    });
    expect(document.getElementById("toast")).toHaveTextContent("会话提示");

    act(() => {
      useUiStore.getState().showToast("界面提示");
    });
    expect(document.getElementById("toast")).toHaveTextContent("界面提示");
  });

  test("发消息端到端：输入 → Enter → 乐观上屏 → POST", async () => {
    const user = userEvent.setup();
    stubEventSource();
    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
      if (String(url).endsWith("/messages")) return json({ ok: true, running: true });
      return json({ id: "s1", revision: 1, running: false, messages: [], pendingChoices: [] });
    });
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    await user.type(prompt(), "做一页落地页");
    await user.keyboard("{Enter}");

    expect(screen.getByText("做一页落地页")).toBeInTheDocument();
    expect(screen.getByText("发送中…")).toBeInTheDocument();
    const send = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    expect(JSON.parse(String(send?.[1]?.body))).toEqual({ text: "做一页落地页", policy: "followUp" });
  });

  test("SSE 推来事件 → 界面跟着变（运行状态 + 工具卡片）", async () => {
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
    const source = FakeEventSource.last();

    act(() => {
      source.open(1);
      source.push({ id: 1, sessionId: "s1", ts: Date.now(), event: { type: "run_start", sessionId: "s1", model: "m" } });
      source.push({
        id: 2,
        sessionId: "s1",
        ts: Date.now(),
        event: { type: "tool_start", toolCallId: "t1", toolName: "write_file", args: { path: "index.html" } },
      });
    });

    expect(document.getElementById("statusText")).toHaveTextContent("正在生成");
    expect(screen.getByText("write_file")).toBeInTheDocument();
    expect(stream().querySelector(".tool-state")).toHaveTextContent("进行中");
  });

  test("放大预览浮层：打开后渲染 iframe，Esc 关闭", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);

    act(() => {
      useUiStore.getState().openModal();
    });
    expect(document.getElementById("modal")).toHaveClass("is-open");
    expect(document.getElementById("modalFrame")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(document.getElementById("modal")).not.toHaveClass("is-open");
  });

  test("401 统一拦截：注册后 fetch 401 会调它", async () => {
    stubEventSource();
    const onUnauthorized = vi.fn();
    const { setUnauthorizedHandler } = await import("../store/api.ts");
    setUnauthorizedHandler(onUnauthorized);
    stubFetch(() => json({ error: "未登录" }, 401));

    render(<App />);
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
    setUnauthorizedHandler(undefined);
  });
});
