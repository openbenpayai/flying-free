/**
 * 对话流（`Transcript.tsx`）：真实会话的各类 item 怎么渲染，尾部状态行（重试 / 错误 / 已停止 / 运行中），
 * 以及演示状态与真实会话共存时的顺序。
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import { Transcript } from "./Transcript.tsx";
import {
  assistantItem,
  choiceItem,
  connectSession,
  noteItem,
  toolCard,
  toolItem,
  userItem,
} from "../../test/helpers.ts";
import type { ChatItem } from "../../store/eventReducer.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const stream = (): HTMLElement => document.querySelector(".stream") as HTMLElement;

const setItems = (items: ChatItem[]): void => {
  act(() => {
    useSessionStore.setState({ items });
  });
};

describe("Transcript", () => {
  beforeEach(() => {
    connectSession();
  });

  test("首屏空态（演示 empty + 没有真实消息）：对话流隐藏", () => {
    render(<Transcript />);
    expect(stream()).toHaveAttribute("hidden");
  });

  test("有真实消息时对话流显示，按顺序渲染用户 / 助手 / 工具 / 选择", () => {
    setItems([
      userItem("做一页落地页"),
      assistantItem([{ kind: "text", text: "好的" }]),
      toolItem("t1"),
      choiceItem("c1"),
    ]);
    act(() => {
      useSessionStore.setState({
        tools: { t1: toolCard({ toolCallId: "t1", state: "running" }) },
        choices: {
          c1: { toolCallId: "c1", question: "选哪个？", allowMultiple: false, options: [{ id: "a", label: "A" }], resolved: false },
        },
      });
    });

    render(<Transcript />);
    expect(stream()).not.toHaveAttribute("hidden");
    expect(screen.getByText("做一页落地页")).toBeInTheDocument();
    expect(screen.getByText("好的")).toBeInTheDocument();
    expect(screen.getByText("进行中")).toBeInTheDocument();
    expect(screen.getByText("选哪个？")).toBeInTheDocument();
  });

  test("工具 / 选择 item 找不到卡片时不渲染（对账中间态）", () => {
    setItems([toolItem("missing"), choiceItem("missing")]);
    const { container } = render(<Transcript />);
    expect(container.querySelector(".tool-wrap")).toBeNull();
    expect(container.querySelector(".choice-card")).toBeNull();
  });

  test("note / summary 走提示行", () => {
    setItems([noteItem("上下文溢出，已自动压缩"), noteItem("长摘要", "summary")]);
    render(<Transcript />);
    expect(screen.getByText("上下文溢出，已自动压缩")).toBeInTheDocument();
    expect(screen.getByText(/此处已摘要/)).toBeInTheDocument();
  });

  test("尾部：重试行显示第几次重试与延迟", () => {
    setItems([userItem("hi")]);
    act(() => {
      useSessionStore.setState({ retry: { attempt: 2, delayMs: 4000, message: "429 rate limit" } });
    });
    const { container } = render(<Transcript />);
    expect(container.querySelector(".phase-line.is-warn")).toHaveTextContent("第 2 次重试将在 4s 后开始：429 rate limit");
  });

  test("尾部：error 事件显示错误行；bootError 提示未连接后端", () => {
    setItems([userItem("hi")]);
    act(() => {
      useSessionStore.setState({ lastError: { code: "max_turns", message: "回合数超限" } });
    });
    const { container, rerender } = render(<Transcript />);
    expect(container.querySelector(".phase-line.is-danger")).toHaveTextContent("回合数超限");

    act(() => {
      useSessionStore.setState({ lastError: null, bootError: "fetch failed" });
    });
    rerender(<Transcript />);
    expect(screen.getByText(/未连接后端（fetch failed）/)).toBeInTheDocument();
  });

  test("尾部：abort 后显示「已停止」，运行中显示「运行中…」", () => {
    setItems([userItem("hi")]);
    act(() => {
      useSessionStore.setState({ running: false, stopReason: "aborted" });
    });
    const { rerender } = render(<Transcript />);
    expect(screen.getByText("已停止")).toBeInTheDocument();

    act(() => {
      useSessionStore.setState({ running: true, stopReason: null });
    });
    rerender(<Transcript />);
    expect(screen.queryByText("已停止")).not.toBeInTheDocument();
    expect(screen.getByText("运行中…")).toBeInTheDocument();
  });

  test("没有消息时不显示「运行中…」（空转不刷屏）", () => {
    act(() => {
      useSessionStore.setState({ running: true });
    });
    render(<Transcript />);
    expect(screen.queryByText("运行中…")).not.toBeInTheDocument();
  });

  test("演示状态：切到「生成中」时演示内容与真实消息同时在流里，演示内容在前", () => {
    act(() => {
      useUiStore.getState().setDemoState("running");
      useSessionStore.setState({ items: [userItem("真实消息")] });
    });
    const { container } = render(<Transcript />);

    expect(stream()).not.toHaveAttribute("hidden");
    expect(screen.getByText("真实消息")).toBeInTheDocument();
    expect(screen.getByText(/正在并行采集 3 路资料/)).toBeInTheDocument();

    const bubbles = [...container.querySelectorAll(".stream-inner .bubble")].map((node) => node.textContent);
    expect(bubbles.at(-1)).toBe("真实消息");
  });

  test("演示状态：切到「草稿对比」显示结果卡，按钮能切页签 / 推进状态", () => {
    act(() => {
      useUiStore.getState().setDemoState("drafts");
    });
    render(<Transcript />);
    expect(screen.getByText(/3 个草稿待选择/)).toBeInTheDocument();
    expect(screen.getByText(/3 个并行子任务已完成/)).toBeInTheDocument();

    const compare = screen.getByRole("button", { name: "在右侧对比" });
    compare.click();
    expect(useUiStore.getState().tab).toBe("drafts");
  });

  test("新消息到达时自动滚到底（只在原本贴底时）", () => {
    setItems([userItem("第一条")]);
    render(<Transcript />);
    // jsdom 的布局尺寸都是 0：scrollHeight - scrollTop - clientHeight === 0 < 60 → 视为贴底
    const el = stream();
    Object.defineProperty(el, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 100, configurable: true });
    el.scrollTop = 400;

    setItems([userItem("第一条"), userItem("第二条")]);
    expect(el.scrollTop).toBe(500);
  });
});
