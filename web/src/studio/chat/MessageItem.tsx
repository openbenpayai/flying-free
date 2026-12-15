/**
 * 单条消息：用户气泡 / 助手正文（含思考块）/ 提示行。
 * class 沿用原型：`.msg` `.msg-user` `.msg-agent` `.msg-role` `.avatar` `.body` `.bubble`。
 */
import { useState, type JSX } from "react";
import { ratioBoxOf } from "../../common/canvas.ts";
import { IconFile, IconSpark } from "../../common/icons.tsx";
import { Markdown } from "../../common/Markdown.tsx";
import { projectFileUrl } from "../../store/api.ts";
import type { ChatItem } from "../../store/eventReducer.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { baseName, formatBytes, isImagePath, parseAttachmentBlock, parseTemplateBlock, type MessageTemplate } from "./attachments.ts";

export const UserMessage = ({ item }: { item: ChatItem }): JSX.Element => {
  // 附件路径在文本里（模型要 read_file），这里拆出来做成卡片，别让用户看一串裸路径。
  const { text, paths } = parseAttachmentBlock(item.text ?? "");
  // 模板标记行同理：拆出来做成气泡里的模板标签，别让用户看一行裸标记。
  const { text: body, template: marked } = parseTemplateBlock(text);
  // 没有标记行的老消息（这个功能之前发的）：项目绑定了模板，就在第一条用户消息上补出来——
  // 模板只在建项目时绑定，那一条就是绑定它的那条。
  const projectTemplate = useStudioStore((state) => state.project?.project.template ?? null);
  const projectCanvas = useStudioStore((state) => state.project?.project.canvas ?? null);
  const templates = useStudioStore((state) => state.templates);
  const isFirst = useSessionStore((state) => state.items.find((candidate) => candidate.kind === "user")?.key === item.key);
  const template =
    marked ??
    (isFirst && projectTemplate
      ? {
          id: projectTemplate,
          title: templates.find((candidate) => candidate.id === projectTemplate)?.title ?? projectTemplate,
          canvas: projectCanvas ?? "",
        }
      : null);
  return (
    <div className={`msg msg-user${item.pending ? " is-pending" : ""}${item.failed ? " is-failed" : ""}`}>
      <div className="bubble">
        {template ? <TemplateTag template={template} /> : null}
        {body}
        {paths.length > 0 ? <AttachmentList paths={paths} /> : null}
      </div>
      {item.pending ? <div className="msg-foot">发送中…</div> : null}
      {item.failed ? (
        <div className="msg-foot is-danger">
          发送结果未确认
          <RetryButton text={item.text ?? ""} />
        </div>
      ) : null}
    </div>
  );
};

/** 气泡里的模板标签：这条消息是带着哪个模板发的。 */
const TemplateTag = ({ template }: { template: MessageTemplate }): JSX.Element => (
  <span className="template-chip is-bound msg-template">
    <span className="template-label">模板</span>
    <b>{template.title}</b>
    {template.canvas ? (
      <span className="template-ratio">
        <i style={ratioBoxOf(template.canvas)} />
        {template.canvas}
      </span>
    ) : null}
  </span>
);

/** 附件卡片：图片给缩略图，其余给文件图标；体积取项目快照里的文件树。 */
const AttachmentList = ({ paths }: { paths: string[] }): JSX.Element => {
  const projectId =
    useSessionStore((state) => state.projectId)
    ?? useStudioStore((state) => state.project?.project.id ?? state.settings?.projectId ?? null);
  const files = useStudioStore((state) => state.project?.files ?? []);

  return (
    <div className="msg-attach">
      {paths.map((path) => {
        const name = baseName(path);
        const bytes = files.find((file) => file.path === path)?.bytes;
        const url = projectId === null ? undefined : projectFileUrl(projectId, path);
        const image = url !== undefined && isImagePath(name);
        return (
          <a className="msg-attach-item" key={path} href={url} target="_blank" rel="noreferrer" title={path}>
            {image ? <img src={url} alt={name} loading="lazy" /> : <IconFile size={14} />}
            <span className="msg-attach-meta">
              <span className="msg-attach-name">{name}</span>
              {bytes === undefined ? null : <span className="msg-attach-size">{formatBytes(bytes)}</span>}
            </span>
          </a>
        );
      })}
    </div>
  );
};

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
