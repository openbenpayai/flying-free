/**
 * 单条消息：用户气泡 / 助手正文（含思考块）/ 提示行。
 * class 沿用原型：`.msg` `.msg-user` `.msg-agent` `.msg-role` `.avatar` `.body` `.bubble`。
 */
import { useState, type JSX } from "react";
import { IconSpark } from "../../common/icons.tsx";
import { Markdown } from "../../common/Markdown.tsx";
import type { ChatItem } from "../../store/eventReducer.ts";
import { useSessionStore } from "../../store/sessionStore.ts";

export const UserMessage = ({ item }: { item: ChatItem }): JSX.Element => (
  <div className={`msg msg-user${item.pending ? " is-pending" : ""}${item.failed ? " is-failed" : ""}`}>
    <div className="bubble">{item.text}</div>
    {item.pending ? <div className="msg-foot">发送中…</div> : null}
    {item.failed ? (
      <div className="msg-foot is-danger">
        发送结果未确认
        <RetryButton text={item.text ?? ""} />
      </div>
    ) : null}
  </div>
);

const RetryButton = ({ text }: { text: string }): JSX.Element => {
  const retryFailed = useSessionStore((state) => state.retryFailed);
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn btn-sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await retryFailed(text);
        setBusy(false);
      }}
    >
      重试
    </button>
  );
};

export const AssistantMessage = ({ item }: { item: ChatItem }): JSX.Element => {
  const blocks = item.blocks ?? [];
  const thinking = blocks.filter((block) => block.kind === "thinking");
  const text = blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n");
  const streaming = item.message === undefined;

  return (
    <>
      <div className="msg-role">
        <span className="avatar">
          <IconSpark size={12} />
        </span>
        Flying Free
      </div>
      {thinking.length > 0 ? <ThinkingBlock text={thinking.map((block) => block.text).join("\n\n")} /> : null}
      {text ? (
        <div className="body">
          <Markdown text={text} />
        </div>
      ) : streaming && thinking.length === 0 ? (
        <div className="phase-line">
          <span className="spinner" aria-hidden="true" />
          <span>正在思考…</span>
        </div>
      ) : null}
    </>
  );
};

/** thinking 折叠成一行"思考过程"，默认收起（front-design-v0 §4.3）。 */
export const ThinkingBlock = ({ text }: { text: string }): JSX.Element => {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking">
      <button className="thinking-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="thinking-arrow">{open ? "▾" : "▸"}</span>
        思考过程
      </button>
      {open ? (
        <div className="thinking-body">
          <Markdown text={text} />
        </div>
      ) : null}
    </div>
  );
};

/** note / summary / 错误行：一条细分隔线 + 说明。 */
export const NoticeLine = ({
  item,
  onExpand,
}: {
  item: ChatItem;
  onExpand?: () => void;
}): JSX.Element => (
  <div className="notice">
    <span className="notice-text">
      {item.kind === "summary" ? "此处已摘要" : item.text}
      {item.kind === "summary" && item.text ? ` · ${item.text.slice(0, 40)}…` : ""}
    </span>
    {item.kind === "summary" && onExpand ? (
      <button className="notice-link" onClick={onExpand}>
        展开原文
      </button>
    ) : null}
  </div>
);
