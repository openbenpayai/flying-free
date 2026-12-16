/**
 * 目录选择器（`CwdPicker.tsx`）：真实目录浏览（`/api/fs/dirs`）、面包屑、新建目录、选择、Esc 两级关闭、首次引导。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { CwdPicker } from "./CwdPicker.tsx";
import { json, stubFetch } from "../test/helpers.ts";
import { useSessionStore } from "../store/sessionStore.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore } from "../store/uiStore.ts";

const entry = (path: string): HTMLElement => document.querySelector(`[data-dir="${path}"]`) as HTMLElement;
const crumb = (path: string): HTMLElement => document.querySelector(`[data-crumb="${path}"]`) as HTMLElement;
const pathInput = (): HTMLInputElement => document.getElementById("pickerPath") as HTMLInputElement;
const current = (): HTMLElement => document.getElementById("pickerCurrent") as HTMLElement;

const ui = (fn: () => void): void => {
  act(fn);
};

/** 假文件系统：只有 /work 下有东西。 */
const fakeFs = () =>
  stubFetch((url, init) => {
    if (String(url) === "/api/fs/dirs" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { path: string; name: string };
      return json({ path: `${body.path}/${body.name}` }, 201);
    }
    if (String(url) === "/api/settings" && init?.method === "PATCH") {
      return json({ workCwd: "/work", projectId: null, defaultModel: null, disabledTools: [], endpoints: [] });
    }
    if (String(url) === "/api/projects") return json({ projects: [] });

    const path = decodeURIComponent(String(url).split("path=")[1] ?? "");
    if (path === "/work") {
      return json({
        path: "/work",
        parent: "/",
        dirs: [
          { name: "p1", note: "3 项", project: true },
          { name: "notes", note: "2 项" },
        ],
      });
    }
    if (path === "/work/p1") return json({ path: "/work/p1", parent: "/work", dirs: [] });
    if (path === "/work/新项目") return json({ path: "/work/新项目", parent: "/work", dirs: [] });
    if (path === "/") return json({ path: "/", parent: null, dirs: [{ name: "work", note: "2 项" }] });
    return json({ error: `目录不存在：${path}` }, 404);
  });

describe("CwdPicker", () => {
  beforeEach(() => {
    fakeFs();
  });

  test("默认关闭", () => {
    render(<CwdPicker />);
    expect(document.getElementById("picker")).not.toHaveClass("is-open");
    expect(document.getElementById("cwdGate")).not.toHaveClass("is-open");
  });

  test("打开时读当前目录，列出子目录并标出项目", async () => {
    ui(() => {
      useStudioStore.setState({ settings: { workCwd: "/work", projectId: null, defaultModel: null, disabledTools: [], maxTurns: 60, endpoints: [] } });
      useUiStore.getState().openPicker("/work");
    });
    render(<CwdPicker />);

    expect(document.getElementById("picker")).toHaveClass("is-open");
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));
    expect(pathInput().value).toBe("/work");
    expect(current()).toHaveTextContent("/work");
    expect(entry("/work/p1")).toHaveClass("is-project");
    expect(entry("/work/p1")).toHaveTextContent("3 项");
  });

  test("点子目录进入；面包屑可跳回上级", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/work"));
    render(<CwdPicker />);
    await waitFor(() => expect(entry("/work/p1")).toBeInTheDocument());

    await user.click(entry("/work/p1"));
    await waitFor(() => expect(current()).toHaveTextContent("/work/p1"));
    expect(screen.getByText(/这个目录下没有子目录/)).toBeInTheDocument();

    await user.click(crumb("/work"));
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));
  });

  test("上级按钮：根目录禁用", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/"));
    render(<CwdPicker />);
    await waitFor(() => expect(entry("/work")).toBeInTheDocument());

    expect(document.getElementById("pickerUp")).toBeDisabled();
    await user.click(entry("/work"));
    await waitFor(() => expect(document.getElementById("pickerUp")).toBeEnabled());
  });

  test("输入路径回车跳转；不存在的路径显示错误且不跳转", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/work"));
    render(<CwdPicker />);
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));

    await user.clear(pathInput());
    await user.type(pathInput(), "/nope{Enter}");
    await waitFor(() => expect(document.getElementById("pickerError")).toHaveTextContent("目录不存在：/nope"));
    expect(useUiStore.getState().pickerPath).toBe("/work");
  });

  test("新建目录：POST 之后进入新目录并提示", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/work"));
    render(<CwdPicker />);
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));

    await user.click(document.getElementById("pickerNew") as HTMLElement);
    expect(document.getElementById("pickerCreate")).not.toHaveAttribute("hidden");

    await user.type(document.getElementById("pickerCreateName") as HTMLInputElement, "新项目");
    await user.click(document.getElementById("pickerCreateOk") as HTMLElement);

    await waitFor(() => expect(useUiStore.getState().pickerPath).toBe("/work/新项目"));
    expect(document.getElementById("pickerCreate")).toHaveAttribute("hidden");
    expect(useStudioStore.getState().toast).toBe("已创建 新项目");
  });

  test("新建目录：空名字不创建", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/work"));
    render(<CwdPicker />);
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));

    await user.click(document.getElementById("pickerNew") as HTMLElement);
    await user.click(document.getElementById("pickerCreateOk") as HTMLElement);
    expect(document.getElementById("pickerCreate")).not.toHaveAttribute("hidden");
  });

  test("选择此文件夹：写进设置并关闭选择器与引导", async () => {
    const user = userEvent.setup();
    ui(() => {
      useUiStore.getState().openCwdGate();
      useUiStore.getState().openPicker("/work");
    });
    render(<CwdPicker />);
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));

    await user.click(document.getElementById("pickerSelect") as HTMLElement);

    await waitFor(() => expect(useStudioStore.getState().settings?.workCwd).toBe("/work"));
    expect(useUiStore.getState().pickerOpen).toBe(false);
    expect(useUiStore.getState().cwdGateOpen).toBe(false);
    expect(useStudioStore.getState().toast).toBe("工作目录已保存：/work");
    // 换目录后没有"当前项目"：会话也退回草稿态，不留旧目录的会话
    expect(useStudioStore.getState().drafting).toBe(true);
    expect(useSessionStore.getState().sessionId).toBeNull();
  });

  test("Esc：先关新建目录小框，再关选择器", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker("/work"));
    render(<CwdPicker />);
    await waitFor(() => expect(document.querySelectorAll(".picker-entry")).toHaveLength(2));

    await user.click(document.getElementById("pickerNew") as HTMLElement);
    await user.keyboard("{Escape}");
    expect(useUiStore.getState().pickerCreateOpen).toBe(false);
    expect(useUiStore.getState().pickerOpen).toBe(true);

    await user.keyboard("{Escape}");
    expect(useUiStore.getState().pickerOpen).toBe(false);
  });

  test("首次进入的引导：点「选择目录」关掉引导并打开选择器", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openCwdGate());
    render(<CwdPicker />);

    expect(document.getElementById("cwdGate")).toHaveClass("is-open");
    await user.click(document.getElementById("cwdGateChoose") as HTMLElement);

    expect(useUiStore.getState().cwdGateOpen).toBe(false);
    expect(useUiStore.getState().pickerOpen).toBe(true);
  });
});
