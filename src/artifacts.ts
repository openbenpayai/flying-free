/**
 * 项目目录里的产物约定。
 *
 * - `page.html`：agent 写的单文件互动页面（画布预览与导出的入口）
 * - 成片：按用户意图命名（`brief.json` 的 `title` → `.project.json` 的 `title` → 「成片.mp4」），
 *   导出时由 `defaultVideoFile` 算出默认文件名；已有成片由 `findVideoFile` 从项目根目录识别。
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const PAGE_FILE = "page.html";

/** 自检产出的预览图：拼图、定点拼图、问题处局部截图与作品封面。 */
export const COVER_IMAGE = "cover.jpg";
export const PREVIEW_IMAGE = "preview.jpg";
export const PREVIEW_DETAIL_IMAGE = "preview-detail.jpg";

/**
 * 自检预览图（项目根目录）：`preview.jpg`、`preview-detail.jpg`、`preview-crop-<n>.jpg`、`cover.jpg`。
 *
 * 它们是工具产物，不是作品内容：不参与依赖指纹（否则一次自检就会把刚导出的成片标成过期）、
 * 不进版本快照、也不进交付 ZIP。
 */
export const isPreviewArtifact = (name: string): boolean =>
  name === COVER_IMAGE ||
  name === PREVIEW_IMAGE ||
  name === PREVIEW_DETAIL_IMAGE ||
  /^preview-crop-\d+\.jpg$/.test(name) ||
  // 多组自检生成的 preview-<组名>.jpg / preview-detail-<组名>.jpg（组名由工具按分组名生成）
  /^preview-(?!crop-)[A-Za-z0-9_-]+\.jpg$/.test(name) ||
  /^preview-detail-[A-Za-z0-9_-]+\.jpg$/.test(name);

/** 没有可用标题时的成片名（不含扩展名）。 */
export const FALLBACK_VIDEO_TITLE = "成片";
/** 文件名主干最多保留多少个字符：太长的用户原话截断，免得超出常见文件系统 255 字节上限。 */
export const MAX_VIDEO_TITLE_CHARS = 40;

/**
 * 把标题清洗成安全的文件名主干（不含 `.mp4`）。
 *
 * 去掉路径分隔符与 Windows / macOS 都敏感的字符，压缩空白、去掉首尾点和空格；
 * 空标题退回「成片」。
 */
export const videoTitleOf = (title: string | undefined): string => {
  const cleaned = (title ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.mp4$/i, "")
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");
  const clipped = Array.from(cleaned).slice(0, MAX_VIDEO_TITLE_CHARS).join("").replace(/[.\s]+$/, "");
  return clipped || FALLBACK_VIDEO_TITLE;
};

export const videoFileName = (title?: string, suffix?: string): string => {
  const cleanSuffix = (suffix ?? "").replace(/[^A-Za-z0-9-]/g, "");
  return `${videoTitleOf(title)}${cleanSuffix ? `-${cleanSuffix}` : ""}.mp4`;
};

const readTitle = async (file: string): Promise<string | undefined> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const title = (parsed as { title?: unknown }).title;
    return typeof title === "string" && title.trim() ? title.trim() : undefined;
  } catch {
    return undefined;
  }
};

/** 默认成片文件名：优先 `brief.json` 里提炼过的标题，其次项目元信息的标题。 */
export const defaultVideoFile = async (projectDir: string, suffix?: string): Promise<string> => {
  const title = (await readTitle(join(projectDir, "brief.json"))) ?? (await readTitle(join(projectDir, ".project.json")));
  return videoFileName(title, suffix);
};

/** 按交付规格（如 `16x9-1080p`）命名的成片文件：不同规格独立保存，不互相覆盖。 */
export const defaultSpecVideoFile = async (projectDir: string, specKey: string): Promise<string> =>
  defaultVideoFile(projectDir, specKey);

/** 项目根目录下已有的 mp4 成片（忽略隐藏文件与临时文件）；多个时取最新修改的。 */
export const findVideoFile = async (projectDir: string): Promise<string | null> => {
  const entries = await readdir(projectDir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && entry.name.toLowerCase().endsWith(".mp4"))
    .map((entry) => entry.name);
  if (names.length === 0) return null;
  if (names.length === 1) return names[0] ?? null;
  const withTime = await Promise.all(
    names.map(async (name) => ({
      name,
      mtime: await stat(join(projectDir, name)).then((info) => info.mtimeMs).catch(() => 0),
    })),
  );
  withTime.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  return withTime[0]?.name ?? null;
};
