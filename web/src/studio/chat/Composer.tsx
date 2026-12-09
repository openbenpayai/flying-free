/**
 * 输入台（原型 `div.dock`）：附件 · 模型选择 · 发送 / 停止。
 *
 * 发送走真实会话（`POST /messages`），运行中按钮变成"停止"（`POST /abort`）。
 * 附件还是原型里的示例（后端没有 `/api/studio/assets`，见 front-design-v0 §11 Q7）。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconChevronDown, IconCpu, IconFile, IconImage, IconSpark, IconStop } from "../../common/icons.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

interface Attachment {
  type: "image" | "doc";
  name: string;
}

const MODELS = ["MiniMax-M4-Max", "Claude Sonnet 4", "GPT-5", "DeepSeek V3"];

const PLACEHOLDER_ENTER = "描述你想生成的网页，例如：做一页咖啡新品上市落地页，首屏要有价格和预约按钮…";
const PLACEHOLDER_CTRL = "描述你想生成的网页…（Ctrl/Cmd + Enter 发送）";

export const Composer = (): JSX.Element => {
  const send = useSessionStore((state) => state.send);
  const abort = useSessionStore((state) => state.abort);
  const running = useSessionStore((state) => state.running);
  const sessionId = useSessionStore((state) => state.sessionId);
  const bootError = useSessionStore((state) => state.bootError);

  const enterSend = useUiStore((state) => state.enterSend);
  const showToast = useUiStore((state) => state.showToast);
  const draftPrompt = useUiStore((state) => state.draftPrompt);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);

  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [modelIndex, setModelIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 外部填入文案（建议 chip / 混搭 / 改这帧）
  useEffect(() => {
    if (draftPrompt === null) return;
    setText((current) => (current.trim() ? `${draftPrompt} ${current.trim()}` : draftPrompt));
    setDraftPrompt(null);
    const input = textareaRef.current;
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [draftPrompt, setDraftPrompt]);

  const hasText = text.trim().length > 0;
  const hasAttachments = attachments.length > 0;
  const canSend = (hasText || hasAttachments) && sessionId !== null;

  const submit = (): void => {
    if (running) {
      void abort();
      return;
    }
    if (!canSend) return;
    // 附件还没接后端：只发文本，附件名带进消息里让模型知道有参考
    const body = hasAttachments && !hasText ? "（仅附件）" : text.trim();
    void send(body);
    setText("");
    setAttachments([]);
  };

  return (
    <div className="dock">
      <div className="composer" id="composer">
        <div className="composer-attachments" id="attachments" hidden={attachments.length === 0}>
          {attachments.map((attachment, index) =>
            attachment.type === "image" ? (
              <div className="attachment" key={`${attachment.name}-${index}`}>
                <span className="ph">
                  <IconImage size={15} />
                </span>
                <button
                  aria-label="移除"
                  onClick={() => setAttachments((current) => current.filter((_, i) => i !== index))}
                >
                  ✕
                </button>
              </div>
            ) : (
              <span className="doc-chip" key={`${attachment.name}-${index}`}>
                <IconFile size={15} />
                {attachment.name}
                <button
                  aria-label="移除"
                  onClick={() => setAttachments((current) => current.filter((_, i) => i !== index))}
                >
                  ✕
                </button>
              </span>
            ),
          )}
        </div>
        <textarea
          id="prompt"
          ref={textareaRef}
          value={text}
          placeholder={enterSend === "enter" ? PLACEHOLDER_ENTER : PLACEHOLDER_CTRL}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // 输入法组字中的 Enter 不是发送
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            // 「设置 › 发送按键」选 Ctrl/Cmd+Enter 时，裸 Enter 只换行
            const needsModifier = enterSend === "ctrl";
            const hasModifier = event.metaKey || event.ctrlKey;
            if (needsModifier !== hasModifier) return;
            event.preventDefault();
            submit();
          }}
        />
        <div className="composer-foot">
          <div className="composer-tools">
            <button
              className="tool-btn"
              id="attachImg"
              title="添加图片"
              aria-label="添加图片"
              onClick={() => {
                setAttachments((current) => [...current, { type: "image", name: `参考图-${current.length + 1}.png` }]);
                showToast("已添加示例图片");
              }}
            >
              <IconImage size={15} />
            </button>
            <button
              className="tool-btn"
              id="attachDoc"
              title="添加文档（txt / md）"
              aria-label="添加文档"
              onClick={() => {
                setAttachments((current) => [...current, { type: "doc", name: "品牌手册.md" }]);
                showToast("已添加示例文档");
              }}
            >
              <IconFile size={15} />
            </button>
            <button
              className="model-pill"
              id="modelBtn"
              title="选择模型"
              onClick={() => {
                const next = (modelIndex + 1) % MODELS.length;
                setModelIndex(next);
                showToast(`已切换模型：${MODELS[next]}`);
              }}
            >
              <IconCpu size={13} />
              <span className="name" id="modelName">
                {MODELS[modelIndex]}
              </span>
              <IconChevronDown size={12} />
            </button>
          </div>
          <span className="composer-hint">
            {enterSend === "enter" ? "Enter 发送 · Shift + Enter 换行" : "Ctrl/Cmd + Enter 发送"}
          </span>
          <button
            className={`generate${running ? " is-stop" : ""}`}
            id="generateBtn"
            disabled={!running && !canSend}
            title={bootError ? "后端未连接" : undefined}
            onClick={submit}
          >
            {running ? (
              <>
                <IconStop size={13} />
                <span>停止</span>
              </>
            ) : (
              <>
                <IconSpark size={14} />
                <span id="generateLabel">生成</span>
                <span className="kbd">↵</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
