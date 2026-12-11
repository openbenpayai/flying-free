/**
 * 输入台（原型 `div.dock`）：模型选择 · 发送 / 停止。
 *
 * 发送走真实会话（`POST /messages`），运行中按钮变成"停止"（`POST /abort`）。
 * 模型列表来自 `/api/bootstrap`（凭据配好的厂商才有），选中后同时写进设置作为新会话的默认模型。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconChevronDown, IconCpu, IconSpark, IconStop } from "../../common/icons.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const PLACEHOLDER_ENTER = "描述你想生成的网页，例如：做一页咖啡新品上市落地页，首屏要有价格和预约按钮…";
const PLACEHOLDER_CTRL = "描述你想生成的网页…（Ctrl/Cmd + Enter 发送）";

export const Composer = (): JSX.Element => {
  const send = useSessionStore((state) => state.send);
  const abort = useSessionStore((state) => state.abort);
  const running = useSessionStore((state) => state.running);
  const sessionId = useSessionStore((state) => state.sessionId);
  const bootError = useSessionStore((state) => state.bootError);
  const sessionModel = useSessionStore((state) => state.model);
  const boot = useSessionStore((state) => state.boot);

  const models = useStudioStore((state) => state.models);
  const defaultModel = useStudioStore((state) => state.settings?.defaultModel ?? null);
  const drafting = useStudioStore((state) => state.drafting);
  const materializeProject = useStudioStore((state) => state.materializeProject);
  const setDefaultModel = useStudioStore((state) => state.setDefaultModel);
  const showToast = useStudioStore((state) => state.showToast);
  const openSettings = useUiStore((state) => state.openSettings);

  const enterSend = useUiStore((state) => state.enterSend);
  const draftPrompt = useUiStore((state) => state.draftPrompt);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);

  const [text, setText] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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

  // 点外面关掉模型菜单
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  // 草稿态（还没建项目/会话）也允许发送：首次生成时才建项目。
  const canSend = text.trim().length > 0 && (sessionId !== null || drafting) && bootError === null;
  const current = models.find((model) => model.id === (sessionModel ?? defaultModel?.model)) ?? models[0];

  const [sending, setSending] = useState(false);

  const submit = (): void => {
    if (running) {
      void abort();
      return;
    }
    if (!canSend || sending) return;
    const trimmed = text.trim();
    setText("");
    // 首次生成：先落盘建项目（用首条输入作标题）+ 建会话，再发消息。
    if (sessionId === null) {
      // 项目标题取首条输入的首行，避免多行长文本把标题撑爆。
      const title = (trimmed.split("\n").map((line) => line.trim()).find(Boolean) ?? trimmed).slice(0, 60);
      setSending(true);
      void (async () => {
        try {
          const projectId = await materializeProject(title);
          await boot({ sessionId: null, projectId });
          await send(trimmed);
        } catch (error) {
          showToast(error instanceof Error ? error.message : "创建项目失败");
          setText(trimmed);
        } finally {
          setSending(false);
        }
      })();
      return;
    }
    void send(trimmed);
  };

  return (
    <div className="dock">
      <div className="composer" id="composer">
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
            <div className="model-menu" ref={menuRef}>
              <button
                className="model-pill"
                id="modelBtn"
                title="选择模型"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <IconCpu size={13} />
                <span className="name" id="modelName">
                  {current?.name ?? "未配置模型"}
                </span>
                <IconChevronDown size={12} />
              </button>
              {menuOpen ? (
                <div className="model-list" role="listbox" aria-label="模型">
                  {models.length === 0 ? (
                    <div className="model-empty">
                      <p>还没有可用的模型</p>
                      <button
                        className="btn btn-sm btn-soft"
                        onClick={() => {
                          setMenuOpen(false);
                          openSettings("models");
                        }}
                      >
                        去配置模型
                      </button>
                    </div>
                  ) : (
                    models.map((model) => {
                      const selected = model.provider === current?.provider && model.id === current?.id;
                      return (
                        <button
                          key={`${model.provider}:${model.id}`}
                          role="option"
                          aria-selected={selected}
                          className={selected ? "is-active" : undefined}
                          onClick={() => {
                            setMenuOpen(false);
                            void setDefaultModel(model.provider, model.id)
                              .then(() => showToast(`默认模型：${model.name}`))
                              .catch((error: unknown) => showToast(error instanceof Error ? error.message : "切换失败"));
                          }}
                        >
                          <b>{model.name}</b>
                          <span>{model.providerName}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>
          </div>
          <span className="composer-hint">
            {enterSend === "enter" ? "Enter 发送 · Shift + Enter 换行" : "Ctrl/Cmd + Enter 发送"}
          </span>
          <button
            className={`generate${running ? " is-stop" : ""}`}
            id="generateBtn"
            disabled={!running && (!canSend || sending)}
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
