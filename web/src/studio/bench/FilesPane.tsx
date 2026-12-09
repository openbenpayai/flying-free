/**
 * 文件面板（原型 `data-panel="files"`）：分类筛选 + 树形列表。
 * 演示数据——后端还没有 `file_changed` 事件与文件树接口。
 */
import type { JSX } from "react";
import { IconCode, IconDownload, IconFile, IconFolder, IconImage, IconVideo } from "../../common/icons.tsx";
import { demoFiles, type DemoFile, type FileKind } from "../../data/demo.ts";
import { useUiStore } from "../../store/uiStore.ts";

const FILTERS = [
  { key: "all", label: "全部", count: 9 },
  { key: "page", label: "页面", count: 1 },
  { key: "video", label: "视频", count: 1 },
  { key: "image", label: "图片", count: 2 },
  { key: "dir", label: "文件夹", count: 2 },
];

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

const DownloadButton = ({ name }: { name: string }): JSX.Element => {
  const showToast = useUiStore((state) => state.showToast);
  return (
    <button
      className="dl"
      title="下载"
      aria-label={`下载 ${name}`}
      onClick={(event) => {
        event.stopPropagation();
        showToast(`原型演示：下载 ${name}`);
      }}
    >
      <IconDownload size={13} />
    </button>
  );
};

export const FilesPane = (): JSX.Element => {
  const fileFilter = useUiStore((state) => state.fileFilter);
  const setFileFilter = useUiStore((state) => state.setFileFilter);
  const setTab = useUiStore((state) => state.setTab);
  const setCanvasMode = useUiStore((state) => state.setCanvasMode);
  const showToast = useUiStore((state) => state.showToast);

  const rows: { file: DemoFile; indent: boolean }[] = [];
  for (const file of demoFiles) {
    const visible = fileFilter === "all" || file.kind === fileFilter;
    const children = file.children ?? [];
    const childVisible =
      fileFilter !== "all" && fileFilter !== "dir" && children.some((child) => child.kind === fileFilter);
    if (!visible && !childVisible) continue;
    rows.push({ file, indent: false });
    for (const child of children) {
      if (fileFilter !== "all" && fileFilter !== "dir" && child.kind !== fileFilter) continue;
      rows.push({ file: child, indent: true });
    }
  }

  const open = (name: string): void => {
    if (name === "index.mp4") {
      setTab("stage");
      setCanvasMode("video");
    } else if (name === "index.html") {
      setTab("stage");
      setCanvasMode("page");
    } else {
      showToast(`原型演示：打开 ${name}`);
    }
  };

  return (
    <>
      <div className="files-head">
        <b>生成文件</b>
        <span className="spacer" />
        <span className="export-meta">9 个文件</span>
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
            <span>{filter.count}</span>
          </button>
        ))}
      </div>
      {rows.length > 0 ? (
        rows.map(({ file, indent }) => (
          <div
            className={`file-row${file.kind === "dir" ? " is-dir" : ""}${indent ? " is-indent" : ""}`}
            data-file={file.name}
            key={`${file.name}-${indent ? "child" : "root"}`}
            onClick={() => open(file.name)}
          >
            <span className="caret">{file.kind === "dir" ? "▾" : ""}</span>
            <FileIcon kind={file.kind} />
            <span className="name">{file.name}</span>
            <span className="size">{file.size}</span>
            <DownloadButton name={file.name} />
          </div>
        ))
      ) : (
        <div className="blank">
          <div>
            <p>这一类还没有文件</p>
          </div>
        </div>
      )}
    </>
  );
};
