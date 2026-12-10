/**
 * 选择卡（`ask_choice`，`ChoiceCard.tsx`）：单选 / 多选、提交、跳过、已解决后的回显。
 *
 * 组件的 `card` 是从 sessionStore 取出来的（`Transcript` 的 `LiveItem` 订阅 `choices`），
 * 所以这里用同样的方式包一层 Host：store 一变，Host 就把新卡片传下去。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { ChoiceCard } from "./ChoiceCard.tsx";
import { connectSession, json, stubFetch } from "../../../test/helpers.ts";
import type { ChoiceCard as ChoiceCardModel } from "../../../store/eventReducer.ts";
import { useSessionStore } from "../../../store/sessionStore.ts";

const card = (patch: Partial<ChoiceCardModel> = {}): ChoiceCardModel => ({
  toolCallId: "c1",
  question: "选哪个方向？",
  allowMultiple: false,
  options: [
    { id: "a", label: "A 暖调叙事", detail: "图文分栏" },
    { id: "b", label: "B 深色科技感" },
  ],
  resolved: false,
  ...patch,
});

const Host = ({ toolCallId }: { toolCallId: string }): React.JSX.Element | null => {
  const model = useSessionStore((state) => state.choices[toolCallId]);
  return model ? <ChoiceCard card={model} /> : null;
};

const renderCard = (model: ChoiceCardModel) => {
  useSessionStore.setState({ choices: { [model.toolCallId]: model } });
  return render(<Host toolCallId={model.toolCallId} />);
};

/** 模拟服务端推来 `choice_resolved`（store 变了 → 组件重渲染）。 */
const resolve = (patch: Partial<ChoiceCardModel> = {}): void => {
  act(() => {
    useSessionStore.setState((state) => ({
      choices: { ...state.choices, c1: { ...state.choices.c1!, resolved: true, submitting: false, ...patch } },
    }));
  });
};

const option = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLButtonElement;

describe("ChoiceCard", () => {
  beforeEach(() => {
    connectSession();
  });

  test("单选：点一个只选中一个，没选时「确定」禁用", async () => {
    const user = userEvent.setup();
    renderCard(card());

    expect(screen.getByText("选哪个方向？")).toBeInTheDocument();
    expect(screen.getByText("图文分栏")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确定" })).toBeDisabled();

    await user.click(option(/A 暖调叙事/));
    expect(option(/A 暖调叙事/)).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "确定" })).toBeEnabled();

    await user.click(option(/B 深色科技感/));
    expect(option(/A 暖调叙事/)).toHaveAttribute("aria-checked", "false");
    expect(option(/B 深色科技感/)).toHaveAttribute("aria-checked", "true");
  });

  test("多选：role=checkbox，可以叠加选择、再点取消", async () => {
    const user = userEvent.setup();
    renderCard(card({ allowMultiple: true }));

    const a = screen.getByRole("checkbox", { name: /A 暖调叙事/ });
    const b = screen.getByRole("checkbox", { name: /B 深色科技感/ });
    await user.click(a);
    await user.click(b);
    expect(a).toHaveAttribute("aria-checked", "true");
    expect(b).toHaveAttribute("aria-checked", "true");

    await user.click(a);
    expect(a).toHaveAttribute("aria-checked", "false");
    expect(b).toHaveAttribute("aria-checked", "true");
  });

  test("确定：POST 选择并进入提交中；服务端确认后收成「已提交：B」", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true }));
    renderCard(card());

    await user.click(option(/B 深色科技感/));
    await user.click(screen.getByRole("button", { name: "确定" }));

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/choices/c1"));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ selectedIds: ["b"] });
    expect(useSessionStore.getState().choices.c1).toMatchObject({ submitting: true, selectedIds: ["b"] });
    expect(screen.getByRole("button", { name: "提交中…" })).toBeDisabled();

    resolve();
    expect(screen.getByText("已提交：B 深色科技感")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "确定" })).not.toBeInTheDocument();
  });

  test("跳过：POST cancel，界面收成「已取消」", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true }));
    renderCard(card());

    await user.click(screen.getByRole("button", { name: "跳过" }));
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/choices/c1"));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ cancel: true });

    resolve({ cancelled: true });
    expect(screen.getByText("已取消")).toBeInTheDocument();
  });

  test("提交失败：回到可点状态并提示，不会卡在「提交中…」", async () => {
    const user = userEvent.setup();
    stubFetch(() => json({ error: "选择已失效" }, 409));
    renderCard(card());

    await user.click(option(/A 暖调叙事/));
    await user.click(screen.getByRole("button", { name: "确定" }));

    expect(useSessionStore.getState().choices.c1?.submitting).toBe(false);
    expect(useSessionStore.getState().toast).toBe("选择已失效");
    expect(screen.getByRole("button", { name: "确定" })).toBeEnabled();
  });

  test("已解决时选项禁用，并回显服务端记下的选择", () => {
    renderCard(card({ resolved: true, selectedIds: ["a"] }));
    expect(option(/A 暖调叙事/)).toBeDisabled();
    expect(screen.getByText("已提交：A 暖调叙事")).toBeInTheDocument();
  });

  test("提交中时选项也禁用（不能改答案）", () => {
    renderCard(card({ submitting: true }));
    expect(option(/A 暖调叙事/)).toBeDisabled();
  });

  test("带 action 的选项显示对应的小标签（选稿 / 导出 / 再来一批 / 推进阶段）；普通选项没有", () => {
    renderCard(
      card({
        options: [
          { id: "a", label: "A 暖调叙事", action: "select_draft:A" },
          { id: "b", label: "这批都不合适，再来一批", action: "request_more_directions" },
          { id: "c", label: "导出成片", action: "start_export" },
          { id: "d", label: "确认无误", action: "confirm_brief" },
          { id: "e", label: "继续修改" },
        ],
      }),
    );
    expect(screen.getByText("选定这个方向")).toBeInTheDocument();
    expect(screen.getByText("重新出一批")).toBeInTheDocument();
    expect(screen.getByText("开始导出")).toBeInTheDocument();
    expect(screen.getByText("推进到下一阶段")).toBeInTheDocument();
    expect(document.querySelectorAll(".choice-action")).toHaveLength(4);
  });

  test("没连上后端时不发请求（sessionId 为空）", async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ sessionId: null });
    const fetchMock = stubFetch(() => json({ ok: true }));
    renderCard(card());

    await user.click(option(/A 暖调叙事/));
    await user.click(screen.getByRole("button", { name: "确定" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
