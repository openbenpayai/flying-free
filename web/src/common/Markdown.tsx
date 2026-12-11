/**
 * Markdown 渲染：正文用 react-markdown + remark-gfm。
 * 样式完全交给 studio.css 的 `.msg-agent .body`（p / ul / li / code / strong）。
 */
import type { JSX } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export const Markdown = ({ text }: { text: string }): JSX.Element => (
  <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
);
