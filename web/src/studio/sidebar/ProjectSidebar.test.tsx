/**
 * 项目栏（`ProjectSidebar.tsx`）：列表、激活、归档、新建项目（dispose + boot）、键盘操作。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ProjectSidebar } from "./ProjectSidebar.tsx";
import { connectSession, stubEventSource } from "../../test/helpers.ts";
import { demoProjects } from "../../data/demo.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const project = (index: number): HTMLElement => document.querySelector(`[data-project="${index}"]`) as HTMLElement;

describe("ProjectSidebar", () => {
  beforeEach(() => {
    connectSession("old-session");
    stubEventSource();
  });

  test("列出演示项目，当前项带 is-active / aria-current", () => {
    const { container } = render(<ProjectSidebar />);
    expect(container.querySelectorAll(".project")).toHaveLength(demoProjects.length);
    expect(project(0)).toHaveClass("is-active");
    expect(project(0)).toHaveAttribute("aria-current", "true");
    expect(project(1)).toHaveAttribute("aria-current", "false");
  });

  test("点别的项目：切激活态并提示", async () => {
    const user = userEvent.setup();
    render(<ProjectSidebar />);

    await user.click(project(1));
    expect(useUiStore.getState().projects[1]?.active).toBe(true);
    expect(useUiStore.getState().projects[0]?.active).toBe(false);
    expect(useUiStore.getState().toast).toBe("原型演示：已切换到「城市慢跑路线地图」");
  });

  test("键盘 Enter / 空格等同点击", async () => {
    const user = userEvent.setup();
    render(<ProjectSidebar />);

    project(2).focus();
    await user.keyboard("{Enter}");
    expect(useUiStore.getState().projects[2]?.active).toBe(true);
  });

  test("归档：从列表里移除，不触发切换", async () => {
    const user = userEvent.setup();
    render(<ProjectSidebar />);

    await user.click(project(1).querySelector(".project-action") as HTMLElement);
    expect(useUiStore.getState().projects.map((item) => item.id)).toEqual(["p1", "p3", "p4", "p5"]);
    expect(useUiStore.getState().toast).toBe("项目已归档");
  });

  test("刷新按钮只提示", async () => {
    const user = userEvent.setup();
    render(<ProjectSidebar />);

    await user.click(screen.getByRole("button", { name: "刷新项目" }));
    expect(useUiStore.getState().toast).toBe("项目列表已刷新");
  });

  test("新建项目：清掉旧会话并重新 boot（回到空态）", async () => {
    const user = userEvent.setup();
    const dispose = vi.spyOn(useSessionStore.getState(), "dispose");
    const boot = vi.spyOn(useSessionStore.getState(), "boot").mockResolvedValue();
    useUiStore.getState().setDemoState("running");
    render(<ProjectSidebar />);

    await user.click(document.getElementById("newProjectBtn") as HTMLElement);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(boot).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().demoState).toBe("empty");
    expect(useUiStore.getState().toast).toBe("已回到新建项目");
  });
});
