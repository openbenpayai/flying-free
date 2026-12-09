/**
 * 对话流（原型 `div.stream`）。
 *
 * 两条来源：
 * - 真实会话（`sessionStore`）：用户消息、助手正文、思考块、工具卡片、选择卡、压缩提示；
 * - 演示状态（原型里的四段固定内容）：首屏没有会话时展示，演示态下补足原型的完整观感。
 *
 * 原型的 `data-view` 显隐换成条件渲染，class 完全一致。
 */
import { useEffect, useRef, type JSX, type ReactNode } from "react";
import { IconFile, IconSpark, IconCpu } from "../../common/icons.tsx";
import { Spinner } from "../../common/Spinner.tsx";
import { demoDrafts } from "../../data/demo.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import type { ChatItem } from "../../store/eventReducer.ts";
import { useUiStore, type DemoState } from "../../store/uiStore.ts";
import { AssistantMessage, NoticeLine, UserMessage } from "./MessageItem.tsx";
import { ToolCard } from "./ToolCard.tsx";
import { ChoiceCard } from "./cards/ChoiceCard.tsx";

const DemoMessage = ({ children }: { children: ReactNode }): JSX.Element => (
  <div className="msg msg-agent">
    <div className="msg-role">
      <span className="avatar">
        <IconSpark size={12} />
      </span>
      Flying Free
    </div>
    {children}
  </div>
);

const DemoUserMessage = ({ children }: { children: ReactNode }): JSX.Element => (
  <div className="msg msg-user">{children}</div>
);

const visibleIn = (views: DemoState[]) => (state: DemoState): boolean => views.includes(state);

/** 原型里「生成中」以外的状态显示已完成。 */
const SubagentStrip = ({ state }: { state: DemoState }): JSX.Element => {
  const settled = state !== "running";
  return (
    <div className={`subagents${settled ? " is-settled" : ""}`}>
      <span className="subagents-title">
        <IconCpu size={13} />
        <span>{settled ? "3 个并行子任务已完成" : "3 个并行子任务进行中"}</span>
      </span>
      <span className="subagent">
        <i />
        竞品结构 <span>42s</span>
      </span>
      <span className="subagent">
        <i />
        用户决策 <span>38s</span>
      </span>
      <span className="subagent">
        <i />
        视觉配色 <span>21s</span>
      </span>
    </div>
  );
};

