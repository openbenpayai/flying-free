/**
 * 资料面板（`ResearchPane.tsx`）：读 `research.json` 的真实内容；没有时显示空态。
 */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { ResearchPane } from "./ResearchPane.tsx";
import { projectSnapshot } from "../../test/helpers.ts";
import { useStudioStore } from "../../store/studioStore.ts";

const setProject = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot(patch) as never, loading: false });
  });
};

describe("ResearchPane", () => {
  test("没有 research.json：显示空态", () => {
    setProject();
    render(<ResearchPane />);
    expect(screen.getByText("还没有资料")).toBeInTheDocument();
    expect(screen.getByText(/research\.json/)).toBeInTheDocument();
  });

  test("读取中：显示读取提示", () => {
    act(() => {
      useStudioStore.setState({ project: null, loading: true });
    });
    render(<ResearchPane />);
    expect(screen.getByText("正在读取项目…")).toBeInTheDocument();
  });

  test("渲染每一路资料：标题 / 状态 / 摘要 / 结论 + 来源链接", () => {
    setProject({
      research: {
        lanes: [
          {
            id: "l1",
            title: "竞品落地页结构",
            status: "done",
            summary: "普遍用三段式",
            facts: [{ claim: "8/10 把价格放首屏", source: "https://example.com/a" }],
          },
          { id: "l2", title: "视觉配色", status: "running", facts: [{ claim: "暖色占 46%" }] },
          { id: "l3", title: "失败的一路", status: "failed" },
        ],
        cautions: ["价格待确认"],
      },
    });
    render(<ResearchPane />);

    expect(screen.getByText("正在并行采集 1 路资料…")).toBeInTheDocument();
    expect(screen.getByText("3 路")).toBeInTheDocument();
    expect(screen.getByText("竞品落地页结构")).toBeInTheDocument();
    expect(screen.getByText("普遍用三段式")).toBeInTheDocument();
    expect(screen.getByText("8/10 把价格放首屏")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "来源" })).toHaveAttribute("href", "https://example.com/a");
    expect(screen.getByText("进行中")).toBeInTheDocument();
    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.getByText("⚠ 价格待确认")).toBeInTheDocument();
  });

  test("全部完成时标题换成「已采集资料」；没写 status 按已完成", () => {
    setProject({ research: { lanes: [{ id: "l1", title: "竞品" }] } });
    render(<ResearchPane />);
    expect(screen.getByText("已采集资料")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
  });
});
