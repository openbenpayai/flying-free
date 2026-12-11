/**
 * 文件面板：项目目录里的真实文件树（`studioStore.project.files`）。
 * 分类筛选 + 目录层级；点页面 / 视频在画布打开，其余下载。
 */
import type { JSX } from "react";
import { IconCode, IconDownload, IconFile, IconFolder, IconImage, IconVideo } from "../../common/icons.tsx";
import { projectFileUrl } from "../../store/api.ts";
import type { ProjectFile } from "../../store/protocol.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

export type FileKind = "page" | "video" | "image" | "dir" | "script" | "other";

const PAGE_EXT = new Set(["html", "htm"]);
const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"]);
const SCRIPT_EXT = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "py", "sh", "mjs"]);

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_FILES: ProjectFile[] = [];

export const kindOf = (file: ProjectFile): FileKind => {
  if (file.type === "dir") return "dir";
  const dot = file.name.lastIndexOf(".");
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (PAGE_EXT.has(ext)) return "page";
  if (VIDEO_EXT.has(ext)) return "video";
  if (IMAGE_EXT.has(ext)) return "image";
  if (SCRIPT_EXT.has(ext)) return "script";
  return "other";
};

export const formatBytes = (bytes: number | undefined): string => {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const FileIcon = ({ kind }: { kind: FileKind }): JSX.Element => {
  switch (kind) {
    case "dir":
      return <IconFolder size={14} className="file-icon" />;
    case "video":
      return <IconVideo size={14} className="file-icon is-video" />;
    case "image":
      return <IconImage size={14} className="file-icon is-image" />;
    case "page":
      return <IconCode size={14} className="file-icon is-page" />;
    default:
      return <IconFile size={14} className="file-icon" />;
  }
};

const FILTERS: { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "page", label: "页面" },
  { key: "video", label: "视频" },
  { key: "image", label: "图片" },
  { key: "dir", label: "文件夹" },
];

export const FilesPane = (): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const files = useStudioStore((state) => state.project?.files ?? NO_FILES);
  const truncated = useStudioStore((state) => state.project?.truncated ?? false);
  const loading = useStudioStore((state) => state.loading);
  const refreshProject = useStudioStore((state) => state.refreshProject);

  const fileFilter = useUiStore((state) => state.fileFilter);
  const setFileFilter = useUiStore((state) => state.setFileFilter);
  const setTab = useUiStore((state) => state.setTab);
  const setCanvas = useUiStore((state) => state.setCanvas);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);

  const counts = new Map<string, number>([["all", files.length]]);
  for (const file of files) {
    const kind = kindOf(file);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }

  // 顶层项 + 它下面的子项（按路径深度缩进）；筛到具体类别时目录保留、子项按类别过滤
  const rows: { file: ProjectFile; depth: number }[] = [];
  const top = files.filter((file) => !file.path.includes("/"));
  for (const file of top) {
    const kind = kindOf(file);
    const children = files.filter((candidate) => candidate.path.startsWith(`${file.path}/`));
    const selfVisible = fileFilter === "all" || kind === fileFilter;
    const childVisible =
      fileFilter !== "all" && fileFilter !== "dir" && children.some((child) => kindOf(child) === fileFilter);
    if (!selfVisible && !childVisible) continue;
    rows.push({ file, depth: 0 });
    for (const child of children) {
      if (fileFilter !== "all" && fileFilter !== "dir" && kindOf(child) !== fileFilter) continue;
      rows.push({ file: child, depth: child.path.split("/").length - 1 });
    }
  }

  const open = (file: ProjectFile): void => {
    const kind = kindOf(file);
    if (kind === "page" || kind === "video") {
      setCanvas({ kind, path: file.path });
      setCanvasMode(kind === "video" ? "video" : "page");
      setTab("stage");
    }
  };

  return (
    <>
      <div className="files-head">
        <b>生成文件</b>
        <span className="spacer" />
        <span className="export-meta">{files.length} 项</span>
        <button className="btn btn-sm btn-soft" id="filesRefresh" title="重新读取项目目录" onClick={() => void refreshProject()}>
          刷新
        </button>
      </div>
      <div className="filters">
        {FILTERS.map((filter) => (
          <button
            key={filter.key}
            className={`filter${fileFilter === filter.key ? " is-active" : ""}`}
            data-filter={filter.key}
            onClick={() => setFileFilter(filter.key)}
          >
            {filter.label}
            <span>{counts.get(filter.key) ?? 0}</span>
          </button>
        ))}
      </div>
      {rows.length > 0 ? (
        rows.map(({ file, depth }) => {
          const kind = kindOf(file);
          const openable = kind === "page" || kind === "video";
          return (
            <div
              className={`file-row${kind === "dir" ? " is-dir" : ""}${depth > 0 ? " is-indent" : ""}`}
              data-file={file.path}
              key={file.path}
              onClick={() => open(file)}
            >
              <span className="caret">{kind === "dir" ? "▾" : ""}</span>
              <FileIcon kind={kind} />
              <span className="name" title={file.path}>
                {file.name}
              </span>
              <span className="size">{formatBytes(file.bytes)}</span>
              {kind === "dir" || !projectId ? null : (
                <a
                  className="dl"
                  title={`下载 ${file.name}`}
                  aria-label={`下载 ${file.name}`}
                  href={projectFileUrl(projectId, file.path, true)}
                  download={file.name}
                  onClick={(event) => event.stopPropagation()}
                >
                  <IconDownload size={13} />
                </a>
              )}
              {openable ? null : <span className="sr-only">（点页面或视频可在画布打开）</span>}
            </div>
          );
        })
      ) : (
        <div className="blank">
          <div>
            <p>{loading ? "正在读取项目…" : files.length === 0 ? "项目目录还是空的" : "这一类还没有文件"}</p>
          </div>
        </div>
      )}
      {truncated ? <p className="blank-hint">文件太多，只列出前 2000 项</p> : null}
    </>
  );
};
