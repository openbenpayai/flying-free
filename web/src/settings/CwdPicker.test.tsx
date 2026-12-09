/**
 * 目录选择器（`CwdPicker.tsx`）：导航、面包屑、新建目录、选择、Esc 两级关闭、首次进入的引导。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { CwdPicker } from "./CwdPicker.tsx";
import { useUiStore } from "../store/uiStore.ts";

const entry = (path: string): HTMLElement => document.querySelector(`[data-dir="${path}"]`) as HTMLElement;
const crumb = (path: string): HTMLElement => document.querySelector(`[data-crumb="${path}"]`) as HTMLElement;
const pathInput = (): HTMLInputElement => document.getElementById("pickerPath") as HTMLInputElement;
const current = (): HTMLElement => document.getElementById("pickerCurrent") as HTMLElement;

/** 外部改 uiStore（openPicker / openCwdGate）也要走 act。 */
const ui = (fn: () => void): void => {
  act(fn);
};

describe("CwdPicker", () => {
  test("默认关闭", () => {
    render(<CwdPicker />);
    expect(document.getElementById("picker")).not.toHaveClass("is-open");
    expect(document.getElementById("cwdGate")).not.toHaveClass("is-open");
  });

  test("打开时从当前工作目录起步，列表是它的子目录", () => {
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    expect(document.getElementById("picker")).toHaveClass("is-open");
    expect(pathInput().value).toBe("/Users/wangruoxing/code/flying-free-projects");
    expect(current()).toHaveTextContent("~/code/flying-free-projects");
    expect(document.querySelectorAll(".picker-entry")).toHaveLength(5);
  });

  test("点子目录进入；面包屑可跳回上级", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    // 当前在 flying-free-projects，用面包屑回到 code
    await user.click(crumb("/Users/wangruoxing/code"));
    expect(current()).toHaveTextContent("~/code");
    expect(document.querySelectorAll(".picker-entry")).toHaveLength(4);

    // 再点子目录进去
    await user.click(entry("/Users/wangruoxing/code/flying-free-projects"));
    expect(current()).toHaveTextContent("~/code/flying-free-projects");
    expect(pathInput().value).toBe("/Users/wangruoxing/code/flying-free-projects");

    await user.click(crumb("/Users/wangruoxing"));
    expect(current()).toHaveTextContent("~");
  });

  test("上级按钮：根目录禁用", async () => {
    const user = userEvent.setup();
    ui(() => {
      useUiStore.getState().openPicker();
      useUiStore.setState({ pickerPath: "/" });
    });
    render(<CwdPicker />);

    const up = document.getElementById("pickerUp") as HTMLElement;
    expect(up).toBeDisabled();
    expect(document.querySelectorAll(".picker-entry")).toHaveLength(8);

    await user.click(entry("/Users"));
    expect(document.getElementById("pickerUp")).toBeEnabled();
  });

  test("输入路径回车跳转；不存在的路径只提示，不跳转", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    await user.clear(pathInput());
    await user.type(pathInput(), "/Users/wangruoxing/Documents{Enter}");
    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/Documents");
    expect(screen.getByText(/这个目录下没有子目录/)).toBeInTheDocument();

    await user.clear(pathInput());
    await user.type(pathInput(), "/nope{Enter}");
    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/Documents");
    expect(useUiStore.getState().toast).toBe("原型演示：找不到 /nope");
  });

  test("输入 ~ 开头会展开成绝对路径", async () => {
    const user = userEvent.setup();
    useUiStore.getState().openPicker();
    render(<CwdPicker />);

    await user.clear(pathInput());
    await user.type(pathInput(), "~/code{Enter}");
    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/code");
  });

  test("新建目录：出现在列表里并成为当前目录", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    await user.click(document.getElementById("pickerNew") as HTMLElement);
    expect(document.getElementById("pickerCreate")).not.toHaveAttribute("hidden");

    await user.type(document.getElementById("pickerCreateName") as HTMLInputElement, "新项目");
    await user.click(document.getElementById("pickerCreateOk") as HTMLElement);

    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/code/flying-free-projects/新项目");
    expect(current()).toHaveTextContent("~/code/flying-free-projects/新项目");
    expect(document.getElementById("pickerCreate")).toHaveAttribute("hidden");
    expect(useUiStore.getState().toast).toBe("已创建 新项目");
  });

  test("新建目录：空名字不创建", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    await user.click(document.getElementById("pickerNew") as HTMLElement);
    await user.click(document.getElementById("pickerCreateOk") as HTMLElement);
    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/code/flying-free-projects");
  });

  test("选择此文件夹：写进工作目录并关闭", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    await user.click(crumb("/Users/wangruoxing"));
    await user.click(entry("/Users/wangruoxing/Documents"));
    await user.click(document.getElementById("pickerSelect") as HTMLElement);

    expect(useUiStore.getState().workCwd).toBe("/Users/wangruoxing/Documents");
    expect(useUiStore.getState().pickerOpen).toBe(false);
    expect(useUiStore.getState().toast).toBe("工作目录已保存：~/Documents");
  });

  test("假文件系统只到 projects 这一层：再往下的目录只提示，进不去", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

    await user.click(entry("/Users/wangruoxing/code/flying-free-projects/flying-free-0312-4f2a"));
    expect(useUiStore.getState().pickerPath).toBe("/Users/wangruoxing/code/flying-free-projects");
    expect(useUiStore.getState().toast).toBe("原型演示：找不到 ~/code/flying-free-projects/flying-free-0312-4f2a");
  });

  test("Esc：先关新建目录小框，再关选择器", async () => {
    const user = userEvent.setup();
    ui(() => useUiStore.getState().openPicker());
    render(<CwdPicker />);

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
