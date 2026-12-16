/**
 * 首屏空态：问候 + 流程 + 场景化模板库。
 *
 * 模板来自后端（`/api/bootstrap` 的 `templates`，由随包技能的 frontmatter 派生），
 * 界面上不写死任何模板：加一个模板只需加一个 `SKILL.md`。
 * 模板按创作场景（教学 / 科研 / 数据 / 营销 / 创意 / 生活 …）发现，不再按长短视频分栏；
 * 场景只是帮助发现能力，不强制选择——不选场景、不选模板也可以直接描述需求。
 * 点一张模板卡 = 预填示例需求 + 绑定模板（仅草稿态）：首次生成时随项目落盘，
 * 模型先读模板正文，再按它的版式与画幅出页。
 */
import { Fragment, useState, type JSX } from "react";
import { ratioBoxOf } from "../../common/canvas.ts";
import { IconChevronRight, IconSpark, suggestionIcon } from "../../common/icons.tsx";
import type { TemplateInfo } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const FLOW = ["需求", "资料", "选稿", "预览", "导出"];

const ALL_SCENES = "全部";

/** 场景的展示顺序；模板里出现但不在表里的场景排在后面。 */
const SCENE_ORDER = ["教学", "科研", "数据", "商业", "营销", "创意", "生活"];

const sceneRank = (scene: string): number => {
  const index = SCENE_ORDER.indexOf(scene);
  return index === -1 ? SCENE_ORDER.length : index;
};

/** 表现形式 id → 中文名；未知值原样显示。 */
const FORMAT_LABELS: Record<string, string> = {
  explainer: "动画讲解",
  interactive: "交互演示",
  dataviz: "数据可视化",
  presentation: "演示汇报",
  poster: "海报",
  story: "故事短片",
  landing: "落地页",
};

const formatLabel = (format: string): string => FORMAT_LABELS[format] ?? format;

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
      data-domain={template.domain ?? ""}
      data-format={template.format}
      onClick={() => onPick(template)}
    >
      <span className="suggestion-head">
        <span className="suggestion-icon">{suggestionIcon(template.icon)}</span>
        <span className="suggestion-body">
          <b>{template.title}</b>
          <span>{template.summary}</span>
        </span>
      </span>
      <span className="suggestion-meta">
        <em className="suggestion-format">{formatLabel(template.format)}</em>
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
  const [scene, setScene] = useState<string>(ALL_SCENES);

  // 模板只能在还没有会话时绑定：已有项目半路换版式会前后不一致，要换就新建项目
  const canBind = drafting && sessionId === null;

  const choose = (template: TemplateInfo): void => {
    pickTemplate(template);
    setTemplatePrompt({ id: template.id, text: template.prompt });
  };

  const scenes = [...new Set(templates.map((template) => template.category))].sort(
    (a, b) => sceneRank(a) - sceneRank(b) || a.localeCompare(b),
  );
  // 模板库刷新后原来选中的场景可能已不存在：回落到「全部」
  const activeScene = scene !== ALL_SCENES && scenes.includes(scene) ? scene : ALL_SCENES;
  const visible = activeScene === ALL_SCENES ? templates : templates.filter((template) => template.category === activeScene);

  return (
    <div className="hero-wrap" data-view="empty">
      <div className="hero">
        <span className="eyebrow">
          <IconSpark size={12} />
          语言驱动的创作空间
        </span>
        <h2>
          描述想法，生成<em>可交互</em>的作品
        </h2>
        <p>从知识讲解到研究展示，从创意到成片：同一个提示词既能生成可操作的互动页面，也能导出可传播的视频。</p>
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
            <b>从场景开始</b>
            <span>点一个模板预填示例需求；也可以不选模板，直接描述你的想法</span>
          </div>
          <div className="scene-tabs" role="tablist" aria-label="创作场景">
            {[ALL_SCENES, ...scenes].map((item) => {
              const active = item === activeScene;
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`scene-tab${active ? " is-active" : ""}`}
                  data-scene={item}
                  onClick={() => setScene(item)}
                >
                  {item}
                </button>
              );
            })}
          </div>
          <div className="suggestions" id="suggestions" role="radiogroup" aria-label="模板">
            {visible.map((template) => (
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
