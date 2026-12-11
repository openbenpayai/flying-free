/**
 * 工具卡片（`ToolCard.tsx`）：状态文案、参数摘要、耗时、结果摘要、可展开的 diff / 结果。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { ToolCard } from "./ToolCard.tsx";
import { toolCard } from "../../test/helpers.ts";
import type { ToolCard as ToolCardModel } from "../../store/eventReducer.ts";

const renderCard = (card: ToolCardModel) => render(<ToolCard card={card} />);

/** `toolResult` 形状的结果（`details` 是给 UI 的第二通道）。 */
const result = (text: string, details?: Record<string, unknown>) => ({
  role: "toolResult",
  toolCallId: "t1",
  toolName: "write_file",
  content: [{ type: "text", text }],
  details,
  isError: false,
  timestamp: 1,
});

/** 卡片头部是一整个 button：参数摘要和结果摘要拼在同一个 `.tool-arg` 里，所以断言用 textContent。 */
const head = (): HTMLElement => screen.getByRole("button");

describe("ToolCard", () => {
  test("四种状态各有文案", () => {
    const { rerender } = renderCard(toolCard({ state: "queued" }));
    expect(screen.getByText("排队中")).toBeInTheDocument();

    rerender(<ToolCard card={toolCard({ state: "running" })} />);
    expect(screen.getByText("进行中")).toBeInTheDocument();

    rerender(<ToolCard card={toolCard({ state: "done" })} />);
    expect(screen.getByText("✓ 已完成")).toBeInTheDocument();

    rerender(<ToolCard card={toolCard({ state: "error", isError: true })} />);
    expect(screen.getByText("✕ 失败")).toBeInTheDocument();
  });

  test("参数摘要优先取 path / name / query / url / question", () => {
    const { rerender } = renderCard(toolCard({ args: { path: "src/index.html" } }));
    expect(head()).toHaveTextContent("src/index.html");

    rerender(<ToolCard card={toolCard({ toolName: "read_skill", args: { name: "page-components" } })} />);
    expect(head()).toHaveTextContent("page-components");

    rerender(<ToolCard card={toolCard({ toolName: "web_search", args: { query: "咖啡 落地页" } })} />);
    expect(head()).toHaveTextContent("咖啡 落地页");
  });

  test("没有可识别的键时退化成键名列表", () => {
    renderCard(toolCard({ args: { alpha: 1, beta: 2 } }));
    expect(head()).toHaveTextContent("{alpha, beta}");
  });

  test("流式期间不显示半截 JSON：没有参数时显示「正在写参数…」", () => {
    renderCard(toolCard({ state: "running", args: undefined, argsText: '{"path":"ind' }));
    expect(head()).toHaveTextContent("正在写参数…");
    expect(head()).not.toHaveTextContent("ind");
  });

  test("耗时：<1s 用毫秒，≥1s 用秒", () => {
    const { rerender } = renderCard(toolCard({ durationMs: 120 }));
    expect(head()).toHaveTextContent("120ms");

    rerender(<ToolCard card={toolCard({ durationMs: 2400 })} />);
    expect(head()).toHaveTextContent("2.4s");
  });

  test("没有 durationMs 时用 endedAt - startedAt 兜底", () => {
    renderCard(toolCard({ durationMs: undefined, startedAt: 1000, endedAt: 1300 }));
    expect(head()).toHaveTextContent("300ms");
  });

  test("结果摘要优先用 details：diff / 行数 / 字节 / 替换处数 / 目录项数", () => {
    const { rerender } = renderCard(toolCard({ result: result("ok", { diff: { added: 12, removed: 3 } }) }));
    expect(head()).toHaveTextContent("+12 −3");

    rerender(<ToolCard card={toolCard({ result: result("ok", { lines: 128 }) })} />);
    expect(head()).toHaveTextContent("128 行");

    rerender(<ToolCard card={toolCard({ result: result("ok", { bytes: 2048 }) })} />);
    expect(head()).toHaveTextContent("2.0 KB");

    rerender(<ToolCard card={toolCard({ result: result("ok", { replacements: 2 }) })} />);
    expect(head()).toHaveTextContent("2 处");

    rerender(<ToolCard card={toolCard({ toolName: "list_dir", result: result("ok", { entries: [1, 2, 3] }) })} />);
    expect(head()).toHaveTextContent("3 项");
  });

  test("没有 details 时取结果第一行，超过 80 字截断", () => {
    const long = "x".repeat(200);
    renderCard(toolCard({ result: result(`${long}\n第二行`) }));
    expect(head()).toHaveTextContent(`${"x".repeat(80)}…`);
    expect(head()).not.toHaveTextContent("第二行");
  });

  test("运行中 / 排队中不显示结果摘要（只有 done / error 才有）", () => {
    renderCard(toolCard({ state: "running", result: result("ok", { lines: 9 }) }));
    expect(head()).not.toHaveTextContent("9 行");
  });

  test("有 diff.preview 时可展开，增删行分别染色", async () => {
    const user = userEvent.setup();
    const { container } = renderCard(
      toolCard({ result: result("ok", { diff: { added: 1, removed: 1, preview: ["- old", "+ new"] } }) }),
    );

    expect(head()).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".tool-detail")).toBeNull();

    await user.click(head());
    expect(head()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("+ new")).toHaveClass("is-add");
    expect(screen.getByText("- old")).toHaveClass("is-del");
  });

  test("没有 diff 时展开结果全文", async () => {
    const user = userEvent.setup();
    const { container } = renderCard(toolCard({ result: result("已写入 index.html\n共 3 行") }));

    expect(container.querySelector(".tool-result")).toBeNull();
    await user.click(head());
    expect(container.querySelector(".tool-result")).toHaveTextContent("已写入 index.html");
    expect(container.querySelector(".tool-result")).toHaveTextContent("共 3 行");
  });

  test("再点一次收起", async () => {
    const user = userEvent.setup();
    const { container } = renderCard(toolCard({ result: result("已写入") }));

    await user.click(head());
    expect(container.querySelector(".tool-detail")).not.toBeNull();
    await user.click(head());
    expect(container.querySelector(".tool-detail")).toBeNull();
  });

  test("没有可展开内容时点不动（不出现 aria-expanded，也没有详情区）", async () => {
    const user = userEvent.setup();
    const { container } = renderCard(toolCard({ state: "running", args: undefined }));

    expect(head()).not.toHaveAttribute("aria-expanded");
    await user.click(head());
    expect(container.querySelector(".tool-detail")).toBeNull();
  });

  test("工具名缺失时显示 tool", () => {
    renderCard(toolCard({ toolName: "" }));
    expect(screen.getByText("tool")).toBeInTheDocument();
  });

  test("spawn_subagents：参数摘要显示子任务数，子任务条逐行显示状态与耗时，完成后摘要显示失败数", () => {
    const { rerender } = renderCard(
      toolCard({
        toolName: "spawn_subagents",
        state: "running",
        args: { tasks: [{ label: "竞品" }, { label: "用户" }] },
        subtasks: [
          { index: 0, label: "竞品", state: "done", startedAt: 1, durationMs: 2500 },
          { index: 1, label: "用户", state: "running", startedAt: 1 },
        ],
      }),
    );
    expect(head()).toHaveTextContent("2 个子任务");
    const rows = document.querySelectorAll("[data-subtask]");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("竞品");
    expect(rows[0]).toHaveTextContent("完成 · 2.5s");
    expect(rows[1]).toHaveTextContent("进行中");

    rerender(
      <ToolCard
        card={toolCard({
          toolName: "spawn_subagents",
          state: "done",
          args: { tasks: [{}, {}] },
          result: result("ok", { tasks: [{}, {}], failed: 1 }),
          subtasks: [
            { index: 0, label: "竞品", state: "done", startedAt: 1, durationMs: 100 },
            { index: 1, label: "用户", state: "error", startedAt: 1, durationMs: 100, error: "挂了" },
          ],
        })}
      />,
    );
    expect(head()).toHaveTextContent("1 个失败");
    expect(document.querySelector('[data-subtask="1"]')).toHaveTextContent("失败");
    expect(document.querySelector('[data-subtask="1"]')).toHaveAttribute("title", "挂了");
  });

  test("没有子任务的普通工具不渲染子任务条", () => {
    renderCard(toolCard({ toolName: "read_file", state: "done" }));
    expect(document.querySelector("[data-subtasks]")).toBeNull();
  });
});
