/**
 * 首屏模板库（`Hero.tsx`）：卡片来自后端模板库（界面上不写死）；
 * 按场景筛选（教学 / 科研 / 数据 / 营销 / 生活 …），点卡片 = 绑定模板 + 把示例需求交给输入框；
 * 已有会话时不出模板（模板只在新建项目时绑定）。
 */
import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { Hero } from "./Hero.tsx";
import { template } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const cards = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".suggestion")];
const tabs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".scene-tab")];

const dataStory = template({
  id: "data-story",
  title: "数据故事短片",
  summary: "一个数字一个画面，竖屏可直接导出",
  category: "数据",
  domain: "data",
  format: "dataviz",
  tags: ["数据故事"],
  icon: "play",
  canvas: "9:16",
  durationMs: 9000,
  length: "short",
});

const launchFilm = template({
  id: "product-launch-film",
  title: "产品发布长片",
  summary: "六幕时间线讲完定位、卖点与行动号召",
  category: "营销",
  domain: "marketing",
  format: "explainer",
  tags: ["产品发布"],
  icon: "play",
  canvas: "16:9",
  durationMs: 45000,
  length: "long",
});

const paperExplainer = template({
  id: "paper-explainer",
  title: "论文解读",
  summary: "背景、方法、结果、局限四段讲清一篇论文",
  category: "科研",
  domain: "research",
  format: "explainer",
  tags: ["论文", "组会"],
  icon: "play",
  canvas: "16:9",
  durationMs: 90000,
  length: "long",
});

/** 草稿态（没有会话）+ 两个模板。 */
const seed = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ templates: [template(), dataStory], drafting: true, loading: false, ...patch });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
  });
};

describe("Hero 模板库", () => {
  beforeEach(() => {
    seed();
  });

  test("草稿态：按后端模板库渲染卡片（标题 / 一句话 / 表现形式 / 画幅 / 分类 / 时长）", () => {
    render(<Hero />);

    expect(cards()).toHaveLength(2);
    const [first, second] = cards();
    expect(first).toHaveTextContent("活动邀请卡");
    expect(first).toHaveTextContent("时间地点加报名入口，方形可直接发群");
    expect(first).toHaveTextContent("海报");
    expect(first).toHaveTextContent("1:1");
    expect(first).toHaveTextContent("生活 · 5 秒");
    expect(second).toHaveTextContent("数据故事短片");
    expect(second).toHaveTextContent("数据可视化");
    expect(second).toHaveTextContent("9:16");
    expect(second).toHaveTextContent("数据 · 9 秒");
    // 还没选：都是未选中
    expect(first).toHaveAttribute("aria-checked", "false");
    expect(document.getElementById("suggestions")).toHaveAttribute("role", "radiogroup");
  });

  test("没写建议时长的模板不显示时长", () => {
    seed({ templates: [template({ durationMs: undefined })] });
    render(<Hero />);
    expect(cards()[0]).toHaveTextContent("生活");
    expect(cards()[0]).not.toHaveTextContent("秒");
  });

  test("点卡片：绑定模板 + 把示例需求交给输入框；再点另一张换绑", async () => {
    const user = userEvent.setup();
    render(<Hero />);

    await user.click(cards()[0] as HTMLElement);
    expect(useStudioStore.getState().pickedTemplate?.id).toBe("event-invite");
    expect(useUiStore.getState().templatePrompt).toEqual({ id: "event-invite", text: template().prompt });
    expect(cards()[0]).toHaveClass("is-picked");
    expect(cards()[0]).toHaveAttribute("aria-checked", "true");

    await user.click(cards()[1] as HTMLElement);
    expect(useStudioStore.getState().pickedTemplate?.id).toBe("data-story");
    expect(cards()[1]).toHaveAttribute("aria-checked", "true");
    expect(cards()[0]).toHaveAttribute("aria-checked", "false");
  });

  test("已有会话：不出模板卡（半路不能换版式），只留一句说明", () => {
    seed({ drafting: false });
    useSessionStore.setState({ sessionId: "s1" });
    render(<Hero />);

    expect(cards()).toHaveLength(0);
    expect(document.querySelector(".hero-note")).toBeInTheDocument();
    expect(document.querySelector(".scene-tabs")).toBeNull();
  });

  test("按场景筛选：默认全部、场景按固定顺序排，切换后只剩该场景卡片且选择保留", async () => {
    const user = userEvent.setup();
    seed({ templates: [template(), dataStory, launchFilm, paperExplainer] });
    render(<Hero />);

    // 场景来自模板本身（不写死）：全部 + 教学/科研/数据/商业/营销/创意/生活 顺序
    expect(tabs().map((tab) => tab.textContent)).toEqual(["全部", "科研", "数据", "营销", "生活"]);
    expect(tabs()[0]).toHaveAttribute("aria-selected", "true");
    expect(cards().map((card) => card.getAttribute("data-template"))).toEqual([
      "event-invite",
      "data-story",
      "product-launch-film",
      "paper-explainer",
    ]);

    await user.click(tabs().find((tab) => tab.textContent === "科研") as HTMLElement);
    expect(tabs().find((tab) => tab.textContent === "科研")).toHaveAttribute("aria-selected", "true");
    expect(tabs()[0]).toHaveAttribute("aria-selected", "false");
    expect(cards().map((card) => card.getAttribute("data-template"))).toEqual(["paper-explainer"]);

    // 筛选状态下也能选模板；切到别的场景再切回来，选中状态还在
    await user.click(cards()[0] as HTMLElement);
    expect(useStudioStore.getState().pickedTemplate?.id).toBe("paper-explainer");

    await user.click(tabs().find((tab) => tab.textContent === "数据") as HTMLElement);
    expect(cards().map((card) => card.getAttribute("data-template"))).toEqual(["data-story"]);

    await user.click(tabs().find((tab) => tab.textContent === "全部") as HTMLElement);
    expect(cards()).toHaveLength(4);
    expect(cards().find((card) => card.getAttribute("data-template") === "paper-explainer")).toHaveAttribute("aria-checked", "true");
  });

  test("只有一类模板时只出现「全部」和该场景两个标签", () => {
    seed({ templates: [launchFilm] });
    render(<Hero />);

    expect(tabs().map((tab) => tab.textContent)).toEqual(["全部", "营销"]);
    expect(cards()).toHaveLength(1);
  });

  test("后端没有模板：不渲染模板区", () => {
    seed({ templates: [] });
    render(<Hero />);

    expect(cards()).toHaveLength(0);
    expect(document.querySelector(".templates-head")).toBeNull();
    expect(document.querySelector(".scene-tabs")).toBeNull();
    expect(document.querySelector(".hero-note")).toBeNull();
  });
});
