/**
 * 首屏空态（原型 `div.hero-wrap`）：问候 + 流程 + 四个示例需求 chip。
 * 点击 chip 把预填文案写进输入框（front-design-v0 §4.7）。
 */
import { Fragment, type JSX } from "react";
import { IconChevronRight, IconSpark, suggestionIcon } from "../../common/icons.tsx";
import { demoSuggestions } from "../../data/demo.ts";
import { useUiStore } from "../../store/uiStore.ts";

const FLOW = ["需求", "资料", "选稿", "预览", "导出"];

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
        {demoSuggestions.map((suggestion) => (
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
