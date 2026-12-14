/**
 * 输入台（原型 `div.dock`）：模型选择 · 附件 · 发送 / 停止。
 *
 * 发送走真实会话（`POST /messages`），运行中按钮变成"停止"（`POST /abort`）。
 * 模型列表来自 `/api/bootstrap`（凭据配好的厂商才有），选中后同时写进设置作为新会话的默认模型。
 * 附件先上传到项目 `assets/`（`POST /api/studio/assets`），发送时把路径写进消息文本，agent 用
 * `list_dir` / `read_file` 就能看到。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconCheck, IconChevronDown, IconClose, IconCpu, IconPaperclip, IconSpark, IconStop } from "../../common/icons.tsx";
import { api } from "../../store/api.ts";
import type { UploadedAsset } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";
import { formatAttachmentBlock } from "./attachments.ts";
import { clearComposerDraft, loadComposerDraft, saveComposerDraft } from "./draftStore.ts";

const PLACEHOLDER_ENTER = "描述你想生成的网页，例如：做一页咖啡新品上市落地页，首屏要有价格和预约按钮…";
const PLACEHOLDER_CTRL = "描述你想生成的网页…（Ctrl/Cmd + Enter 发送）";

export const Composer = (): JSX.Element => {
  const send = useSessionStore((state) => state.send);
  const abort = useSessionStore((state) => state.abort);
  const running = useSessionStore((state) => state.running);
  const sessionId = useSessionStore((state) => state.sessionId);
  const sessionProjectId = useSessionStore((state) => state.projectId);
  const bootError = useSessionStore((state) => state.bootError);
  const sessionModel = useSessionStore((state) => state.model);
  const boot = useSessionStore((state) => state.boot);

  const models = useStudioStore((state) => state.models);
  const defaultModel = useStudioStore((state) => state.settings?.defaultModel ?? null);
  const snapshotProjectId = useStudioStore((state) => state.project?.project.id ?? null);
  const settingsProjectId = useStudioStore((state) => state.settings?.projectId ?? null);
  const drafting = useStudioStore((state) => state.drafting);
  const materializeProject = useStudioStore((state) => state.materializeProject);
  const refreshProject = useStudioStore((state) => state.refreshProject);
  const setDefaultModel = useStudioStore((state) => state.setDefaultModel);
  const showToast = useStudioStore((state) => state.showToast);
  const openSettings = useUiStore((state) => state.openSettings);

  /**
   * 附件上传到哪个项目：**会话所属的项目优先**。
   *
   * 不能直接用 `settings.projectId`：点了「新建项目」后它还指着上一个项目，而新项目要等第一条消息
   * 才落盘——那会把附件传进旧项目，agent 在新项目里怎么都找不到（真踩过）。
   * 草稿态（还没有项目）时为 null：文件先留在本地，发送时随新项目一起上传。
   */
  const targetProjectId = sessionProjectId ?? snapshotProjectId ?? (drafting ? null : settingsProjectId);

  const enterSend = useUiStore((state) => state.enterSend);
  const draftPrompt = useUiStore((state) => state.draftPrompt);
  const setDraftPrompt = useUiStore((state) => state.setDraftPrompt);

  // 挂载时恢复上次没发出去的内容（刷新 / 崩溃 / 发送失败都不该让用户白写）
  const [text, setText] = useState(() => loadComposerDraft());
  const [menuOpen, setMenuOpen] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAsset[]>([]);
  /** 草稿态选中的文件：还没有项目可传，发送时再上传 */
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
  const hasContent = text.trim().length > 0 || attachments.length > 0 || pendingFiles.length > 0;
  const canSend = hasContent && (sessionId !== null || drafting) && bootError === null;
  const current = models.find((model) => model.id === (sessionModel ?? defaultModel?.model)) ?? models[0];

  const [sending, setSending] = useState(false);

  // 边写边存：真发出去之后才清（见 submit）
  useEffect(() => {
    saveComposerDraft(text);
  }, [text]);

  /** 上传选中的文件；还没有项目（草稿态）时先留在本地，发送时随新项目一起上传。 */
  const pickFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    const picked = [...files];
    // 同一个文件可以再选一次
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (targetProjectId === null) {
      setPendingFiles((current) => [...current, ...picked]);
      return;
    }
    setUploading(true);
    try {
      const { assets } = await api.uploadAssets(picked, targetProjectId);
      setAttachments((current) => [...current, ...assets]);
      await refreshProject(targetProjectId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "上传失败");
    } finally {
      setUploading(false);
    }
  };

  /** 发送失败时把内容原样还给用户：宁可多留一次，也不能让十分钟写的东西消失。 */
  const restore = (draft: string, files: UploadedAsset[], waiting: File[]): void => {
    setText(draft);
    setAttachments(files);
    setPendingFiles(waiting);
  };

  const submit = (): void => {
    if (running) {
      void abort();
      return;
    }
    if (!canSend || sending) return;
    // 没配模型：先带用户去配置，输入留着（这一步失败最不该吃掉内容）
    if (models.length === 0) {
      showToast("还没有可用的模型，先加一个 LLM 端点");
      openSettings("models");
      return;
    }
    const trimmed = text.trim();
    // 附件只把路径告诉模型：文件已经在项目里，agent 用 list_dir / read_file 就能看到。
    const body = [trimmed, formatAttachmentBlock(attachments.map((asset) => asset.path))]
      .filter((part) => part !== "")
      .join("\n\n");
    const pending = pendingFiles;
    const sentAttachments = attachments;
    setText("");
    setAttachments([]);
    setPendingFiles([]);
    // 首次生成：先落盘建项目（用首条输入作标题）+ 建会话，再发消息。
    if (sessionId === null) {
      // 项目标题取首条输入的首行，避免多行长文本把标题撑爆。
      const title = (trimmed.split("\n").map((line) => line.trim()).find(Boolean)
        ?? sentAttachments[0]?.name
        ?? pending[0]?.name
        ?? "未命名项目").slice(0, 60);
      setSending(true);
      void (async () => {
        try {
          const projectId = await materializeProject(title);
          await boot({ sessionId: null, projectId });
          // boot 把错误吞进 bootError（后端没连上 / 没模型）：这里必须当成失败，把内容还回去
          const booted = useSessionStore.getState();
          if (booted.sessionId === null) throw new Error(booted.bootError ?? "会话没有建起来");
          // 草稿态攒下的文件：项目建好后再上传（传进**新**项目），再把路径补进消息。
          let finalBody = body;
          if (pending.length > 0) {
            const { assets } = await api.uploadAssets(pending, projectId);
            await refreshProject(projectId);
            finalBody = [trimmed, formatAttachmentBlock(assets.map((asset) => asset.path))]
              .filter((part) => part !== "")
              .join("\n\n");
          }
          if (!(await send(finalBody))) throw new Error("消息没有发出去");
          clearComposerDraft();
        } catch (error) {
          restore(trimmed, sentAttachments, pending);
          showToast(error instanceof Error ? error.message : "创建项目失败");
        } finally {
          setSending(false);
        }
      })();
      return;
    }
    void send(body).then((ok) => {
      if (ok) clearComposerDraft();
      else restore(trimmed, sentAttachments, pending);
    });
  };

  return (
    <div className="dock">
      <div className="composer" id="composer">
        {attachments.length > 0 || pendingFiles.length > 0 ? (
          <div className="attach-list" aria-label="附件">
            {attachments.map((asset) => (
              <span className="attach-chip" key={asset.path} title={asset.path}>
                <IconPaperclip size={12} />
                <span className="attach-name">{asset.name}</span>
                <button
                  type="button"
                  className="attach-remove"
                  aria-label={`移除附件 ${asset.name}`}
                  onClick={() => setAttachments((current) => current.filter((item) => item.path !== asset.path))}
                >
                  <IconClose size={11} />
                </button>
              </span>
            ))}
            {pendingFiles.map((file, index) => (
              <span className="attach-chip is-pending" key={`${file.name}-${index}`} title="发送时上传到新项目">
                <IconPaperclip size={12} />
                <span className="attach-name">{file.name}</span>
                <span className="attach-note">待上传</span>
                <button
                  type="button"
                  className="attach-remove"
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => setPendingFiles((current) => current.filter((_, position) => position !== index))}
                >
                  <IconClose size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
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
            <div
              className="model-menu"
              ref={menuRef}
              onKeyDown={(event) => {
                if (event.key === "Escape" && menuOpen) {
                  event.stopPropagation();
                  setMenuOpen(false);
                }
              }}
            >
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
                          type="button"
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
                          <span className="model-item-main">
                            <b>{model.name}</b>
                            <span>{model.providerName}</span>
                          </span>
                          {selected ? <IconCheck size={14} className="model-item-check" /> : null}
                        </button>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="attach-btn"
              id="attachBtn"
              aria-label="上传附件"
              title={targetProjectId === null
                ? "附件会在发送时上传到新项目"
                : "上传附件（图片 / 音频 / 视频 / 文本 / PDF）"}
              disabled={uploading || bootError !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconPaperclip size={13} />
              <span>{uploading ? "上传中…" : "附件"}</span>
            </button>
            <input
              ref={fileInputRef}
              className="attach-input"
              data-testid="attach-input"
              type="file"
              multiple
              hidden
              onChange={(event) => void pickFiles(event.target.files)}
            />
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
