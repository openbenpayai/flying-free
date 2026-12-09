/**
 * 选稿面板（`DraftsPane.tsx`）：方向卡、选稿、预览、混搭输入发送（走后端没连接时的保护）。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { DraftsPane } from "./DraftsPane.tsx";
import { connectSession, json, stubFetch } from "../../test/helpers.ts";
import { demoDraftsMeta } from "../../data/demo.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const draft = (id: string): HTMLElement => document.querySelector(`.draft:has([data-draft-frame="${id}"])`) as HTMLElement;
const mixInput = (): HTMLInputElement => document.getElementById("mixInput") as HTMLInputElement;

describe("DraftsPane", () => {
  beforeEach(() => {
    connectSession();
  });

  test("渲染三个方向，推荐项带「推荐」徽标", () => {
    const { container } = render(<DraftsPane />);
    expect(container.querySelectorAll(".draft")).toHaveLength(demoDraftsMeta.versions.length);
    expect(draft("a").querySelector(".badge")).toHaveTextContent("推荐");
    expect(draft("b").querySelector(".badge")).toBeNull();
    expect(screen.getByText("3 个方向")).toBeInTheDocument();
  });

  test("每个方向都渲染对比维度", () => {
    render(<DraftsPane />);
    for (const dimension of demoDraftsMeta.dimensions) {
      expect(screen.getAllByText(dimension).length).toBeGreaterThan(0);
    }
    expect(draft("a")).toHaveTextContent("标题 + 价格 + 预约按钮一屏可见");
  });

  test("选稿：徽标变「已选」，标题变「已选定方向」，按钮变次要样式", async () => {
    const user = userEvent.setup();
    render(<DraftsPane />);

    await user.click(within(draft("b"), "选这个"));
    expect(useUiStore.getState().picked).toBe("b");
    expect(useUiStore.getState().previewDraft).toBe("b");
    expect(useUiStore.getState().toast).toBe("已选择方向，可继续生成正式版");
    expect(draft("b").querySelector(".badge")).toHaveTextContent("已选");
    expect(draft("b")).toHaveClass("is-picked");
    expect(screen.getByText("已选定方向")).toBeInTheDocument();
    expect(within(draft("b"), "已选")).toHaveClass("btn-soft");
  });

  test("「在画布预览」：切到画布页签并预览该方向", async () => {
    const user = userEvent.setup();
    render(<DraftsPane />);

    await user.click(within(draft("c"), "在画布预览"));
    expect(useUiStore.getState().previewDraft).toBe("c");
    expect(useUiStore.getState().tab).toBe("stage");
  });

  test("混搭输入：Enter 或点「发送」都发真实会话消息，并清空输入框", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true, running: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "用 A 的开场 + C 的卡片");
    await user.keyboard("{Enter}");

    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    expect(JSON.parse(String(call?.[1]?.body)).text).toBe("用 A 的开场 + C 的卡片");
    expect(mixInput().value).toBe("");
    expect(useUiStore.getState().toast).toBe("已发送混搭需求");
    expect(useSessionStore.getState().items[0]).toMatchObject({ kind: "user", pending: true });
  });

  test("空混搭不发送", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "   ");
    await user.click(document.getElementById("mixSend") as HTMLElement);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("后端没连接时不发，提示原因", async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ sessionId: null });
    const fetchMock = stubFetch(() => json({ ok: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "用 A 的开场");
    await user.click(document.getElementById("mixSend") as HTMLElement);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().toast).toBe("后端未连接，无法发送");
  });
});

/** 在某个方向卡里按按钮文字找按钮。 */
function within(root: HTMLElement, text: string): HTMLElement {
  const button = [...root.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!button) throw new Error(`方向卡里找不到按钮「${text}」`);
  return button as HTMLElement;
}
