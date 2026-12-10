/**
 * 选择卡（`ask_choice`，front-design-v0 §4.4）：
 * 题干 · 选项行（label + detail）· 单选 / 多选 · 确定 / 跳过。
 * 提交走 `POST /api/sessions/:id/choices/:toolCallId`。
 */
import { useState, type JSX } from "react";
import type { ChoiceCard as ChoiceCardModel } from "../../../store/eventReducer.ts";
import { useSessionStore } from "../../../store/sessionStore.ts";

/**
 * 选项上挂了阶段动作时的小标签（`action` 的白名单见 `studio/workflow.ts` 的 `parseChoiceAction`）。
 * 选稿写成 `select_draft:<草稿 id>`，所以按前缀判断。
 */
const actionLabel = (action: string): string => {
  if (action.startsWith("select_draft")) return "选定这个方向";
  if (action === "start_export") return "开始导出";
  if (action === "request_more_directions") return "重新出一批";
  return "推进到下一阶段";
};

export const ChoiceCard = ({ card }: { card: ChoiceCardModel }): JSX.Element => {
  const answerChoice = useSessionStore((state) => state.answerChoice);
  const cancelChoice = useSessionStore((state) => state.cancelChoice);
  const [selected, setSelected] = useState<string[]>([]);

  const done = card.resolved;
  const submitting = card.submitting === true;

  const toggle = (id: string): void => {
    if (done || submitting) return;
    setSelected((current) => {
      if (!card.allowMultiple) return [id];
      return current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
    });
  };

  const picked = card.selectedIds ?? selected;

  return (
    <div className={`choice-card${done ? " is-done" : ""}`}>
      <div className="choice-question">{card.question}</div>
      <div className="choice-options" role={card.allowMultiple ? "group" : "radiogroup"}>
        {card.options.map((option) => {
          const isSelected = picked.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              className={`choice-option${isSelected ? " is-selected" : ""}`}
              role={card.allowMultiple ? "checkbox" : "radio"}
              aria-checked={isSelected}
              disabled={done || submitting}
              onClick={() => toggle(option.id)}
            >
              <span className={`choice-mark${card.allowMultiple ? " is-box" : ""}`} aria-hidden="true" />
              <span className="choice-text">
                <span className="choice-label">
                  {option.label}
                  {option.action ? <span className="choice-action">{actionLabel(option.action)}</span> : null}
                </span>
                {option.detail ? <span className="choice-detail">{option.detail}</span> : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="choice-foot">
        {done ? (
          <span className="choice-done">
            {card.cancelled
              ? "已取消"
              : `已提交${picked.length > 0 ? `：${card.options
                  .filter((option) => picked.includes(option.id))
                  .map((option) => option.label)
                  .join("、")}` : ""}`}
          </span>
        ) : (
          <>
            <button
              className="btn btn-primary"
              disabled={submitting || selected.length === 0}
              onClick={() => void answerChoice(card.toolCallId, selected)}
            >
              {submitting ? "提交中…" : "确定"}
            </button>
            <button className="btn" disabled={submitting} onClick={() => void cancelChoice(card.toolCallId)}>
              跳过
            </button>
          </>
        )}
      </div>
    </div>
  );
};