const DemoStream = ({ state }: { state: DemoState }): JSX.Element => {
  const setTab = useUiStore((store) => store.setTab);
  const setDemoState = useUiStore((store) => store.setDemoState);
  const openModal = useUiStore((store) => store.openModal);
  const startExport = useUiStore((store) => store.startExport);
  const showToast = useUiStore((store) => store.showToast);
  const previewDraft = useUiStore((store) => store.previewDraft);
  const picked = useUiStore((store) => store.picked);

  const show = visibleIn(["running", "drafts", "preview"])(state);
  const showRunning = visibleIn(["running"])(state);
  const showDrafts = visibleIn(["drafts"])(state);
  const showPreview = visibleIn(["preview"])(state);

  const pickedName =
    picked === null
      ? "A 暖调叙事"
      : `${picked.toUpperCase()} ${{ a: "暖调叙事", b: "深色科技感", c: "卡片信息流" }[picked] ?? ""}`;

  return (
    <>
      {show ? (
        <DemoUserMessage>
          <div className="msg-attachments">
            <span>
              <IconFile size={12} /> 参考图 ×2
            </span>
            <span>
              <IconFile size={12} /> 品牌手册.md
            </span>
          </div>
          <div className="bubble">
            做一页咖啡新品「桂花燕麦拿铁」的上市落地页：首屏要能看到价格和上市日期，有一个预约试饮的按钮，整体温暖克制有质感，附上两张参考图和品牌手册。
          </div>
        </DemoUserMessage>
      ) : null}

      {show ? (
        <DemoMessage>
          <div className="body">
            <p>收到。我先把需求拆成可执行的创作简报，然后并行去查三路资料。</p>
          </div>
          <button className="tool">
            <IconFile size={13} />
            <span className="tool-name">write</span>
            <span className="tool-arg">brief.json</span>
            <span className="tool-state">✓ 已完成</span>
          </button>
          <SubagentStrip state={state} />
          {showRunning ? (
            <div className="phase-line">
              <Spinner />
              <span>正在并行采集 3 路资料…</span>
              <span>已排队 1 条</span>
            </div>
          ) : null}
        </DemoMessage>
      ) : null}

      {showRunning ? (
        <DemoMessage>
          <div className="body">
            <p>
              资料够了。共整理出 <strong>6 条关键结论</strong>和 2 条需要你确认的注意事项，现在开始写三个方向的草稿。
            </p>
          </div>
          <button className="tool">
            <IconFile size={13} />
            <span className="tool-name">write</span>
            <span className="tool-arg">drafts/02-dark.html</span>
            <span className="tool-state is-running">
              <Spinner />
              进行中
            </span>
          </button>
          <button className="tool">
            <IconFile size={13} />
            <span className="tool-name">write</span>
            <span className="tool-arg">drafts/03-cards.html</span>
            <span className="tool-state is-queued">排队中</span>
          </button>
          <div className="phase-line">
            <Spinner />
            <span>正在生成草稿 2 / 3</span>
          </div>
        </DemoMessage>
      ) : null}

      {showDrafts ? (
        <DemoMessage>
          <div className="body">
            <p>
              三个方向都写好了，右侧可以并排看差异。我推荐 <strong>A 暖调叙事</strong>
              ：首屏一屏内能同时看到标题、价格和预约按钮，最贴「上市页」的转化目标。
            </p>
            <ul>
              <li>
                <strong>A 暖调叙事</strong> — 图文分栏，氛围最好，桌面端表现最佳
              </li>
              <li>
                <strong>B 深色科技感</strong> — 冲击强，但和饮品主题有距离
              </li>
              <li>
                <strong>C 卡片信息流</strong> — 响应式最好，适合多 SKU 场景
              </li>
            </ul>
            <p>选一个方向，或者直接告诉我怎么混搭（比如「用 A 的开场 + C 的卡片」），我会基于它继续完善成片。</p>
          </div>
          <div className="result-card">
            <div className="result-card-thumb">
              <DemoThumb id="a" />
            </div>
            <div className="result-card-body">
              <div className="result-card-name">
                3 个草稿待选择 <span className="kind">阶段 3</span>
              </div>
              <div className="result-card-meta">A 暖调叙事 · B 深色科技感 · C 卡片信息流</div>
              <div className="result-card-actions">
                <button className="btn btn-sm btn-soft" onClick={() => setTab("drafts")}>
                  在右侧对比
                </button>
                <button className="btn btn-sm" onClick={() => setDemoState("preview")}>
                  先看 A 的预览
                </button>
              </div>
            </div>
          </div>
        </DemoMessage>
      ) : null}

      {showPreview ? (
        <DemoMessage>
          <div className="body">
            <p>
              已按 <strong>{pickedName}</strong> 完成正式版 <code>index.html</code>
              ：首屏标题、价格、上市日期和预约按钮都在一屏内，共 6 帧动画，桌面与移动端都已适配。
            </p>
            <p>右侧可以直接预览页面、逐帧检查动画；确认没问题就导出成片 MP4。</p>
          </div>
          <div className="result-card">
            <div className="result-card-thumb">
              <DemoThumb id={previewDraft} />
            </div>
            <div className="result-card-body">
              <div className="result-card-name">
                index.html <span className="kind">互动 HTML</span>
              </div>
              <div className="result-card-meta">6 帧 · 1280×720 · 14.2 KB</div>
              <div className="result-card-actions">
                <button className="btn btn-sm btn-soft" onClick={openModal}>
                  放大预览
                </button>
                <button className="btn btn-sm" onClick={startExport}>
                  导出视频
                </button>
              </div>
            </div>
          </div>
        </DemoMessage>
      ) : null}

      {showPreview ? (
        <DemoMessage>
          <div className="body">
            <p>
              成片已导出：<strong>index.mp4</strong>，1280×720 / 30fps / 6 秒，8.4 MB。右侧可以播放、逐帧定位，哪一帧想改直接点「改这帧」。
            </p>
          </div>
          <div className="result-card">
            <div className="result-card-thumb">
              <DemoThumb id="a" />
            </div>
            <div className="result-card-body">
              <div className="result-card-name">
                index.mp4 <span className="kind">视频成片</span>
              </div>
              <div className="result-card-meta">1280×720 · 30fps · 6s · 8.4 MB</div>
              <div className="result-card-actions">
                <button className="btn btn-sm btn-soft" onClick={() => setTab("stage")}>
                  在右侧播放
                </button>
                <button className="btn btn-sm" onClick={() => showToast("原型演示：下载 index.mp4")}>
                  下载
                </button>
              </div>
            </div>
          </div>
        </DemoMessage>
      ) : null}
    </>
  );
};

/** 结果卡缩略图：按自身宽度等比缩放 1280×720 的草稿。 */
const DemoThumb = ({ id }: { id: string }): JSX.Element => {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    const box = frame?.parentElement;
    if (!frame || !box) return;
    const fit = (): void => {
      const width = box.clientWidth;
      if (width > 0) frame.style.transform = `scale(${width / 1280})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [id]);
  return <iframe ref={ref} data-draft-frame={id} title="草稿预览" scrolling="no" srcDoc={demoDrafts[id] ?? demoDrafts.a ?? ""} />;
};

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
  const demoState = useUiStore((state) => state.demoState);

  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // 贴底时才自动滚；用户往上翻就不打扰
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pinnedRef.current) return;
    container.scrollTop = container.scrollHeight;
  }, [items, running, demoState]);

  const hasLive = items.length > 0;
  const showChat = demoState !== "empty" || hasLive;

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
        {demoState !== "empty" ? <DemoStream state={demoState} /> : null}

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
            <span>未连接后端（{bootError}）· 当前是原型演示内容</span>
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
      </div>
    </div>
  );
};
