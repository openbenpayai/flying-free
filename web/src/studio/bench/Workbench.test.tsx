/**
 * 工作台（`Workbench.tsx`）：四个页签的显隐与真实计数、原始数据抽屉按项目里实际存在的文件读取。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { Workbench } from "./Workbench.tsx";
import { json, projectFile, projectSnapshot, stubFetch } from "../../test/helpers.ts";
import { useStudioStore } from "../../store/studioStore.ts";

const panel = (id: string): HTMLElement => document.querySelector(`[data-panel="${id}"]`) as HTMLElement;
const tab = (id: string): HTMLElement => document.querySelector(`[data-tab="${id}"]`) as HTMLElement;

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot(patch) as never });
  });
};

describe("Workbench", () => {
  beforeEach(() => {
    stubFetch((url) => {
      if (String(url).includes("/files/content")) return json({ path: "workflow-state.json", content: '{"stage":"revise"}', truncated: false, bytes: 20 });
      return json({});
    });
  });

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
    expect(panel("files")).not.toHaveAttribute("hidden");
    expect(panel("stage")).toHaveAttribute("hidden");
    expect(tab("files")).toHaveAttribute("aria-selected", "true");
    expect(tab("stage")).toHaveAttribute("aria-selected", "false");
  });

  test("没有数据时不显示计数；有数据时显示真实数量", () => {
    render(<Workbench />);
    expect(tab("research").querySelector(".count")).toBeNull();
    expect(tab("drafts").querySelector(".count")).toBeNull();
    expect(tab("files").querySelector(".count")).toBeNull();

    setProject({
      research: { lanes: [{ id: "l1", title: "竞品" }, { id: "l2", title: "用户" }] },
      drafts: { versions: [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }] },
      files: [projectFile("index.html"), projectFile("assets", "dir")],
    });
    expect(tab("research").querySelector(".count")).toHaveTextContent("2");
    expect(tab("drafts").querySelector(".count")).toHaveTextContent("3");
    expect(tab("files").querySelector(".count")).toHaveTextContent("2");
  });

  test("原始数据抽屉：只列项目里实际存在的文件，点开按需读取内容", async () => {
    const user = userEvent.setup();
    setProject({
      files: [projectFile("workflow-state.json"), projectFile("research.json"), projectFile("index.html")],
    });
    render(<Workbench />);

    const toggle = document.getElementById("rawToggle") as HTMLElement;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("rawBody")).toHaveAttribute("hidden");
    // brief.json / drafts.json 不在项目里，不该出现在列表
    expect(document.querySelector('[data-raw="brief.json"]')).toBeNull();
    expect(document.querySelectorAll("#rawFiles button")).toHaveLength(2);

    await user.click(toggle);
    await waitFor(() => expect(document.getElementById("rawPre")).toHaveTextContent('"stage":"revise"'));

    await user.click(document.querySelector('[data-raw="research.json"]') as HTMLElement);
    await waitFor(() => expect(document.getElementById("rawPre")).toHaveTextContent('"stage":"revise"'));
    expect(document.querySelector('[data-raw="research.json"]')).toHaveClass("is-active");
  });

  test("项目里没有任何阶段数据文件：抽屉显示空态", async () => {
    const user = userEvent.setup();
    setProject({ files: [projectFile("index.html")] });
    render(<Workbench />);

    await user.click(document.getElementById("rawToggle") as HTMLElement);
    expect(screen.getByText("项目里还没有阶段数据文件")).toBeInTheDocument();
  });
});
