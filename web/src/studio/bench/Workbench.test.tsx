/**
 * 工作台（`Workbench.tsx`）：四个页签的显隐、原始数据抽屉。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { Workbench } from "./Workbench.tsx";
import { useUiStore } from "../../store/uiStore.ts";

const panel = (id: string): HTMLElement => document.querySelector(`[data-panel="${id}"]`) as HTMLElement;
const tab = (id: string): HTMLElement => document.querySelector(`[data-tab="${id}"]`) as HTMLElement;

describe("Workbench", () => {
  test("四个页签，默认只显示「画布」", () => {
    render(<Workbench />);
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(panel("stage")).not.toHaveAttribute("hidden");
    expect(panel("research")).toHaveAttribute("hidden");
    expect(panel("drafts")).toHaveAttribute("hidden");
    expect(panel("files")).toHaveAttribute("hidden");
    expect(tab("stage")).toHaveAttribute("aria-selected", "true");
  });

  test("点页签切换面板与 aria-selected", async () => {
    const user = userEvent.setup();
    render(<Workbench />);

    await user.click(tab("files"));
    expect(useUiStore.getState().tab).toBe("files");
    expect(panel("files")).not.toHaveAttribute("hidden");
    expect(panel("stage")).toHaveAttribute("hidden");
    expect(tab("files")).toHaveAttribute("aria-selected", "true");
    expect(tab("stage")).toHaveAttribute("aria-selected", "false");
  });

  test("页签上的计数徽标", () => {
    render(<Workbench />);
    expect(tab("research").querySelector(".count")).toHaveTextContent("3");
    expect(tab("drafts").querySelector(".count")).toHaveTextContent("3");
    expect(tab("files").querySelector(".count")).toHaveTextContent("9");
    expect(tab("stage").querySelector(".count")).toBeNull();
  });

  test("原始数据抽屉：默认收起，点开后可切换文件", async () => {
    const user = userEvent.setup();
    const { container } = render(<Workbench />);

    const toggle = document.getElementById("rawToggle") as HTMLElement;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("rawBody")).toHaveAttribute("hidden");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("rawBody")).not.toHaveAttribute("hidden");
    expect(document.getElementById("rawPre")).toHaveTextContent('"stage": "drafts"');

    const brief = container.querySelector('[data-raw="brief.json"]') as HTMLElement;
    await user.click(brief);
    expect(useUiStore.getState().rawFile).toBe("brief.json");
    expect(document.getElementById("rawPre")).toHaveTextContent('"goal"');
    expect(brief).toHaveClass("is-active");
  });
});
