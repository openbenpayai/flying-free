/**
 * 阶段条（`StageBar.tsx`）：阶段状态取自项目的 workflow（当前 / 已完成 / 未开始），
 * 运行状态优先级：真实会话在跑 → 挂起的选择 → bootError → 重连中 → 读取失败 → 就绪。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StageBar } from "./StageBar.tsx";
import { connectSession, json, projectSnapshot, projectSummary, stubFetch } from "../../test/helpers.ts";
import { STAGES } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const step = (key: string): HTMLElement => document.querySelector(`[data-stage="${key}"]`) as HTMLElement;
const statusText = (): HTMLElement => document.getElementById("statusText") as HTMLElement;
const pill = (): HTMLElement => document.getElementById("statusPill") as HTMLElement;

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({
      project: projectSnapshot({ project: projectSummary(), ...patch }) as never,
      loading: false,
      error: null,
    });
  });
};

describe("StageBar", () => {
  beforeEach(() => {
    connectSession();
    stubFetch(() => json({}));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("渲染五个阶段，没有项目时全部未开始", () => {
    act(() => {
      useStudioStore.setState({ project: null, loading: false });
    });
    render(<StageBar />);
    expect(document.querySelectorAll(".step")).toHaveLength(STAGES.length);
    for (const stage of STAGES) {
      expect(step(stage.key)).toHaveClass("is-pending");
    }
    expect(statusText()).toHaveTextContent("未选择项目");
    expect(document.getElementById("titleText")).toHaveTextContent("未命名项目");
  });

  test("项目标题与阶段来自项目快照", () => {
    setProject({ project: projectSummary({ title: "咖啡新品上市页" }), workflow: { stage: "generate", completed: ["brief", "directions"], artifacts: {}, updatedAt: "" } });
    render(<StageBar />);

    expect(document.getElementById("titleText")).toHaveTextContent("咖啡新品上市页");
    expect(step("brief")).toHaveClass("is-done");
    expect(step("directions")).toHaveClass("is-done");
    expect(step("generate")).toHaveClass("is-current");
    expect(step("revise")).toHaveClass("is-pending");
    expect(statusText()).toHaveTextContent("就绪");
  });

  test("已完成阶段显示对勾；产物推出来的完成也算", () => {
    setProject({ workflow: { stage: "deliver", completed: ["brief", "directions", "generate", "revise"], artifacts: {}, updatedAt: "" } });
    const { container } = render(<StageBar />);
    expect(step("brief").querySelector("svg")).not.toBeNull();
    expect(container.querySelectorAll(".step.is-done")).toHaveLength(4);
    expect(step("deliver")).toHaveClass("is-current");
  });

  test("运行中：显示「正在生成 · Ns」并每秒刷新，同时出现停止按钮", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    setProject();
    act(() => {
      useSessionStore.setState({ running: true, runStartedAt: Date.now() });
    });
    render(<StageBar />);

    expect(statusText()).toHaveTextContent("正在生成 · 0s");
    expect(pill()).toHaveClass("is-running");
    expect(document.getElementById("headStopBtn")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(statusText()).toHaveTextContent("正在生成 · 3s");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(statusText()).toHaveTextContent("正在生成 · 1m 3s");
  });

  test("挂起的选择优先于就绪：等待选择", () => {
    setProject();
    act(() => {
      useSessionStore.setState({
        running: false,
        choices: { c1: { toolCallId: "c1", question: "?", allowMultiple: false, options: [], resolved: false } },
      });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("等待选择");
    expect(pill()).toHaveClass("is-warn");
  });

  test("bootError：未连接后端", () => {
    setProject();
    act(() => {
      useSessionStore.setState({ bootError: "fetch failed", connection: "closed" });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("未连接后端");
  });

  test("重连中：显示「重连中…」", () => {
    setProject();
    act(() => {
      useSessionStore.setState({ connection: "reconnecting" });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("重连中…");
  });

  test("读取项目失败：显示读取失败", () => {
    act(() => {
      useStudioStore.setState({ project: null, loading: false, error: "炸了" });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("读取项目失败");
    expect(document.getElementById("metaState")).toHaveTextContent("读取失败");
  });

  test("点阶段：切右侧页签；点到还没开始的阶段额外提示", async () => {
    const user = userEvent.setup();
    setProject({ workflow: { stage: "brief", completed: [], artifacts: {}, updatedAt: "" } });
    render(<StageBar />);

    await user.click(step("directions"));
    expect(useUiStore.getState().tab).toBe("drafts");
    expect(useStudioStore.getState().toast).toBe("这一阶段还没开始");

    await user.click(step("brief"));
    expect(useUiStore.getState().tab).toBe("stage");
  });

  test("五个阶段的顺序与名字对齐服务端状态机（brief · directions · generate · revise · deliver）", () => {
    expect(STAGES.map((stage) => stage.key)).toEqual(["brief", "directions", "generate", "revise", "deliver"]);
  });

  describe("阶段动作按钮", () => {
    const actionBody = (fetchMock: ReturnType<typeof stubFetch>) =>
      fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith("/actions"))
        .map(([, init]) => JSON.parse(String(init?.body)));

    test("简报阶段：确认需求 / 直接给方向；点击走 actions 并重拉项目快照", async () => {
      const user = userEvent.setup();
      setProject({ workflow: { stage: "brief", completed: [], artifacts: {}, updatedAt: "" } });
      const fetchMock = stubFetch((url) =>
        String(url).endsWith("/actions") ? json({ ok: true, stage: "directions" }) : json(projectSnapshot({ project: projectSummary({ id: "p1" }) })),
      );
      render(<StageBar />);

      expect(document.querySelector('[data-action="confirm_brief"]')).not.toBeNull();
      expect(document.querySelector('[data-action="skip_brief"]')).not.toBeNull();

      await user.click(screen.getByRole("button", { name: "确认需求" }));
      expect(actionBody(fetchMock)).toEqual([{ type: "confirm_brief" }]);
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/projects/"))).toBe(true);
    });

    test("方向阶段只给「再来一批」；生成 / 修改 / 交付阶段没有动作按钮", () => {
      setProject({ workflow: { stage: "directions", completed: ["brief"], artifacts: {}, updatedAt: "" } });
      const { unmount } = render(<StageBar />);
      expect(document.querySelector('[data-action="request_more_directions"]')).not.toBeNull();
      expect(document.querySelector('[data-action="confirm_brief"]')).toBeNull();
      unmount();

      for (const stage of ["generate", "revise", "deliver"]) {
        setProject({ workflow: { stage, completed: [], artifacts: {}, updatedAt: "" } });
        const view = render(<StageBar />);
        expect(document.getElementById("stageActions"), stage).toBeNull();
        view.unmount();
      }
    });

    test("没有会话（后端未连接）时不显示动作按钮", () => {
      act(() => useSessionStore.setState({ sessionId: null }));
      setProject({ workflow: { stage: "brief", completed: [], artifacts: {}, updatedAt: "" } });
      render(<StageBar />);
      expect(document.getElementById("stageActions")).toBeNull();
    });

    test("服务端 409：toast 显示服务端文案，按钮恢复可点", async () => {
      const user = userEvent.setup();
      setProject({ workflow: { stage: "brief", completed: [], artifacts: {}, updatedAt: "" } });
      stubFetch(() => json({ error: "只能在「简报」阶段确认需求，当前是「方向」" }, 409));
      render(<StageBar />);

      await user.click(screen.getByRole("button", { name: "确认需求" }));
      expect(useStudioStore.getState().toast).toMatch(/只能在「简报」阶段/);
      expect(screen.getByRole("button", { name: "确认需求" })).toBeEnabled();
    });
  });

  test("重命名：window.prompt 取消时不动，确认时 PATCH 项目", async () => {
    const user = userEvent.setup();
    setProject();
    const prompt = vi.spyOn(window, "prompt");
    const fetchMock = stubFetch(() => json({ id: "p1", title: "咖啡上市页", archived: false }));
    render(<StageBar />);

    prompt.mockReturnValueOnce(null);
    await user.click(document.getElementById("titleBtn") as HTMLElement);
    expect(useStudioStore.getState().project?.project.title).toBe("咖啡新品上市页");

    prompt.mockReturnValueOnce("  咖啡上市页  ");
    await user.click(document.getElementById("titleBtn") as HTMLElement);
    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/projects/p1" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ title: "咖啡上市页" });
    await vi.waitFor(() => expect(useStudioStore.getState().project?.project.title).toBe("咖啡上市页"));
  });

  test("重命名：空字符串不改名", async () => {
    const user = userEvent.setup();
    setProject();
    vi.spyOn(window, "prompt").mockReturnValue("   ");
    const fetchMock = stubFetch(() => json({}));
    render(<StageBar />);

    await user.click(document.getElementById("titleBtn") as HTMLElement);
    expect(useStudioStore.getState().project?.project.title).toBe("咖啡新品上市页");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("没有项目时标题按钮禁用", () => {
    act(() => {
      useStudioStore.setState({ project: null, loading: false });
    });
    render(<StageBar />);
    expect(document.getElementById("titleBtn")).toBeDisabled();
  });
});
