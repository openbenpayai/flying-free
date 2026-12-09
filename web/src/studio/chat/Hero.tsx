/**
 * 首屏空态（原型 `div.hero-wrap`）：问候 + 流程 + 四个示例需求 chip。
 * 点击 chip 把预填文案写进输入框（front-design-v0 §4.7）。
 * 示例文案是界面自带的引导内容，不是后端数据。
 */
import { Fragment, type JSX } from "react";
import { IconChevronRight, IconSpark, suggestionIcon } from "../../common/icons.tsx";
import { useUiStore } from "../../store/uiStore.ts";

const FLOW = ["需求", "资料", "选稿", "预览", "导出"];

const SUGGESTIONS: { icon: "spark" | "image" | "play" | "code"; title: string; text: string; prompt: string }[] = [
  {
    icon: "spark",
    title: "新品上市落地页",
    text: "首屏可见价格与上市日期，带预约按钮",
    prompt: "做一页咖啡新品上市落地页：首屏要有价格、上市日期和预约试饮按钮，整体温暖克制。",
  },
  {
    icon: "image",
    title: "产品介绍长图页",
    text: "分屏叙事 + 卖点卡片，适合发布会",
    prompt: "做一个产品介绍长图页：分屏叙事，卖点用卡片呈现，结尾有报名入口。",
  },
  {
    icon: "play",
    title: "数据故事短片",
    text: "把年报数据做成 6 秒可导出的成片",
    prompt: "把这份年度报告的关键数据做成一个 6 秒的数据故事短片，可以导出 mp4。",
  },
  {
    icon: "code",
    title: "交互原型 / 小工具",
    text: "可拖拽、可计算的单页小应用",
    prompt: "做一个可以拖拽调整预算的交互小工具，单页，不需要后端。",
  },
];

export const Hero = (): JSX.Element => {
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);

  return (
    <div className="hero-wrap" data-view="empty">
      <div className="hero">
        <span className="eyebrow">
          <IconSpark size={12} />
          语言驱动的创作空间
        </span>
        <h2>
          描述想法，生成<em>可预览</em>的作品
        </h2>
        <p>同一个提示词可以生成互动 HTML 和可导出的成片。先写清楚目标，剩下的交给工作台。</p>
        <div className="hero-flow">
          {FLOW.map((label, index) => (
            <Fragment key={label}>
              <span>{label}</span>
              {index < FLOW.length - 1 ? <IconChevronRight size={12} /> : null}
            </Fragment>
          ))}
        </div>
      </div>

      <div className="suggestions" id="suggestions">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion.title}
            className="suggestion"
            onClick={() => setDraftPrompt(suggestion.prompt)}
          >
            <span className="suggestion-icon">{suggestionIcon(suggestion.icon)}</span>
            <span>
              <b>{suggestion.title}</b>
              <span>{suggestion.text}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
