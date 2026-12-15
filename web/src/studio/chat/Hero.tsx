/**
 * 首屏空态：问候 + 流程 + 模板库。
 *
 * 模板来自后端（`/api/bootstrap` 的 `templates`，由随包技能的 frontmatter 派生），
 * 界面上不写死任何模板：加一个模板只需加一个 `SKILL.md`。
 * 点一张模板卡 = 预填示例需求 + 绑定模板（仅草稿态）：首次生成时随项目落盘，
 * 模型先读模板正文，再按它的版式与画幅出页。
 */
import { Fragment, type JSX } from "react";
import { ratioBoxOf } from "../../common/canvas.ts";
import { IconChevronRight, IconSpark, suggestionIcon } from "../../common/icons.tsx";
import type { TemplateInfo } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const FLOW = ["需求", "资料", "选稿", "预览", "导出"];

/** 建议时长（毫秒）→ "5 秒"；没写就不显示。 */
const durationLabel = (durationMs: number | undefined): string | null =>
  durationMs === undefined ? null : `${Math.round(durationMs / 1000)} 秒`;

const TemplateCard = ({
  template,
  picked,
  onPick,
}: {
  template: TemplateInfo;
  picked: boolean;
  onPick: (template: TemplateInfo) => void;
}): JSX.Element => {
  const box = ratioBoxOf(template.canvas);
  const duration = durationLabel(template.durationMs);
  return (
    <button
      type="button"
      className={`suggestion${picked ? " is-picked" : ""}`}
      role="radio"
      aria-checked={picked}
      data-template={template.id}
      onClick={() => onPick(template)}
    >
      <span className="suggestion-icon">{suggestionIcon(template.icon)}</span>
      <span className="suggestion-body">
        <b>{template.title}</b>
        <span>{template.summary}</span>
      </span>
      <span className="suggestion-meta">
        <span className="suggestion-ratio">
          <i style={{ width: box.width, height: box.height }} />
          {template.canvas}
        </span>
        <span>{[template.category, duration].filter(Boolean).join(" · ")}</span>
      </span>
    </button>
  );
};

export const Hero = (): JSX.Element => {
  const templates = useStudioStore((state) => state.templates);
  const picked = useStudioStore((state) => state.pickedTemplate);
  const pickTemplate = useStudioStore((state) => state.pickTemplate);
  const drafting = useStudioStore((state) => state.drafting);
  const sessionId = useSessionStore((state) => state.sessionId);
  const setTemplatePrompt = useUiStore((state) => state.setTemplatePrompt);

  // 模板只能在还没有会话时绑定：已有项目半路换版式会前后不一致，要换就新建项目
  const canBind = drafting && sessionId === null;

  const choose = (template: TemplateInfo): void => {
    pickTemplate(template);
    setTemplatePrompt({ id: template.id, text: template.prompt });
  };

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

      {canBind && templates.length > 0 ? (
        <div className="templates">
          <div className="templates-head">
            <b>从模板开始</b>
            <span>点一个模板：预填示例需求，并按它的版式与画幅出页</span>
          </div>
          <div className="suggestions" id="suggestions" role="radiogroup" aria-label="模板">
            {templates.map((template) => (
              <TemplateCard
                key={template.id}
                template={template}
                picked={picked?.id === template.id}
                onPick={choose}
              />
            ))}
          </div>
        </div>
      ) : sessionId !== null ? (
        <p className="hero-note">这个项目还没有对话，在下方描述要做什么；想从模板开始，先点「新建项目」。</p>
      ) : null}
    </div>
  );
};
