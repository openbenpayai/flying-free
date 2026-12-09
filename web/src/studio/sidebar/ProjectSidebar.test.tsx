/**
 * 项目栏（`ProjectSidebar.tsx`）：真实项目列表、切换项目（dispose + boot）、归档、新建项目、刷新。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ProjectSidebar } from "./ProjectSidebar.tsx";
import { connectSession, json, projectSnapshot, projectSummary, settings, stubEventSource, stubFetch } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const project = (index: number): HTMLElement => document.querySelector(`[data-project="${index}"]`) as HTMLElement;

const seed = (projects = [projectSummary()], active: string | null = "p1"): void => {
  act(() => {
    useStudioStore.setState({
      settings: settings() as never,
      projects: projects as never,
      project: (active === null ? null : projectSnapshot({ project: projectSummary({ id: active }) })) as never,
      loading: false,
    });
  });
};

describe("ProjectSidebar", () => {
  beforeEach(() => {
    connectSession("old-session");
    stubEventSource();
    stubFetch((url) => {
      if (String(url).startsWith("/api/projects/")) return json(projectSnapshot({ project: projectSummary({ id: "p2", title: "第二个" }) }));
      if (String(url) === "/api/settings") return json(settings({ projectId: "p2" }));
      return json({});
    });
  });

  test("列出项目，当前项带 is-active / aria-current", () => {
    seed([
      projectSummary(),
      projectSummary({ id: "p2", title: "城市慢跑路线地图", hasVideo: true, stage: "deliver" as const }),
    ]);
    render(<ProjectSidebar />);

    expect(document.querySelectorAll(".project")).toHaveLength(2);
    expect(project(0)).toHaveClass("is-active");
    expect(project(0)).toHaveAttribute("aria-current", "true");
    expect(project(1)).toHaveAttribute("aria-current", "false");
    expect(project(1).querySelector(".project-tag")).toHaveTextContent("MP4");
    expect(project(1).querySelector(".project-sub")).toHaveTextContent("导出");
  });

  test("点别的项目：切项目快照 + 换会话", async () => {
    const user = userEvent.setup();
    seed([projectSummary(), projectSummary({ id: "p2", title: "第二个" })]);
    const dispose = vi.spyOn(useSessionStore.getState(), "dispose");
    const boot = vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    render(<ProjectSidebar />);

    await user.click(project(1));

    await vi.waitFor(() => expect(useStudioStore.getState().project?.project.id).toBe("p2"));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(boot).toHaveBeenCalledWith({ sessionId: null, projectId: "p2" });
  });

  test("点当前项目不做任何事", async () => {
    const user = userEvent.setup();
    seed();
    const boot = vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    render(<ProjectSidebar />);

    await user.click(project(0));
    expect(boot).not.toHaveBeenCalled();
  });

  test("键盘 Enter / 空格等同点击", async () => {
    const user = userEvent.setup();
    seed([projectSummary(), projectSummary({ id: "p2" })]);
    vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    render(<ProjectSidebar />);

    project(1).focus();
    await user.keyboard("{Enter}");
    await vi.waitFor(() => expect(useStudioStore.getState().project?.project.id).toBe("p2"));
  });

  test("归档：写服务端并从列表移除，不触发切换", async () => {
    const user = userEvent.setup();
    seed([projectSummary(), projectSummary({ id: "p2" })]);
    const fetchMock = stubFetch(() => json({ id: "p2", title: "第二个", archived: true }));
    const boot = vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    render(<ProjectSidebar />);

    await user.click(project(1).querySelector(".project-action") as HTMLElement);

    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/projects/p2" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ archived: true });
    await vi.waitFor(() => expect(useStudioStore.getState().projects.map((item) => item.id)).toEqual(["p1"]));
    expect(useStudioStore.getState().toast).toBe("项目已归档");
    expect(boot).not.toHaveBeenCalled();
  });

  test("刷新按钮重拉项目列表", async () => {
    const user = userEvent.setup();
    seed();
    const fetchMock = stubFetch(() => json({ projects: [projectSummary(), projectSummary({ id: "p3" })] }));
    render(<ProjectSidebar />);

    await user.click(screen.getByRole("button", { name: "刷新项目" }));
    await vi.waitFor(() => expect(useStudioStore.getState().projects).toHaveLength(2));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects");
  });

  test("新建项目：POST 建项目后 dispose + boot", async () => {
    const user = userEvent.setup();
    seed();
    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/projects" && !url.toString().includes("?")) return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      return json({ projects: [] });
    });
    const dispose = vi.spyOn(useSessionStore.getState(), "dispose");
    const boot = vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    render(<ProjectSidebar />);

    await user.click(document.getElementById("newProjectBtn") as HTMLElement);

    await vi.waitFor(() => expect(useStudioStore.getState().toast).toBe("已新建项目"));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(boot).toHaveBeenCalledWith({ sessionId: null });
  });

  test("没有工作目录：新建禁用，空态给「选择工作目录」入口", async () => {
    const user = userEvent.setup();
    act(() => {
      useStudioStore.setState({ settings: settings({ workCwd: null }) as never, projects: [], project: null, loading: false });
    });
    render(<ProjectSidebar />);

    expect(document.getElementById("newProjectBtn")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "选择工作目录" }));
    expect(useUiStore.getState().pickerOpen).toBe(true);
  });

  test("运行中的项目标 is-running", () => {
    seed();
    useSessionStore.setState({ running: true });
    render(<ProjectSidebar />);
    expect(project(0)).toHaveClass("is-running");
    expect(project(0).querySelector(".project-sub")).toHaveTextContent("运行中");
  });
});
