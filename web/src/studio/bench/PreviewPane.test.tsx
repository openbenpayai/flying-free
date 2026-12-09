/**
 * 预览舞台（`PreviewPane.tsx`）：首屏占位、页面 / 成片切换、逐帧、播放、「改这帧」填输入框。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PreviewStage } from "./PreviewPane.tsx";
import { FRAMES, useUiStore } from "../../store/uiStore.ts";

const count = (): HTMLElement => document.getElementById("playerCount") as HTMLElement;
const tick = (index: number): HTMLElement => document.querySelector(`#playerTrack [data-frame="${index}"]`) as HTMLElement;

describe("PreviewStage", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("首屏（演示 empty）：只显示占位，舞台与播放器隐藏", () => {
    render(<PreviewStage />);
    expect(document.getElementById("canvasEmpty")).not.toHaveAttribute("hidden");
    expect(document.getElementById("previewBox")).toHaveAttribute("hidden");
    expect(document.getElementById("player")).toHaveAttribute("hidden");
    expect(document.getElementById("canvasTitle")).toHaveTextContent("成品预览");
  });

  test("有作品时：舞台与播放器出现，占位消失", () => {
    act(() => {
      useUiStore.getState().setDemoState("preview");
    });
    render(<PreviewStage />);
    expect(document.getElementById("canvasEmpty")).toHaveAttribute("hidden");
    expect(document.getElementById("previewBox")).not.toHaveAttribute("hidden");
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.html");
    expect(count()).toHaveTextContent(`帧 1 / ${FRAMES}`);
  });

  test("页面 / 成片切换：URL 与 iframe 内容跟着变", async () => {
    const user = userEvent.setup();
    act(() => {
      useUiStore.getState().setDemoState("preview");
    });
    render(<PreviewStage />);

    await user.click(document.querySelector('[data-canvas="video"]') as HTMLElement);
    expect(useUiStore.getState().canvasMode).toBe("video");
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.mp4");
    expect(document.getElementById("previewFrame")).toHaveAttribute("srcdoc", expect.stringContaining("index.mp4 · 30fps"));

    await user.click(document.querySelector('[data-canvas="page"]') as HTMLElement);
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.html");
  });

  test("点帧条跳帧并停掉播放；已播放到的帧都标成 is-current", async () => {
    const user = userEvent.setup();
    act(() => {
      useUiStore.getState().setDemoState("preview");
      useUiStore.setState({ playing: true });
    });
    render(<PreviewStage />);

    await user.click(tick(3));
    expect(useUiStore.getState().frameIndex).toBe(3);
    expect(useUiStore.getState().playing).toBe(false);
    expect(count()).toHaveTextContent("帧 4 / 6");
    expect(tick(0)).toHaveClass("is-current");
    expect(tick(3)).toHaveClass("is-current");
    expect(tick(4)).not.toHaveClass("is-current");
  });

  test("播放：900ms 一帧，到最后一帧自动停", () => {
    vi.useFakeTimers();
    act(() => {
      useUiStore.getState().setDemoState("preview");
    });
    render(<PreviewStage />);

    act(() => {
      document.getElementById("playBtn")?.click();
    });
    expect(useUiStore.getState().playing).toBe(true);

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(useUiStore.getState().frameIndex).toBe(1);

    act(() => {
      vi.advanceTimersByTime(900 * (FRAMES - 1));
    });
    expect(useUiStore.getState().frameIndex).toBe(FRAMES - 1);
    expect(useUiStore.getState().playing).toBe(false);
  });

  test("在最后一帧点播放：从头开始", () => {
    act(() => {
      useUiStore.getState().setDemoState("preview");
      useUiStore.setState({ frameIndex: FRAMES - 1 });
    });
    render(<PreviewStage />);

    act(() => {
      document.getElementById("playBtn")?.click();
    });
    expect(useUiStore.getState().frameIndex).toBe(0);
    expect(useUiStore.getState().playing).toBe(true);
  });

  test("setFrame 夹在 [0, FRAMES-1] 内", () => {
    useUiStore.getState().setFrame(-5);
    expect(useUiStore.getState().frameIndex).toBe(0);
    useUiStore.getState().setFrame(99);
    expect(useUiStore.getState().frameIndex).toBe(FRAMES - 1);
  });

  test("「改这帧」把带帧号的文案填进输入框", async () => {
    const user = userEvent.setup();
    act(() => {
      useUiStore.getState().setDemoState("preview");
    });
    render(<PreviewStage />);

    await user.click(tick(2));
    await user.click(document.getElementById("askFrameBtn") as HTMLElement);

    expect(useUiStore.getState().draftPrompt).toBe("关于第 3 帧：");
    expect(useUiStore.getState().toast).toBe("已填入输入框");
  });

  test("选中方向后标题与 URL 跟着变", () => {
    act(() => {
      useUiStore.getState().setDemoState("preview");
      useUiStore.setState({ picked: "b", previewDraft: "b" });
    });
    render(<PreviewStage />);
    expect(document.getElementById("canvasTitle")).toHaveTextContent("草稿 B 预览");
    expect(document.getElementById("frameUrl")).toHaveTextContent("drafts/b.html");
  });

  test("无障碍：播放按钮与帧条都有可读名字", () => {
    act(() => {
      useUiStore.getState().setDemoState("preview");
    });
    render(<PreviewStage />);
    expect(screen.getByRole("button", { name: "播放或暂停" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^第 \d 帧$/ })).toHaveLength(FRAMES);
  });
});
