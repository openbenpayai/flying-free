/**
 * `App.tsx` / `AppShell.tsx` 冒烟：整棵组件树能挂起来，bootstrap + boot 会跑，Toast / 主题 / 浮层都在。
 *
 * 这是"页面测试"的兜底：单组件都测过了，这里保证拼在一起不炸。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { App } from "./App.tsx";
import { bootstrapBody, FakeEventSource, json, stubEventSource, stubFetch, template } from "../test/helpers.ts";
import { useSessionStore } from "../store/sessionStore.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore } from "../store/uiStore.ts";

/** 整棵树里设置 / 目录浮层也挂在 DOM 上（靠 CSS 显隐），所以输入框和按钮按 id 取。 */
const prompt = (): HTMLTextAreaElement => document.getElementById("prompt") as HTMLTextAreaElement;
const generateButton = (): HTMLButtonElement => document.getElementById("generateBtn") as HTMLButtonElement;
const stream = (): HTMLElement => document.querySelector(".stream") as HTMLElement;

const snapshot = { id: "s1", projectId: "p1", projectDir: "/work/p1", revision: 1, running: false, messages: [], pendingChoices: [] };

const bootOk = (patch: Record<string, unknown> = {}) =>
  stubFetch((url) => {
    if (String(url) === "/api/bootstrap") return json(bootstrapBody(patch));
    if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p1", projectDir: "/work/p1", workCwd: "/work", model: "m", provider: "anthropic", revision: 1 });
    if (String(url).startsWith("/api/sessions/")) return json(snapshot);
    if (String(url).startsWith("/api/fs/dirs")) {
      const path = decodeURIComponent(String(url).split("path=")[1] ?? "/work");
      return json({ path, parent: path === "/" ? null : "/", dirs: path === "/work" ? [{ name: "p1", note: "3 项", project: true }] : [] });
    }
    return json({});
  });

