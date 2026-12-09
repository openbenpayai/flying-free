/**
 * 导出卡（`ExportBar.tsx`）：idle → busy（进度 + 阶段）→ done（切回页面）。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ExportBar } from "./ExportBar.tsx";
import { useUiStore } from "../../store/uiStore.ts";

describe("ExportBar", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("hidden 时整块不显示", () => {
    render(<ExportBar hidden />);
    expect(document.getElementById("exportCard")).toHaveAttribute("hidden");
  });

  test("idle：只有「导出视频」按钮", () => {
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: /导出视频/ })).toBeInTheDocument();
    expect(document.getElementById("exportBusy")).toBeNull();
    expect(document.getElementById("exportDone")).toBeNull();
  });

  test("点击开始导出：进度条推进，阶段文字跟着进度走，到 100% 收成「导出完成」", () => {
    vi.useFakeTimers();
    render(<ExportBar />);

    act(() => {
      document.getElementById("exportBtn")?.click();
    });
    expect(useUiStore.getState().exportPhase).toBe("busy");
    expect(document.getElementById("exportPhase")).toHaveTextContent("正在截帧 0 / 180 · 0%");

    act(() => {
      vi.advanceTimersByTime(140 * 10); // +40%
    });
    expect(useUiStore.getState().exportProgress).toBe(40);
    expect(document.getElementById("exportPhase")).toHaveTextContent("正在截帧 72 / 180 · 40%");
    expect(document.getElementById("exportBar")).toHaveStyle({ width: "40%" });

    act(() => {
      vi.advanceTimersByTime(140 * 4); // → 56%，进入「合成」
    });
    expect(document.getElementById("exportPhase")).toHaveTextContent("正在合成画面");
    const steps = [...document.querySelectorAll("#exportSteps span")].map((node) => node.className);
    expect(steps[0]).toBe("is-done");
    expect(steps[1]).toBe("is-current");

    act(() => {
      vi.advanceTimersByTime(140 * 11); // 冲过 100%
    });
    expect(useUiStore.getState().exportPhase).toBe("done");
    expect(screen.getByRole("button", { name: /导出完成 · index\.mp4/ })).toBeInTheDocument();
    // 完成后画布自动切成成片
    expect(useUiStore.getState().canvasMode).toBe("video");
  });

  test("busy 时再点开始不重启（startExport 幂等）", () => {
    act(() => {
      useUiStore.getState().startExport();
      useUiStore.setState({ exportProgress: 30 });
    });
    useUiStore.getState().startExport();
    expect(useUiStore.getState().exportProgress).toBe(30);
  });

  test("done：点「导出完成」切回页面预览并复位", async () => {
    const user = userEvent.setup();
    act(() => {
      useUiStore.getState().finishExport();
    });
    render(<ExportBar />);

    await user.click(screen.getByRole("button", { name: /导出完成/ }));
    expect(useUiStore.getState().exportPhase).toBe("idle");
    expect(useUiStore.getState().exportProgress).toBe(0);
    expect(useUiStore.getState().canvasMode).toBe("page");
    expect(useUiStore.getState().toast).toBe("已切回页面预览");
  });
});
