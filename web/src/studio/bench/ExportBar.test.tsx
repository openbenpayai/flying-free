/**
 * 导出卡（`ExportBar.tsx`）：后端没有导出能力——有 index.mp4 给下载，没有就只发消息给 agent。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { ExportBar } from "./ExportBar.tsx";
import { connectSession, json, projectSnapshot, stubFetch } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot(patch) as never, loading: false });
  });
};

describe("ExportBar", () => {
  test("hidden 时整块不显示", () => {
    render(<ExportBar hidden />);
    expect(document.getElementById("exportCard")).toHaveAttribute("hidden");
  });

  test("没有成片：说明尚未接入，页面没生成时按钮禁用", () => {
    connectSession();
    setProject();
    render(<ExportBar />);
    expect(document.getElementById("exportMeta")).toHaveTextContent("尚未接入自动导出");
    expect(screen.getByRole("button", { name: "请 agent 导出成片" })).toBeDisabled();
    expect(screen.getByText(/服务端还没有接入渲染器/)).toBeInTheDocument();
  });

  test("有页面：点击把导出需求发给 agent", async () => {
    const user = userEvent.setup();
    connectSession();
    setProject({ page: "index.html" });
    const fetchMock = stubFetch(() => json({ ok: true, running: true }));
    render(<ExportBar />);

    await user.click(screen.getByRole("button", { name: "请 agent 导出成片" }));
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    expect(JSON.parse(String(call?.[1]?.body)).text).toContain("index.mp4");
  });

  test("运行中不能重复发", () => {
    connectSession();
    setProject({ page: "index.html" });
    useSessionStore.setState({ running: true });
    render(<ExportBar />);
    expect(screen.getByRole("button", { name: "请 agent 导出成片" })).toBeDisabled();
  });

  test("有 index.mp4：给下载链接，不再显示发消息按钮", () => {
    setProject({ page: "index.html", video: "index.mp4" });
    render(<ExportBar />);

    expect(document.getElementById("exportMeta")).toHaveTextContent("index.mp4 已生成");
    const link = screen.getByRole("link", { name: /下载 index\.mp4/ });
    expect(link).toHaveAttribute("href", "/api/projects/p1/raw/index.mp4?download=1");
    expect(link).toHaveAttribute("download", "index.mp4");
    expect(screen.queryByRole("button", { name: "请 agent 导出成片" })).toBeNull();
  });
});
