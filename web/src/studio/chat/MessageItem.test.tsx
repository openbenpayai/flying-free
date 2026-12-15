/**
 * 单条消息（`MessageItem.tsx`）：用户气泡的 pending / failed / 手动重试，
 * 助手正文的 thinking 折叠与流式占位，note / summary 提示行。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { AssistantMessage, NoticeLine, UserMessage } from "./MessageItem.tsx";
import { formatTemplateBlock } from "./attachments.ts";
import {
  assistantItem,
  connectSession,
  json,
  noteItem,
  projectFile,
  projectSnapshot,
  projectSummary,
  stubFetch,
  template,
  userItem,
} from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";

describe("UserMessage", () => {
  test("普通消息：只有气泡", () => {
    const { container } = render(<UserMessage item={userItem("做一页落地页")} />);
    expect(container.querySelector(".bubble")).toHaveTextContent("做一页落地页");
    expect(container.querySelector(".msg-foot")).toBeNull();
    expect(container.querySelector(".msg-user")).not.toHaveClass("is-pending");
  });

  test("pending：气泡变淡 + 「发送中…」", () => {
    const { container } = render(<UserMessage item={userItem("hi", { pending: true })} />);
    expect(container.querySelector(".msg-user")).toHaveClass("is-pending");
    expect(screen.getByText("发送中…")).toBeInTheDocument();
  });

  test("failed：标「发送结果未确认」+ 手动重试按钮（不自动重发）", () => {
    const { container } = render(<UserMessage item={userItem("hi", { failed: true })} />);
    expect(container.querySelector(".msg-user")).toHaveClass("is-failed");
    expect(screen.getByText("发送结果未确认")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  test("点重试：先删掉失败的那条，再走一遍正常发送（只发一次）", async () => {
    const user = userEvent.setup();
    connectSession();
    const fetchMock = stubFetch(() => json({ ok: true, running: true }));
    useSessionStore.setState({ items: [userItem("hi", { failed: true })] });
    render(<UserMessage item={useSessionStore.getState().items[0]!} />);

    await user.click(screen.getByRole("button", { name: "重试" }));

    const sends = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/messages"));
    expect(sends).toHaveLength(1);
    expect(JSON.parse(String(sends[0]?.[1]?.body))).toEqual({ text: "hi", policy: "followUp" });

    const items = useSessionStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: "hi", pending: true });
    expect(items[0]?.failed).toBeUndefined();
  });

  test("附件：拆成卡片（图片给缩略图），不再显示裸路径", () => {
    connectSession();
    useSessionStore.setState({ projectId: "p1" });
    useStudioStore.setState({
      project: projectSnapshot({ files: [projectFile("assets/cat.jpg", "file", 286_207)] }) as never,
      loading: false,
    });
    const { container } = render(
      <UserMessage item={userItem("做一页猫粮落地页\n\n附件（已上传到项目目录，可直接读取）：\n- assets/cat.jpg")} />,
    );

    expect(container.querySelector(".bubble")).toHaveTextContent("做一页猫粮落地页");
    // 裸路径与表头都不该出现在气泡里
    expect(container.querySelector(".bubble")).not.toHaveTextContent("附件（已上传到项目目录");
    const item = container.querySelector(".msg-attach-item") as HTMLAnchorElement;
    expect(item).toHaveAttribute("href", "/api/projects/p1/raw/assets/cat.jpg");
    expect(item.querySelector("img")).toHaveAttribute("src", "/api/projects/p1/raw/assets/cat.jpg");
    expect(item).toHaveTextContent("cat.jpg");
    expect(item).toHaveTextContent("279.5 KB");
  });

  test("没有附件块的消息不变", () => {
    const { container } = render(<UserMessage item={userItem("普通消息")} />);
    expect(container.querySelector(".msg-attach")).toBeNull();
    expect(container.querySelector(".bubble")).toHaveTextContent("普通消息");
  });

  test("带模板发出：气泡里显示模板标签，不显示标记行原文", () => {
    const { container } = render(
      <UserMessage
        item={userItem(
          `做一页咖啡新品上市首屏\n\n${formatTemplateBlock({ id: "launch-landing", title: "新品上市首屏", canvas: "16:9" })}`,
        )}
      />,
    );

    const tag = container.querySelector(".msg-template");
    expect(tag).toHaveTextContent("模板");
    expect(tag).toHaveTextContent("新品上市首屏");
    expect(tag).toHaveTextContent("16:9");
    expect(container.querySelector(".bubble")).toHaveTextContent("做一页咖啡新品上市首屏");
    expect(container.querySelector(".bubble")).not.toHaveTextContent("模板（已绑定到项目）");
  });

  test("没带模板的消息没有模板标签", () => {
    const { container } = render(<UserMessage item={userItem("普通消息")} />);
    expect(container.querySelector(".msg-template")).toBeNull();
  });

  test("老消息没有标记行：项目绑定了模板时，第一条用户消息补出模板标签，第二条不补", () => {
    const first = userItem("做一页咖啡新品上市首屏");
    const second = userItem("标题再大一点");
    useSessionStore.setState({ items: [first, second] });
    useStudioStore.setState({
      project: projectSnapshot({ project: projectSummary({ template: "launch-landing", canvas: "16:9" }) }) as never,
      templates: [template({ id: "launch-landing", title: "新品上市首屏", canvas: "16:9" })],
      loading: false,
    });

    const firstRender = render(<UserMessage item={first} />);
    expect(firstRender.container.querySelector(".msg-template")).toHaveTextContent("新品上市首屏");
    expect(firstRender.container.querySelector(".msg-template")).toHaveTextContent("16:9");
    firstRender.unmount();

    const secondRender = render(<UserMessage item={second} />);
    expect(secondRender.container.querySelector(".msg-template")).toBeNull();
  });

  test("有标记行时以标记行为准（项目里后来记的模板不覆盖这条消息的）", () => {
    const only = userItem(`做一张活动邀请页\n\n${formatTemplateBlock({ id: "event-invite", title: "活动邀请卡", canvas: "1:1" })}`);
    useSessionStore.setState({ items: [only] });
    useStudioStore.setState({
      project: projectSnapshot({ project: projectSummary({ template: "launch-landing", canvas: "16:9" }) }) as never,
      templates: [template({ id: "launch-landing", title: "新品上市首屏", canvas: "16:9" })],
      loading: false,
    });

    const { container } = render(<UserMessage item={only} />);
    const tag = container.querySelector(".msg-template");
    expect(tag).toHaveTextContent("活动邀请卡");
    expect(tag).not.toHaveTextContent("新品上市首屏");
  });

  test("模板 + 附件：模板标签和附件卡片都在", () => {
    connectSession();
    useSessionStore.setState({ projectId: "p1" });
    useStudioStore.setState({ project: projectSnapshot({ files: [projectFile("assets/cat.jpg")] }) as never, loading: false });
    const { container } = render(
      <UserMessage
        item={userItem(
          `做一页猫粮落地页\n\n附件（已上传到项目目录，可直接读取）：\n- assets/cat.jpg\n\n${formatTemplateBlock({ id: "launch-landing", title: "新品上市首屏", canvas: "16:9" })}`,
        )}
      />,
    );

    expect(container.querySelector(".msg-template")).toHaveTextContent("新品上市首屏");
    expect(container.querySelector(".msg-attach-item")).toHaveTextContent("cat.jpg");
    expect(container.querySelector(".bubble")).not.toHaveTextContent("模板（已绑定到项目）");
  });
});

describe("AssistantMessage", () => {
  test("正文走 markdown：列表与强调渲染成标签", () => {
    const { container } = render(
      <AssistantMessage item={assistantItem([{ kind: "text", text: "**粗**\n\n- 一\n- 二" }])} />,
    );
    expect(container.querySelector(".body strong")).toHaveTextContent("粗");
    expect(container.querySelectorAll(".body li")).toHaveLength(2);
  });

  test("思考块默认收起，点一下展开再点收起", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AssistantMessage
        item={assistantItem([
          { kind: "thinking", text: "先想一下" },
          { kind: "text", text: "答案" },
        ])}
      />,
    );

    const toggle = screen.getByRole("button", { name: /思考过程/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".thinking-body")).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".thinking-body")).toHaveTextContent("先想一下");

    await user.click(toggle);
    expect(container.querySelector(".thinking-body")).toBeNull();
  });

  test("多条正文块用空行拼起来", () => {
    const { container } = render(
      <AssistantMessage
        item={assistantItem([
          { kind: "text", text: "第一段" },
          { kind: "thinking", text: "中间想" },
          { kind: "text", text: "第二段" },
        ])}
      />,
    );
    expect(container.querySelectorAll(".body p")).toHaveLength(2);
    expect(container.querySelector(".body")).toHaveTextContent("第一段");
    expect(container.querySelector(".body")).toHaveTextContent("第二段");
  });

  test("流式开始、还没有任何内容：显示「正在思考…」占位", () => {
    const { container } = render(<AssistantMessage item={assistantItem([], { message: undefined })} />);
    expect(screen.getByText("正在思考…")).toBeInTheDocument();
    expect(container.querySelector(".body")).toBeNull();
  });

  test("只有 thinking 时不显示占位（已经封口的消息也不显示）", () => {
    const { container } = render(<AssistantMessage item={assistantItem([{ kind: "thinking", text: "想" }])} />);
    expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
    expect(container.querySelector(".thinking-body")).toBeNull();
  });
});

describe("NoticeLine", () => {
  test("note：直接显示原文", () => {
    render(<NoticeLine item={noteItem("上下文溢出，已自动压缩")} />);
    expect(screen.getByText("上下文溢出，已自动压缩")).toBeInTheDocument();
  });

  test("summary：显示「此处已摘要」+ 前 40 字预览，没有 onExpand 时不出现「展开原文」", () => {
    const long = "摘".repeat(100);
    render(<NoticeLine item={noteItem(long, "summary")} />);
    expect(screen.getByText(new RegExp(`此处已摘要 · ${"摘".repeat(40)}…`))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开原文" })).not.toBeInTheDocument();
  });

  test("summary 带 onExpand：点「展开原文」回调一次", async () => {
    const user = userEvent.setup();
    let expanded = 0;
    render(<NoticeLine item={noteItem("摘要", "summary")} onExpand={() => (expanded += 1)} />);
    await user.click(screen.getByRole("button", { name: "展开原文" }));
    expect(expanded).toBe(1);
  });

  test("note 忽略 onExpand（只有 summary 能展开）", () => {
    let expanded = 0;
    render(<NoticeLine item={noteItem("普通提示")} onExpand={() => (expanded += 1)} />);
    expect(screen.queryByRole("button", { name: "展开原文" })).not.toBeInTheDocument();
    expect(expanded).toBe(0);
  });
});

/** act 包装：给 store 赋值也要走 act，否则 React 19 会警告。 */
export const setItems = (items: ReturnType<typeof userItem>[]): void => {
  act(() => {
    useSessionStore.setState({ items });
  });
};
