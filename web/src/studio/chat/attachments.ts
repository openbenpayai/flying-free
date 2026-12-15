/**
 * 消息里的附件块。
 *
 * 发送时把附件路径写进用户消息文本（模型据此 `read_file`），渲染时再从文本里拆出来做成附件卡片。
 * 文本是唯一真相：会话落盘、刷新页面、换设备都能还原，不依赖前端内存里的上传结果。
 */
export const ATTACHMENT_HEADER = "附件（已上传到项目目录，可直接读取）：";

/** 拼附件块（没有附件就返回空串，调用方自己决定要不要拼进消息）。 */
export const formatAttachmentBlock = (paths: readonly string[]): string =>
  paths.length === 0 ? "" : `${ATTACHMENT_HEADER}\n${paths.map((path) => `- ${path}`).join("\n")}`;

export interface ParsedMessage {
  /** 去掉附件块之后的正文（可能为空） */
  text: string;
  /** 附件的项目内相对路径，按出现顺序 */
  paths: string[];
}

/** 从消息文本里拆出附件块；没有就原样返回。 */
export const parseAttachmentBlock = (text: string): ParsedMessage => {
  const index = text.indexOf(ATTACHMENT_HEADER);
  if (index === -1) return { text, paths: [] };
  const head = text.slice(0, index).trimEnd();
  const paths: string[] = [];
  const rest: string[] = [];
  for (const line of text.slice(index + ATTACHMENT_HEADER.length).split("\n")) {
    const match = /^-\s+(.+?)\s*$/.exec(line);
    if (match) paths.push(match[1] as string);
    else if (line.trim() !== "") rest.push(line);
  }
  return { text: [head, ...rest].filter((part) => part !== "").join("\n\n"), paths };
};

/**
 * 消息里的模板标记行。
 *
 * 和附件块同一个思路：文本是唯一真相。带模板发出的那条用户消息在文末记一行，
 * 会话落盘、刷新页面之后还能看出"这条是带着哪个模板发的"，不依赖前端内存里的选择。
 */
export const TEMPLATE_HEADER = "模板（已绑定到项目）：";

export interface MessageTemplate {
  /** 模板 id（= 技能名） */
  id: string;
  title: string;
  /** 画幅，如 `1:1` */
  canvas: string;
}

/** 拼模板标记行（没带模板就返回空串，调用方自己决定要不要拼进消息）。 */
export const formatTemplateBlock = (template: MessageTemplate): string =>
  `${TEMPLATE_HEADER}${template.id} · ${template.title} · ${template.canvas}`;

/** 从消息文本里拆出模板标记行（只在最后一行找）；没有就原样返回。 */
export const parseTemplateBlock = (text: string): { text: string; template: MessageTemplate | null } => {
  const lines = text.split("\n");
  const last = lines[lines.length - 1] ?? "";
  if (!last.startsWith(TEMPLATE_HEADER)) return { text, template: null };
  const [id, title, canvas] = last
    .slice(TEMPLATE_HEADER.length)
    .split(" · ")
    .map((part) => part.trim());
  if (!id || !title || !canvas) return { text, template: null };
  return { text: lines.slice(0, -1).join("\n").trimEnd(), template: { id, title, canvas } };
};

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

export const isImagePath = (path: string): boolean => IMAGE_EXT.test(path);

export const baseName = (path: string): string => path.split("/").pop() ?? path;

/** 人类可读的体积（附件卡片用）。 */
export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};
