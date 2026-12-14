/**
 * 预览舞台（`PreviewPane.tsx`）：没有产出时占位；有 index.html / index.mp4 时指向真实文件；
 * 草稿预览；页面 / 成片切换；「改这帧」填输入框。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { PreviewStage } from "./PreviewPane.tsx";
import { projectSnapshot } from "../../test/helpers.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot(patch) as never, loading: false });
    useUiStore.setState({ canvas: null, canvasMode: "page" });
  });
};

describe("PreviewStage", () => {
  test("还没有产出：只显示占位，舞台与播放器隐藏", () => {
    setProject();
    render(<PreviewStage />);
    expect(document.getElementById("canvasEmpty")).not.toHaveAttribute("hidden");
    expect(document.getElementById("previewBox")).toHaveAttribute("hidden");
    expect(document.getElementById("player")).toHaveAttribute("hidden");
    expect(document.getElementById("canvasTitle")).toHaveTextContent("成品预览");
  });

  test("读取中：占位显示读取提示", () => {
    act(() => {
      useStudioStore.setState({ project: null, loading: true });
    });
    render(<PreviewStage />);
    expect(document.getElementById("canvasEmpty")).toHaveTextContent("正在读取项目…");
  });

  test("有 index.html：iframe 指向项目里的真实文件", () => {
    setProject({ page: "index.html" });
    render(<PreviewStage />);

    expect(document.getElementById("canvasEmpty")).toHaveAttribute("hidden");
    expect(document.getElementById("previewBox")).not.toHaveAttribute("hidden");
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.html");
    expect(document.getElementById("previewFrame")).toHaveAttribute("src", "/api/projects/p1/raw/index.html");
    expect(document.getElementById("player")).toHaveAttribute("hidden");
  });

  test("只有 index.mp4：自动切到成片，用 <video> 播放", () => {
    setProject({ video: "index.mp4" });
    render(<PreviewStage />);

    expect(useUiStore.getState().canvasMode).toBe("video");
    expect(document.getElementById("previewVideo")).toHaveAttribute("src", "/api/projects/p1/raw/index.mp4");
    expect(document.getElementById("canvasTitle")).toHaveTextContent("成片播放");
    expect(document.getElementById("player")).not.toHaveAttribute("hidden");
  });

  test("页面 / 成片都有：切换按钮可用，URL 与媒体跟着变", async () => {
    const user = userEvent.setup();
    setProject({ page: "index.html", video: "index.mp4" });
    render(<PreviewStage />);

    await user.click(document.querySelector('[data-canvas="video"]') as HTMLElement);
    expect(useUiStore.getState().canvasMode).toBe("video");
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.mp4");
    expect(document.getElementById("previewVideo")).toBeInTheDocument();

    await user.click(document.querySelector('[data-canvas="page"]') as HTMLElement);
    expect(document.getElementById("frameUrl")).toHaveTextContent("index.html");
    expect(document.getElementById("previewFrame")).toBeInTheDocument();
  });

  test("只有页面时「成片」按钮禁用", () => {
    setProject({ page: "index.html" });
    render(<PreviewStage />);
    expect(document.querySelector('[data-canvas="video"]')).toBeDisabled();
    expect(document.querySelector('[data-canvas="page"]')).toBeEnabled();
  });

  test("只有页面时：禁用的「成片」外面带提示（禁用按钮自己接不到鼠标事件）", () => {
    setProject({ page: "index.html" });
    render(<PreviewStage />);
    const video = document.querySelector('[data-canvas="video"]') as HTMLElement;
    expect(video.closest(".seg-item")).toHaveAttribute("title", "还没有成片，先在下方导出");
    expect((document.querySelector('[data-canvas="page"]') as HTMLElement).closest(".seg-item")).not.toHaveAttribute("title");
  });

  test("外框条「放大预览」按钮打开浮层", async () => {
    const user = userEvent.setup();
    setProject({ page: "index.html" });
    render(<PreviewStage />);

    expect(useUiStore.getState().modalOpen).toBe(false);
    await user.click(document.getElementById("previewZoom") as HTMLElement);
    expect(useUiStore.getState().modalOpen).toBe(true);
  });

  test("双击页面打开浮层，单击不触发（单击留给页面自己）", () => {
    setProject({ page: "index.html" });
    render(<PreviewStage />);

    const frame = document.getElementById("previewFrame") as HTMLIFrameElement;
    act(() => {
      frame.dispatchEvent(new Event("load"));
    });
    const doc = frame.contentDocument;
    expect(doc).not.toBeNull();

    act(() => {
      doc?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useUiStore.getState().modalOpen).toBe(false);

    act(() => {
      doc?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(useUiStore.getState().modalOpen).toBe(true);
  });

  test("草稿页改过（文件戳变了）：草稿预览重新加载", () => {
    const files = (mtime: number) => [{ path: "drafts/b.html", name: "b.html", type: "file" as const, bytes: 20, mtime }];
    setProject({ page: "index.html", files: files(1000) });
    act(() => {
      useUiStore.getState().setCanvas({ kind: "draft", draftId: "b", path: "drafts/b.html" });
    });
    render(<PreviewStage />);
    const before = document.getElementById("previewFrame")?.getAttribute("src");
    expect(before).toBe("/api/projects/p1/raw/drafts/b.html?v=1000-20%3A0");

    act(() => {
      useStudioStore.setState({ project: projectSnapshot({ page: "index.html", files: files(2000) }) as never });
    });
    expect(document.getElementById("previewFrame")?.getAttribute("src")).toBe(
      "/api/projects/p1/raw/drafts/b.html?v=2000-20%3A0",
    );
  });

  test("草稿预览：标题带字母，iframe 指向草稿文件", () => {
    setProject({ page: "index.html" });
    act(() => {
      useUiStore.getState().setCanvas({ kind: "draft", draftId: "b", path: "drafts/b.html" });
    });
    render(<PreviewStage />);

    expect(document.getElementById("canvasTitle")).toHaveTextContent("草稿 B 预览");
    expect(document.getElementById("frameUrl")).toHaveTextContent("drafts/b.html");
    expect(document.getElementById("previewFrame")).toHaveAttribute("src", "/api/projects/p1/raw/drafts/b.html");
  });

  test("成品出现后，草稿预览会被成品替掉（目标不留在不存在的文件上）", () => {
    setProject({ page: "index.html" });
    act(() => {
      useUiStore.getState().setCanvas({ kind: "page", path: "index.html" });
    });
    render(<PreviewStage />);
    expect(document.getElementById("previewFrame")).toHaveAttribute("src", "/api/projects/p1/raw/index.html");
  });

  test("「改这帧」把文案填进输入框", async () => {
    const user = userEvent.setup();
    setProject({ video: "index.mp4" });
    render(<PreviewStage />);

    await user.click(document.getElementById("askFrameBtn") as HTMLElement);
    expect(useUiStore.getState().draftPrompt).toBe("关于这一帧：");
    expect(useUiStore.getState().toast).toBe("已填入输入框");
  });

  test("页面改完（版本戳变了）：iframe 地址跟着换，浏览器才会重新加载", () => {
    setProject({ page: "index.html", pageVersion: "1000-120" });
    render(<PreviewStage />);
    const frame = document.getElementById("previewFrame");
    expect(frame).toHaveAttribute("src", "/api/projects/p1/raw/index.html?v=1000-120%3A0");

    // 同一个路径、新版本戳 = 新 URL → React 换 src → iframe 重新加载
    act(() => {
      useStudioStore.setState({ project: projectSnapshot({ page: "index.html", pageVersion: "2000-140" }) as never });
    });
    expect(document.getElementById("previewFrame")).toHaveAttribute("src", "/api/projects/p1/raw/index.html?v=2000-140%3A0");
  });

  test("手动刷新：版本戳没变也换地址强制重载，并显示更新状态", async () => {
    const user = userEvent.setup();
    setProject({ page: "index.html", pageVersion: "1000-120" });
    render(<PreviewStage />);

    const before = document.getElementById("previewFrame")?.getAttribute("src");
    await user.click(document.getElementById("previewReload") as HTMLElement);
    const after = document.getElementById("previewFrame")?.getAttribute("src");
    expect(after).not.toBe(before);
    expect(after).toBe("/api/projects/p1/raw/index.html?v=1000-120%3A1");
    expect(document.getElementById("previewStatus")).toHaveTextContent("更新中…");
  });

  test("有 previewBase 时走预览通道：页面里的相对资源才带着凭据", () => {
    setProject({ page: "index.html", pageVersion: "1000-120", previewBase: "/preview/k1/p1" });
    render(<PreviewStage />);
    expect(document.getElementById("previewFrame")).toHaveAttribute(
      "src",
      "/preview/k1/p1/index.html?v=1000-120%3A0",
    );
  });

  test("成片版本变了：<video> 地址也换", () => {
    setProject({ video: "index.mp4", videoVersion: "5000-900" });
    render(<PreviewStage />);
    expect(document.getElementById("previewVideo")).toHaveAttribute("src", "/api/projects/p1/raw/index.mp4?v=5000-900%3A0");
  });

  test("无障碍：切换按钮有可读名字", () => {
    setProject({ page: "index.html", video: "index.mp4" });
    render(<PreviewStage />);
    expect(screen.getByRole("button", { name: "页面" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "成片" })).toBeInTheDocument();
  });
});
