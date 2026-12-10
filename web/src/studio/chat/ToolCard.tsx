/**
 * 工具卡片（front-design-v0 §8）：一行摘要 + 可展开的细节。
 * 原型形态：`button.tool` = 图标 · 工具名 · 参数 · 状态。
 */
import { useState, type JSX } from "react";
import { IconBot, IconCode, IconCpu, IconFile, IconSearch } from "../../common/icons.tsx";
import { Spinner } from "../../common/Spinner.tsx";
import { toolDetails, toolResultSummary, type ToolCard as ToolCardModel } from "../../store/eventReducer.ts";

const iconFor = (name: string): JSX.Element => {
  if (name === "read_file" || name === "write_file" || name === "edit_file" || name === "list_dir") {
    return <IconFile size={13} />;
  }
  if (name === "read_skill") return <IconCpu size={13} />;
  if (name === "spawn_subagents") return <IconBot size={13} />;
  if (name.startsWith("web_")) return <IconSearch size={13} />;
  return <IconCode size={13} />;
};

/** 参数摘要：路径 / 技能名 / 查询词；流式期间不显示半截 JSON。 */
const argsSummary = (card: ToolCardModel): string => {
  const args = card.args;
  if (args && typeof args === "object") {
    const record = args as Record<string, unknown>;
    for (const key of ["path", "name", "query", "url", "question"]) {
      const value = record[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    if (Array.isArray(record.tasks)) return `${record.tasks.length} 个子任务`;
    const keys = Object.keys(record);
    return keys.length > 0 ? `{${keys.join(", ")}}` : "";
  }
  return "";
};

const stateLabel = (card: ToolCardModel): { text: string; className: string } => {
  switch (card.state) {
    case "queued":
      return { text: "排队中", className: "is-queued" };
    case "running":
      return { text: "进行中", className: "is-running" };
    case "error":
      return { text: "✕ 失败", className: "is-error" };
    default:
      return { text: "✓ 已完成", className: "" };
  }
};

const duration = (card: ToolCardModel): string => {
  const ms = card.durationMs ?? (card.endedAt !== undefined ? card.endedAt - card.startedAt : undefined);
  if (ms === undefined || ms < 0) return "";
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
};

/** 结果摘要：优先用 `details`（fs 工具的 diff / 行数 / 字节），否则截断结果文本。
 *  不重复路径——参数摘要里已经有一个了。 */
const resultSummary = (card: ToolCardModel): string => {
  const details = toolDetails(card.result);
  if (details) {
    const diff = details.diff as { added?: number; removed?: number } | undefined;
    if (diff && (diff.added || diff.removed)) return `+${diff.added ?? 0} −${diff.removed ?? 0}`;
    if (typeof details.lines === "number") return `${details.lines} 行`;
    if (typeof details.bytes === "number") return `${formatBytes(details.bytes)}`;
    if (typeof details.replacements === "number") return `${details.replacements} 处`;
    if (Array.isArray(details.tasks)) {
      const failed = typeof details.failed === "number" ? details.failed : 0;
      return failed > 0 ? `${failed} 个失败` : `${details.tasks.length} 个完成`;
    }
    if (Array.isArray(details.entries)) return `${details.entries.length} 项`;
  }
  const text = toolResultSummary(card.result);
  const firstLine = text.split("\n").find((line) => line.trim().length > 0) ?? "";
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
};

const formatBytes = (bytes: number): string =>
  bytes < 1024 ? `${bytes} 字节` : `${(bytes / 1024).toFixed(1)} KB`;

export const ToolCard = ({ card }: { card: ToolCardModel }): JSX.Element => {
  const [open, setOpen] = useState(false);
  const state = stateLabel(card);
  const summary = card.state === "done" || card.state === "error" ? resultSummary(card) : "";
  const details = toolDetails(card.result);
  const diff = details?.diff as { added?: number; removed?: number; preview?: string[] } | undefined;
  const resultText = toolResultSummary(card.result);
  const expandable = Boolean(diff?.preview?.length || resultText);

  return (
    <div className="tool-wrap">
      <button
        className="tool"
        aria-expanded={expandable ? open : undefined}
        onClick={() => {
          if (expandable) setOpen(!open);
        }}
      >
        {iconFor(card.toolName)}
        <span className="tool-name">{card.toolName || "tool"}</span>
        <span className="tool-arg">
          {card.state === "running" && !argsSummary(card) ? "正在写参数…" : argsSummary(card)}
          {summary ? ` · ${summary}` : ""}
        </span>
        <span className={`tool-state ${state.className}`}>
          {card.state === "running" ? <Spinner /> : null}
          {state.text}
          {duration(card) ? ` · ${duration(card)}` : ""}
        </span>
      </button>

      {card.subtasks && card.subtasks.length > 0 ? (
        <ul className="subtasks" data-subtasks>
          {card.subtasks.map((task) => (
            <li key={task.index} className={`subtask is-${task.state}`} data-subtask={task.index} title={task.error}>
              <span className="subtask-label">{task.label}</span>
              <span className="subtask-state">
                {task.state === "running" ? <Spinner /> : task.state === "done" ? "✓" : "✕"}
                {task.state === "running" ? "进行中" : task.state === "done" ? "完成" : "失败"}
                {task.durationMs !== undefined ? ` · ${(task.durationMs / 1000).toFixed(1)}s` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {open && expandable ? (
        <div className="tool-detail">
          {diff?.preview?.length ? (
            <pre className="tool-diff">
              {diff.preview.map((line, index) => (
                <span key={index} className={line.startsWith("+") ? "is-add" : line.startsWith("-") ? "is-del" : undefined}>
                  {line}
                </span>
              ))}
            </pre>
          ) : null}
          {!diff?.preview?.length && resultText ? <pre className="tool-result">{resultText}</pre> : null}
        </div>
      ) : null}
    </div>
  );
};
