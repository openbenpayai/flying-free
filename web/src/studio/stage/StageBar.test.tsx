/**
 * 阶段条（`StageBar.tsx`）：阶段状态（当前 / 已完成 / 未开始）、运行状态优先级、重命名、阶段点击。
 *
 * 优先级（实现里的顺序）：真实会话在跑 → 挂起的选择 → bootError → 重连中 → 演示状态。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StageBar } from "./StageBar.tsx";
import { connectSession } from "../../test/helpers.ts";
import { STAGES } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const step = (key: string): HTMLElement => document.querySelector(`[data-stage="${key}"]`) as HTMLElement;
const statusText = (): HTMLElement => document.getElementById("statusText") as HTMLElement;
const pill = (): HTMLElement => document.getElementById("statusPill") as HTMLElement;

describe("StageBar", () => {
  beforeEach(() => {
    connectSession();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("渲染五个阶段，演示首屏时全部未开始", () => {
    render(<StageBar />);
    expect(document.querySelectorAll(".step")).toHaveLength(STAGES.length);
    for (const stage of STAGES) {
      expect(step(stage.key)).toHaveClass("is-pending");
    }
    expect(statusText()).toHaveTextContent("就绪");
  });

  test("真实阶段（stage_changed）优先于演示状态", () => {
    act(() => {
      useSessionStore.setState({ stage: "directions" });
    });
    render(<StageBar />);

    expect(step("brief")).toHaveClass("is-done");
    expect(step("research")).toHaveClass("is-done");
    expect(step("directions")).toHaveClass("is-current");
    expect(step("revise")).toHaveClass("is-pending");
  });

  test("未知阶段退回演示状态", () => {
    act(() => {
      useSessionStore.setState({ stage: "not-a-stage" });
    });
    render(<StageBar />);
    for (const stage of STAGES) expect(step(stage.key)).toHaveClass("is-pending");
  });

  test("已完成阶段显示对勾", () => {
    act(() => {
      useSessionStore.setState({ stage: "deliver" });
    });
    const { container } = render(<StageBar />);
    expect(step("brief").querySelector("svg")).not.toBeNull();
    expect(container.querySelectorAll(".step.is-done")).toHaveLength(4);
    expect(step("deliver")).toHaveClass("is-current");
  });

  test("运行中：显示「正在生成 · Ns」并每秒刷新", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    act(() => {
      useSessionStore.setState({ running: true, runStartedAt: Date.now() });
    });
    render(<StageBar />);

    expect(statusText()).toHaveTextContent("正在生成 · 0s");
    expect(pill()).toHaveClass("is-running");

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(statusText()).toHaveTextContent("正在生成 · 3s");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(statusText()).toHaveTextContent("正在生成 · 1m 3s");
  });

  test("挂起的选择优先于演示状态：等待选择", () => {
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

  test("bootError：未连接后端 + 元信息切到「演示模式」", () => {
    act(() => {
      useSessionStore.setState({ bootError: "fetch failed", connection: "closed" });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("未连接后端");
    expect(document.getElementById("metaState")).toHaveTextContent("演示模式");
  });

  test("重连中：显示「重连中…」", () => {
    act(() => {
      useSessionStore.setState({ connection: "reconnecting" });
    });
    render(<StageBar />);
    expect(statusText()).toHaveTextContent("重连中…");
  });

  test("点阶段：切右侧页签；点到还没开始的阶段额外提示", async () => {
    const user = userEvent.setup();
    act(() => {
      useSessionStore.setState({ stage: "brief" });
    });
    render(<StageBar />);

    await user.click(step("research"));
    expect(useUiStore.getState().tab).toBe("research");
    expect(useUiStore.getState().toast).toBe("这一阶段还没开始");

    await user.click(step("brief"));
    expect(useUiStore.getState().tab).toBe("stage");
  });

  test("重命名：window.prompt 取消时不动，确认时写进 uiStore", async () => {
    const user = userEvent.setup();
    const prompt = vi.spyOn(window, "prompt");
    render(<StageBar />);

    prompt.mockReturnValueOnce(null);
    await user.click(document.getElementById("titleBtn") as HTMLElement);
    expect(useUiStore.getState().title).toBe("未命名项目");

    prompt.mockReturnValueOnce("  咖啡上市页  ");
    await user.click(document.getElementById("titleBtn") as HTMLElement);
    expect(useUiStore.getState().title).toBe("咖啡上市页");
    expect(useUiStore.getState().toast).toBe("已重命名");
  });

  test("重命名：空字符串不改名", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "prompt").mockReturnValue("   ");
    render(<StageBar />);

    await user.click(document.getElementById("titleBtn") as HTMLElement);
    expect(useUiStore.getState().title).toBe("未命名项目");
  });
});
