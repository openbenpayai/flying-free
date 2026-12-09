/**
 * 对话流（原型 `div.stream`）：只渲染真实会话的 item。
 * 原型的 `data-view` 显隐换成条件渲染，class 完全一致。
 */
import { useEffect, useRef, type JSX } from "react";
import { Spinner } from "../../common/Spinner.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import type { ChatItem } from "../../store/eventReducer.ts";
import { AssistantMessage, NoticeLine, UserMessage } from "./MessageItem.tsx";
import { ToolCard } from "./ToolCard.tsx";
import { ChoiceCard } from "./cards/ChoiceCard.tsx";

const LiveItem = ({ item }: { item: ChatItem }): JSX.Element | null => {
  const tools = useSessionStore((state) => state.tools);
  const choices = useSessionStore((state) => state.choices);

  switch (item.kind) {
    case "user":
      return <UserMessage item={item} />;
    case "assistant":
      return (
        <div className="msg msg-agent">
          <AssistantMessage item={item} />
        </div>
      );
    case "tool": {
      const card = item.toolCallId ? tools[item.toolCallId] : undefined;
      return card ? <ToolCard card={card} /> : null;
    }
    case "choice": {
      const card = item.toolCallId ? choices[item.toolCallId] : undefined;
      return card ? <ChoiceCard card={card} /> : null;
    }
    case "summary":
    case "note":
      return <NoticeLine item={item} />;
    default:
      return null;
  }
};

export const Transcript = (): JSX.Element => {
  const items = useSessionStore((state) => state.items);
  const running = useSessionStore((state) => state.running);
  const retry = useSessionStore((state) => state.retry);
  const lastError = useSessionStore((state) => state.lastError);
  const stopReason = useSessionStore((state) => state.stopReason);
  const bootError = useSessionStore((state) => state.bootError);
  const loading = useSessionStore((state) => state.loading);

  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // 贴底时才自动滚；用户往上翻就不打扰
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pinnedRef.current) return;
    container.scrollTop = container.scrollHeight;
  }, [items, running]);

  const showChat = items.length > 0 || bootError !== null;

  return (
    <div
      className="stream"
      data-view="chat"
      hidden={!showChat}
      ref={scrollRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}
    >
      <div className="stream-inner" id="streamInner" ref={innerRef}>
        {items.map((item) => (
          <LiveItem key={item.key} item={item} />
        ))}

        {retry ? (
          <div className="phase-line is-warn">
            <Spinner />
            <span>
              第 {retry.attempt} 次重试将在 {Math.round(retry.delayMs / 1000)}s 后开始：{retry.message}
            </span>
          </div>
        ) : null}

        {lastError ? (
          <div className="phase-line is-danger">
            <span>{lastError.message}</span>
          </div>
        ) : null}

        {bootError ? (
          <div className="phase-line is-danger">
            <span>未连接后端（{bootError}）</span>
          </div>
        ) : null}

        {!running && stopReason === "aborted" ? (
          <div className="phase-line">
            <span>已停止</span>
          </div>
        ) : null}

        {running && items.length > 0 ? (
          <div className="phase-line">
            <Spinner />
            <span>运行中…</span>
          </div>
        ) : null}

        {!running && !loading && items.length === 0 && !bootError ? (
          <div className="phase-line">
            <span>还没有对话。描述你的想法，agent 会开始生成。</span>
          </div>
        ) : null}
      </div>
    </div>
  );
};