/** 全新状态：没有当前项目、也没记住会话 → 进草稿态，不建会话；后面可以建项目、发消息。 */
const bootFresh = (patch: Record<string, unknown> = {}) =>
  stubFetch((url, init) => {
    if (String(url) === "/api/bootstrap") {
      return json(bootstrapBody({ settings: { ...bootstrapBody().settings, projectId: null }, projects: [], project: null, ...patch }));
    }
    if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
    if (String(url) === "/api/settings") return json({ ...bootstrapBody().settings, projectId: "p-new" });
    if (String(url) === "/api/projects/p-new") {
      return json({ ...bootstrapBody().project, project: { ...bootstrapBody().project.project, id: "p-new" } });
    }
    if (String(url) === "/api/projects") return json({ projects: [] });
    if (String(url) === "/api/sessions" && init?.method === "POST") {
      return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", workCwd: "/work", model: "m", provider: "anthropic", revision: 1 });
    }
    if (String(url).endsWith("/messages")) return json({ ok: true, running: true });
    if (String(url).startsWith("/api/sessions/")) return json({ ...snapshot, id: "s-new", projectId: "p-new", projectDir: "/work/p-new" });
    return json({});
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

  test("启动：先 bootstrap，再接上服务端给的会话", async () => {
    stubEventSource();
    bootOk();
    render(<App />);

    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
    expect(useStudioStore.getState().settings?.workCwd).toBe("/work");
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.last().url).toBe("/api/sessions/s1/events");
  });

  test("后端没起：bootstrap 失败时显示读取失败，输入框不可用", async () => {
    stubEventSource();
    stubFetch(() => json({ error: "fetch failed" }, 502));
    render(<App />);

    await waitFor(() => expect(useStudioStore.getState().error).toBe("fetch failed"));
    expect(document.getElementById("statusText")).toHaveTextContent("读取项目失败");
  });

  test("没选工作目录：弹出目录引导，不建会话", async () => {
    stubEventSource();
    const fetchMock = bootOk({ settings: { ...bootstrapBody().settings, workCwd: null, projectId: null }, projects: [], project: null });
    render(<App />);

    await waitFor(() => expect(document.getElementById("cwdGate")).toHaveClass("is-open"));
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sessions")).toBe(false);
  });

  test("首屏：真实会话没消息时显示 hero，对话流隐藏", async () => {
    stubEventSource();
    bootOk();
    render(<App />);

    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));
    expect(document.querySelector(".hero-wrap")).toBeInTheDocument();
    expect(stream()).toHaveAttribute("hidden");
    // 已有项目：模板只在新建项目时绑定，所以这里不出模板卡
    expect(document.querySelectorAll(".suggestion")).toHaveLength(0);
    expect(document.querySelector(".hero-note")).toBeInTheDocument();
  });

  test("全新状态：草稿态直接可发（不用先点「新建项目」）", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootFresh();
    render(<App />);
    await waitFor(() => expect(useStudioStore.getState().drafting).toBe(true));

    await user.type(prompt(), "做一页落地页");
    expect(generateButton()).toBeEnabled();
  });

  test("全新状态：首屏显示模板库；点模板卡 → 预填示例需求 + 绑定，发送时随项目落盘", async () => {
    const user = userEvent.setup();
    stubEventSource();
    const fetchMock = bootFresh({ templates: [template(), template({ id: "data-story", title: "数据故事短片", canvas: "9:16" })] });
    render(<App />);
    await waitFor(() => expect(useStudioStore.getState().drafting).toBe(true));

    expect(document.querySelectorAll(".suggestion")).toHaveLength(2);
    // 草稿态不建会话
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sessions")).toBe(false);

    await user.click(document.querySelectorAll(".suggestion")[0] as HTMLElement);
    expect(prompt().value).toBe(template().prompt);
    expect(useStudioStore.getState().pickedTemplate?.id).toBe("event-invite");
    expect(document.getElementById("templateChip")).toHaveTextContent("活动邀请卡");

    await user.click(generateButton());
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/messages"))).toBe(true));
    const created = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/projects" && init?.method === "POST");
    // 原样发的是模板的示例需求：标题用模板名，模板与画幅随项目落盘
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({ title: "活动邀请卡", template: "event-invite", canvas: "1:1" });
    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    // 发出去的消息是完整的示例需求，文末带一行模板标记（气泡里显示成模板标签）
    const sentText = JSON.parse(String(sent?.[1]?.body)).text as string;
    expect(sentText).toContain(template().prompt);
    expect(sentText).toContain("模板（已绑定到项目）：event-invite · 活动邀请卡 · 1:1");
    // 发出去之后输入台上那条模板就没了（气泡里有标签，落盘在项目里）
    expect(document.getElementById("templateChip")).toBeNull();
  });

  test("选完工作目录：直接进入草稿态，模板库可用", async () => {
    const user = userEvent.setup();
    stubEventSource();
    stubFetch((url, init) => {
      if (String(url) === "/api/bootstrap") {
        return json(
          bootstrapBody({
            settings: { ...bootstrapBody().settings, workCwd: null, projectId: null },
            projects: [],
            project: null,
            templates: [template()],
          }),
        );
      }
      if (String(url).startsWith("/api/fs/dirs")) return json({ path: "/work", parent: "/", dirs: [] });
      if (String(url) === "/api/settings" && init?.method === "PATCH") {
        return json({ ...bootstrapBody().settings, workCwd: "/work", projectId: null });
      }
      if (String(url) === "/api/projects") return json({ projects: [] });
      return json({});
    });
    render(<App />);

    await waitFor(() => expect(document.getElementById("cwdGate")).toHaveClass("is-open"));
    await user.click(document.getElementById("cwdGateChoose") as HTMLElement);
    await waitFor(() => expect(document.getElementById("picker")).toHaveClass("is-open"));
    await user.click(document.getElementById("pickerSelect") as HTMLElement);

    await waitFor(() => expect(useStudioStore.getState().drafting).toBe(true));
    expect(useSessionStore.getState().sessionId).toBe(null);
    expect(document.querySelectorAll(".suggestion")).toHaveLength(1);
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
    expect(stream()).not.toHaveAttribute("hidden");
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

  test("顶栏：工作目录按钮显示当前目录并打开选择器", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useStudioStore.getState().settings?.workCwd).toBe("/work"));

    expect(document.getElementById("cwdBtn")).toHaveTextContent("/work");
    await user.click(document.getElementById("cwdBtn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("picker")).toHaveClass("is-open"));
    // 打开即开始读目录；当前目录显示的是服务端返回的规范路径
    await waitFor(() => expect(document.getElementById("pickerCurrent")).toHaveTextContent("/work"));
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

  test("项目栏：列出 bootstrap 给的项目，当前项目带 is-active", async () => {
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useStudioStore.getState().projects).toHaveLength(1));

    expect(document.querySelectorAll(".project")).toHaveLength(1);
    expect(document.querySelector(".project")).toHaveClass("is-active");
    expect(document.querySelector(".project-title")).toHaveTextContent("咖啡新品上市页");
  });

  test("Toast：三个 store 的提示共用一个位置（uiStore 优先）", async () => {
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    act(() => {
      useStudioStore.getState().showToast("项目提示");
    });
    expect(document.getElementById("toast")).toHaveTextContent("项目提示");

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
      if (String(url) === "/api/bootstrap") return json(bootstrapBody());
      if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p1", projectDir: "/work/p1", workCwd: "/work", model: "m", provider: "anthropic", revision: 1 });
      if (String(url).endsWith("/messages")) return json({ ok: true, running: true });
      return json(snapshot);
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
    expect(stream().querySelector(".tool-name")).toHaveTextContent("write_file");
    expect(stream().querySelector(".tool-state")).toHaveTextContent("进行中");
  });

  test("project_changed 事件 → 合并后重拉一次项目快照", async () => {
    stubEventSource();
    bootOk();
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/projects/p1") return json({ ...bootstrapBody().project, page: "index.html" });
      return json({});
    });
    const source = FakeEventSource.last();
    act(() => {
      source.open(1);
      source.push({ id: 1, sessionId: "s1", ts: Date.now(), event: { type: "project_changed" } });
      source.push({ id: 2, sessionId: "s1", ts: Date.now(), event: { type: "project_changed" } });
    });

    await waitFor(() => expect(useStudioStore.getState().project?.page).toBe("index.html"));
    // 两条事件只触发一次拉取（120ms 合并窗口）
    const refreshCalls = fetchMock.mock.calls.filter(([url]) => String(url) === "/api/projects/p1");
    expect(refreshCalls.length).toBe(1);
  });

  test("放大预览浮层：打开后渲染 iframe，Esc 关闭", async () => {
    const user = userEvent.setup();
    stubEventSource();
    bootOk({ project: { ...bootstrapBody().project, page: "index.html" } });
    render(<App />);
    await waitFor(() => expect(useSessionStore.getState().sessionId).toBe("s1"));

    act(() => {
      useUiStore.getState().openModal();
    });
    expect(document.getElementById("modal")).toHaveClass("is-open");
    expect(document.getElementById("modalFrame")).toHaveAttribute("src", "/api/projects/p1/raw/index.html");

    await user.keyboard("{Escape}");
    expect(document.getElementById("modal")).not.toHaveClass("is-open");
  });

  test("401：弹出访问令牌引导（TokenGate 接管 401 拦截）", async () => {
    stubEventSource();
    stubFetch(() => json({ error: "需要访问令牌" }, 401));

    render(<App />);
    await waitFor(() => expect(document.getElementById("tokenGate")).toHaveClass("is-open"));
    expect(document.getElementById("tokenGateInput")).toBeInTheDocument();
  });
});
