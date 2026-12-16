/**
 * 导出卡（`ExportBar.tsx`）：画幅选择、开始 / 取消导出、进度、实测规格、下载入口。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { ExportBar } from "./ExportBar.tsx";
import { connectSession, json, projectSnapshot, projectSummary, stubFetch } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot(patch) as never, loading: false });
  });
};

const withStage = (stage: string, patch: Record<string, unknown> = {}): void => {
  const base = projectSnapshot(patch);
  setProject({ ...patch, workflow: { ...base.workflow, stage } });
};

const bodyOf = (fetchMock: ReturnType<typeof stubFetch>, suffix: string) => {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix));
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
};

describe("ExportBar", () => {
  beforeEach(() => {
    useSessionStore.setState({ exportJob: null, exportResult: null, exportError: null });
    useStudioStore.setState({ render: null });
  });

  test("hidden 时整块不显示", () => {
    render(<ExportBar hidden />);
    expect(document.getElementById("exportCard")).toHaveAttribute("hidden");
  });

  test("没有页面：按钮禁用并说明先生成 page.html", () => {
    connectSession();
    withStage("revise");
    render(<ExportBar />);
    expect(document.getElementById("exportMeta")).toHaveTextContent("还没有页面");
    expect(screen.getByRole("button", { name: "导出成片" })).toBeDisabled();
    expect(screen.getByText("先生成 page.html")).toBeInTheDocument();
  });

  test("阶段不对（需求 / 选稿）：禁用并说明先推进阶段", () => {
    connectSession();
    withStage("brief", { page: "page.html" });
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: "导出成片" })).toBeDisabled();
    expect(screen.getByText(/进入「生成」或「预览」阶段后再导出/)).toBeInTheDocument();
  });

  test("有页面且在预览阶段：选画幅后点「导出成片」→ start_export，立刻进入导出中", async () => {
    const user = userEvent.setup();
    connectSession();
    withStage("revise", { page: "page.html" });
    const fetchMock = stubFetch(() => json({ ok: true, jobId: "j1", stage: "deliver" }));
    render(<ExportBar />);

    await user.click(document.querySelector('[data-canvas-ratio="9:16"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "导出成片" }));

    expect(bodyOf(fetchMock, "/actions")).toEqual({ type: "start_export", canvas: "9:16" });
    expect(useSessionStore.getState().exportJob).toMatchObject({ phase: "preflight" });
    expect(screen.getByRole("button", { name: "取消导出" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导出成片" })).toBeNull();
  });

  test("画幅是单选组：默认 16:9，点选后只有它选中；导出中整组禁用", async () => {
    const user = userEvent.setup();
    connectSession();
    withStage("revise", { page: "page.html" });
    render(<ExportBar />);

    expect(screen.getByRole("radiogroup", { name: "画幅" })).toBeInTheDocument();
    const wide = document.querySelector('[data-canvas-ratio="16:9"]') as HTMLElement;
    const square = document.querySelector('[data-canvas-ratio="1:1"]') as HTMLElement;
    expect(wide).toHaveAttribute("aria-checked", "true");
    expect(square).toHaveAttribute("aria-checked", "false");

    await user.click(square);
    expect(square).toHaveAttribute("aria-checked", "true");
    expect(wide).toHaveAttribute("aria-checked", "false");

    act(() => useSessionStore.setState({ exportJob: { phase: "render", done: 1, total: 10, text: "渲染 1 / 10 帧" } }));
    expect(square).toBeDisabled();
  });

  test("画幅默认跟着项目走（建项目时随模板定下）；手动选过就按手动选的，换项目回到新项目的画幅", async () => {
    const user = userEvent.setup();
    connectSession();
    withStage("revise", { page: "page.html", project: projectSummary({ canvas: "9:16" }) });
    render(<ExportBar />);

    expect(document.querySelector('[data-canvas-ratio="9:16"]')).toHaveAttribute("aria-checked", "true");
    expect(document.querySelector('[data-canvas-ratio="16:9"]')).toHaveAttribute("aria-checked", "false");

    await user.click(document.querySelector('[data-canvas-ratio="1:1"]') as HTMLElement);
    expect(document.querySelector('[data-canvas-ratio="1:1"]')).toHaveAttribute("aria-checked", "true");

    act(() => {
      useStudioStore.setState({ project: projectSnapshot({ project: projectSummary({ id: "p2", canvas: "4:5" }) }) as never });
    });
    expect(document.querySelector('[data-canvas-ratio="4:5"]')).toHaveAttribute("aria-checked", "true");
    expect(document.querySelector('[data-canvas-ratio="1:1"]')).toHaveAttribute("aria-checked", "false");
  });

  test("导出中：显示进度条与文案，可取消", async () => {
    const user = userEvent.setup();
    connectSession();
    withStage("deliver", { page: "page.html" });
    const fetchMock = stubFetch(() => json({ ok: true }));
    act(() => useSessionStore.setState({ exportJob: { phase: "render", done: 30, total: 120, text: "渲染 30 / 120 帧" } }));
    render(<ExportBar />);

    expect(document.getElementById("exportMeta")).toHaveTextContent("渲染 30 / 120 帧");
    const progress = document.getElementById("exportProgress") as HTMLProgressElement;
    expect(progress.value).toBe(30);
    expect(progress.max).toBe(120);

    await user.click(screen.getByRole("button", { name: "取消导出" }));
    expect(bodyOf(fetchMock, "/actions")).toEqual({ type: "cancel_export" });
  });

  test("导出完成：显示实测规格与下载入口", () => {
    connectSession();
    withStage("revise", { page: "page.html", video: "年度报告.mp4" });
    act(() =>
      useSessionStore.setState({
        exportResult: { mp4: "年度报告.mp4", width: 1080, height: 1920, fps: 30, durationMs: 12_000, totalFrames: 360, bytes: 2_097_152, warnings: [] },
      }),
    );
    render(<ExportBar />);

    expect(document.getElementById("exportSpec")).toHaveTextContent("1080×1920 · 12.0 秒 · 360 帧 · 2.0 MB");
    expect(document.getElementById("exportMeta")).toHaveTextContent("年度报告.mp4 已生成");
    const link = screen.getByRole("link", { name: /下载 年度报告\.mp4/ });
    expect(link).toHaveAttribute("href", `/api/projects/p1/raw/${encodeURIComponent("年度报告.mp4")}?download=1`);
  });

  test("导出失败：显示错误（带安装建议），可以重试", () => {
    connectSession();
    withStage("revise", { page: "page.html" });
    act(() => useSessionStore.setState({ exportError: "导出需要的外部依赖缺失：ffmpeg\nffmpeg：brew install ffmpeg" }));
    render(<ExportBar />);
    expect(document.getElementById("exportError")).toHaveTextContent("brew install ffmpeg");
    expect(screen.getByRole("button", { name: "导出成片" })).toBeEnabled();
  });

  test("服务端拒绝（409）：toast 与错误行都有，按钮恢复可点", async () => {
    const user = userEvent.setup();
    connectSession();
    withStage("revise", { page: "page.html" });
    stubFetch(() => json({ error: "export_busy：这个项目正在导出" }, 409));
    render(<ExportBar />);

    await user.click(screen.getByRole("button", { name: "导出成片" }));
    expect(useSessionStore.getState().exportJob).toBeNull();
    expect(useSessionStore.getState().exportError).toMatch(/export_busy/);
    expect(useSessionStore.getState().toast).toMatch(/export_busy/);
    expect(screen.getByRole("button", { name: "导出成片" })).toBeEnabled();
  });

  test("没有会话（后端未连接）时不能导出", () => {
    useSessionStore.setState({ sessionId: null });
    withStage("revise", { page: "page.html" });
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: "导出成片" })).toBeDisabled();
  });

  test("启动自检缺依赖：按钮禁用，并直接说缺什么、怎么装（不用等导出失败）", () => {
    connectSession();
    withStage("revise", { page: "page.html" });
    act(() =>
      useStudioStore.setState({
        render: { ok: false, missing: [{ name: "ffmpeg", hint: "安装 ffmpeg：macOS `brew install ffmpeg`" }] },
      }),
    );
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: "导出成片" })).toBeDisabled();
    expect(screen.getByText(/导出成片需要本机装好 ffmpeg/)).toBeInTheDocument();
    expect(screen.getByText(/brew install ffmpeg/)).toBeInTheDocument();
  });

  test("自检通过：不影响导出", () => {
    connectSession();
    withStage("revise", { page: "page.html" });
    act(() => useStudioStore.setState({ render: { ok: true, missing: [] } }));
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: "导出成片" })).toBeEnabled();
  });
});
