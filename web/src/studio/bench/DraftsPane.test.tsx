/**
 * 选稿面板（`DraftsPane.tsx`）：读 `drafts.json`；选稿写回服务端；草稿缩略图指向项目里的真实文件；
 * 混搭输入走后端没连接时的保护。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { DraftsPane } from "./DraftsPane.tsx";
import { connectSession, json, projectSnapshot, projectSummary, stubFetch } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const draft = (index: number): HTMLElement => document.querySelectorAll(".draft")[index] as HTMLElement;
const mixInput = (): HTMLInputElement => document.getElementById("mixInput") as HTMLInputElement;

const setDrafts = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({
      project: projectSnapshot({
        drafts: {
          comparisonDimensions: ["首屏", "适配"],
          versions: [
            {
              id: "a",
              name: "暖调叙事",
              recommended: true,
              recommendReason: "贴春季主题",
              tags: ["暖色", "大图"],
              highlights: { 首屏: "标题 + 价格一屏可见", 适配: "桌面优秀" },
            },
            { id: "b", name: "深色科技感", highlights: { 首屏: "信息密度高" } },
          ],
        },
        ...patch,
      }) as never,
      loading: false,
    });
  });
};

describe("DraftsPane", () => {
  beforeEach(() => {
    connectSession();
  });

  test("没有 drafts.json：显示空态", () => {
    act(() => {
      useStudioStore.setState({ project: projectSnapshot() as never, loading: false });
    });
    render(<DraftsPane />);
    expect(screen.getByText("还没有草稿")).toBeInTheDocument();
  });

  test("渲染方向卡：推荐徽标 / 标签 / 推荐理由 / 对比维度 / 草稿页 iframe", () => {
    setDrafts();
    const { container } = render(<DraftsPane />);

    expect(container.querySelectorAll(".draft")).toHaveLength(2);
    expect(screen.getByText("2 个方向")).toBeInTheDocument();
    expect(screen.getByText("暖调叙事")).toBeInTheDocument();
    expect(screen.getByText("贴春季主题")).toBeInTheDocument();
    expect(screen.getByText("标题 + 价格一屏可见")).toBeInTheDocument();
    // 没写的维度显示破折号
    expect(screen.getByText("—")).toBeInTheDocument();

    const frame = container.querySelector('iframe[title="暖调叙事"]') as HTMLIFrameElement;
    expect(frame).toHaveAttribute("src", "/api/projects/p1/raw/drafts/a.html");
  });

  test("选稿：POST 写回服务端，成功后徽标变「已选」并切到画布预览", async () => {
    const user = userEvent.setup();
    setDrafts();
    const fetchMock = stubFetch(() => json({ drafts: { versions: [{ id: "a", name: "暖调叙事" }, { id: "b", name: "深色科技感" }], selected: "b" } }));
    render(<DraftsPane />);

    await user.click(within(draft(1), "选这个"));

    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/drafts/select"));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ selected: "b" });
    expect(useStudioStore.getState().project?.drafts).toMatchObject({ selected: "b" });
    expect(useUiStore.getState().picked).toBe("b");
    expect(useUiStore.getState().canvas).toEqual({ kind: "draft", draftId: "b", path: "drafts/b.html" });
    expect(screen.getByText("已选定方向")).toBeInTheDocument();
  });

  test("选稿阶段：走阶段动作 select_draft（不再单独 POST drafts/select），并重拉项目快照", async () => {
    const user = userEvent.setup();
    setDrafts();
    act(() => {
      const current = useStudioStore.getState().project;
      if (current) useStudioStore.setState({ project: { ...current, workflow: { ...current.workflow, stage: "directions" } } });
    });
    const fetchMock = stubFetch((url) =>
      String(url).endsWith("/actions") ? json({ ok: true, stage: "generate" }) : json(projectSnapshot()),
    );
    render(<DraftsPane />);

    await user.click(within(draft(1), "选这个"));

    const action = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/actions"));
    expect(JSON.parse(String(action?.[1]?.body))).toEqual({ type: "select_draft", draftId: "b" });
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/drafts/select"))).toBe(false);
    expect(useUiStore.getState().picked).toBe("b");
  });

  test("选稿失败：提示错误，不改本地状态", async () => {
    const user = userEvent.setup();
    setDrafts();
    stubFetch(() => json({ error: "这个项目还没有草稿可选" }, 404));
    render(<DraftsPane />);

    await user.click(within(draft(1), "选这个"));
    expect(useStudioStore.getState().toast).toBe("这个项目还没有草稿可选");
    expect(useUiStore.getState().picked).toBe(null);
  });

  test("「在画布预览」：切到画布页签并预览该方向", async () => {
    const user = userEvent.setup();
    setDrafts();
    render(<DraftsPane />);

    await user.click(within(draft(1), "在画布预览"));
    expect(useUiStore.getState().canvas).toEqual({ kind: "draft", draftId: "b", path: "drafts/b.html" });
    expect(useUiStore.getState().tab).toBe("stage");
  });

  test("版本写了 file 字段就用它当预览路径", () => {
    setDrafts({ drafts: { versions: [{ id: "x", name: "自定义", file: "v2/方向一.html" }] } });
    render(<DraftsPane />);
    const frame = document.querySelector('iframe[title="自定义"]') as HTMLIFrameElement;
    expect(frame).toHaveAttribute("src", `/api/projects/p1/raw/v2/${encodeURIComponent("方向一")}.html`);
  });

  test("竖版项目：草稿缩略图按项目画幅留比例（iframe 按 720×1280 的设计稿渲染）", () => {
    setDrafts({ project: projectSummary({ canvas: "9:16" }) });
    render(<DraftsPane />);

    const shot = document.querySelector(".draft-shot") as HTMLElement;
    expect(shot.style.getPropertyValue("--frame-ratio")).toBe("720 / 1280");
    expect(shot.style.getPropertyValue("--frame-w")).toBe("720px");
    expect(shot.style.getPropertyValue("--frame-h")).toBe("1280px");
  });

  test("混搭输入：Enter 或点「发送」都发真实会话消息，并清空输入框", async () => {
    const user = userEvent.setup();
    setDrafts();
    const fetchMock = stubFetch(() => json({ ok: true, running: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "用 A 的开场 + B 的卡片");
    await user.keyboard("{Enter}");

    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    expect(JSON.parse(String(call?.[1]?.body)).text).toBe("用 A 的开场 + B 的卡片");
    expect(mixInput().value).toBe("");
    expect(useSessionStore.getState().items[0]).toMatchObject({ kind: "user", pending: true });
  });

  test("空混搭不发送", async () => {
    const user = userEvent.setup();
    setDrafts();
    const fetchMock = stubFetch(() => json({ ok: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "   ");
    await user.click(document.getElementById("mixSend") as HTMLElement);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("后端没连接时不发，提示原因", async () => {
    const user = userEvent.setup();
    setDrafts();
    useSessionStore.setState({ sessionId: null });
    const fetchMock = stubFetch(() => json({ ok: true }));
    render(<DraftsPane />);

    await user.type(mixInput(), "用 A 的开场");
    await user.click(document.getElementById("mixSend") as HTMLElement);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useStudioStore.getState().toast).toBe("后端未连接，无法发送");
  });
});

/** 在第 n 个方向卡里按按钮文字找按钮。 */
function within(root: HTMLElement, text: string): HTMLElement {
  const button = [...root.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!button) throw new Error(`方向卡里找不到按钮「${text}」`);
  return button as HTMLElement;
}
