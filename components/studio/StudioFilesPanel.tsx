"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { FileViewer } from "@/components/FileViewer";
import { FolderIcon, getFileIcon } from "@/components/FileIcons";
import { encodeFilePathForApi, joinFilePath } from "@/lib/file-paths";

type FileCategory = "page" | "script" | "binary" | "other";
type Filter = "all" | "folder" | FileCategory;

interface StudioFilesPanelProps {
  cwd: string | null;
  sessionId?: string;
  isRunning: boolean;
}

interface TreeFile {
  rel: string;
  name: string;
  path: string;
  category: FileCategory;
}

interface TreeNode {
  key: string;
  name: string;
  rel: string;
  path: string;
  kind: "dir" | "file";
  category?: FileCategory;
  children: TreeNode[];
  fileCount: number;
}

// Instruction files live beside the deliverable in a studio project folder but
// are not outputs, so the file panel leaves them out.
const INSTRUCTION_FILES = new Set(["AGENTS.md", "CLAUDE.md", "README.md"]);

const PAGE_EXT = new Set(["html", "htm"]);
const SCRIPT_EXT = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue", "svelte", "astro",
  "py", "sh", "bash", "zsh", "fish", "rb", "go", "rs", "java", "kt", "kts",
  "php", "c", "h", "cc", "cpp", "hpp", "cs", "swift", "css", "scss", "less",
  "lua", "r", "pl", "sol", "dart", "scala", "sql",
]);
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico",
  "mp4", "webm", "mov", "m4v", "ogv", "mkv", "avi",
  "mp3", "wav", "m4a", "ogg", "flac", "aac",
  "pdf", "zip", "tar", "gz", "tgz", "7z", "rar",
  "woff", "woff2", "ttf", "otf", "eot",
  "glb", "gltf", "fbx", "obj", "stl",
]);

function fileExtension(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? lower.slice(dot + 1) : "";
}

function categorize(name: string): FileCategory {
  const ext = fileExtension(name);
  if (PAGE_EXT.has(ext)) return "page";
  if (SCRIPT_EXT.has(ext)) return "script";
  if (BINARY_EXT.has(ext)) return "binary";
  return "other";
}

function parentDir(rel: string): string {
  const slash = rel.lastIndexOf("/");
  return slash > 0 ? rel.slice(0, slash) : "";
}

function buildTree(files: TreeFile[]): TreeNode[] {
  const root: TreeNode = { key: "", name: "", rel: "", path: "", kind: "dir", children: [], fileCount: 0 };
  const dirs = new Map<string, TreeNode>([["", root]]);

  for (const file of files) {
    const segments = file.rel.split("/");
    let current = root;
    let rel = "";
    segments.forEach((segment, index) => {
      rel = rel ? `${rel}/${segment}` : segment;
      if (index === segments.length - 1) {
        current.children.push({
          key: rel,
          name: segment,
          rel,
          path: file.path,
          kind: "file",
          category: file.category,
          children: [],
          fileCount: 0,
        });
        return;
      }
      let dir = dirs.get(rel);
      if (!dir) {
        dir = { key: rel, name: segment, rel, path: "", kind: "dir", children: [], fileCount: 0 };
        dirs.set(rel, dir);
        current.children.push(dir);
      }
      current = dir;
    });
  }

  const countFiles = (node: TreeNode): number => {
    if (node.kind === "file") return 1;
    node.fileCount = node.children.reduce((sum, child) => sum + countFiles(child), 0);
    return node.fileCount;
  };
  countFiles(root);

  const sort = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) if (node.children.length) sort(node.children);
    return nodes;
  };
  sort(root.children);
  return root.children;
}

function flattenFiles(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    if (node.kind === "file") out.push(node);
    else flattenFiles(node.children, out);
  }
  return out;
}

function flattenDirs(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    if (node.kind === "dir") {
      out.push(node);
      flattenDirs(node.children, out);
    }
  }
  return out;
}

export function StudioFilesPanel({ cwd, sessionId, isRunning }: StudioFilesPanelProps) {
  const { t } = useI18n();
  const [files, setFiles] = useState<TreeFile[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<TreeFile | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    if (!cwd) {
      setFiles([]);
      setLoading(false);
      return;
    }
    try {
      const response = await fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { files?: string[]; truncated?: boolean };
      const list = (data.files ?? []).filter((rel) => {
        // Skip dot-directories such as .pi (studio settings) and .git.
        const segments = rel.split("/");
        if (segments.some((segment) => segment.startsWith("."))) return false;
        const name = segments[segments.length - 1] ?? rel;
        return !INSTRUCTION_FILES.has(name);
      }).map((rel) => {
        const name = rel.split("/").pop() ?? rel;
        return {
          rel,
          name,
          path: joinFilePath(cwd, rel),
          category: categorize(name),
        };
      });
      setFiles(list);
      setTruncated(Boolean(data.truncated));
    } catch {
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setLoading(true);
    void load();
    const timer = isRunning ? window.setInterval(() => { void load(); }, 5000) : null;
    return () => {
      if (timer !== null) window.clearInterval(timer);
    };
  }, [load, isRunning, reloadKey]);

  // Close the preview with Escape, like other dialogs.
  useEffect(() => {
    if (!preview) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPreview(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview]);

  const tree = useMemo(() => buildTree(files), [files]);
  const allFiles = useMemo(() => flattenFiles(tree), [tree]);
  const allDirs = useMemo(() => flattenDirs(tree), [tree]);

  const counts = useMemo(() => {
    const map: Record<FileCategory, number> = { page: 0, script: 0, binary: 0, other: 0 };
    for (const file of files) map[file.category] += 1;
    return map;
  }, [files]);

  const totalFiles = files.length;
  const isEmpty = !loading && totalFiles === 0;

  const toggleDir = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  const renderTree = (nodes: TreeNode[], depth: number): React.ReactNode => nodes.map((node) => {
    if (node.kind === "dir") {
      const open = expanded.has(node.key);
      return (
        <div key={node.key}>
          <button
            type="button"
            className="studio-file-row is-dir"
            style={{ paddingLeft: 10 + depth * 14 }}
            aria-expanded={open}
            onClick={() => toggleDir(node.key)}
          >
            <span className={`studio-file-caret${open ? " is-open" : ""}`} aria-hidden="true">▸</span>
            <span className="studio-file-icon"><FolderIcon size={14} open={open} /></span>
            <span className="studio-file-name">{node.name}</span>
            <span className="studio-file-count">{t("studio.files.count", { count: node.fileCount })}</span>
          </button>
          {open && <div>{renderTree(node.children, depth + 1)}</div>}
        </div>
      );
    }
    return renderFileRow(node, depth);
  });

  const renderFileRow = (node: TreeNode, depth: number, showParent = false) => {
    const downloadUrl = `/api/files/${encodeFilePathForApi(node.path)}?type=download${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`;
    return (
      <div
        key={node.key}
        className="studio-file-row is-file"
        style={{ paddingLeft: 10 + depth * 14 }}
      >
        <button
          type="button"
          className="studio-file-open"
          title={node.rel}
          onClick={() => setPreview({ rel: node.rel, name: node.name, path: node.path, category: node.category ?? "other" })}
        >
          <span className="studio-file-icon">{getFileIcon(node.name, 14)}</span>
          <span className="studio-file-name">
            {node.name}
            {showParent && parentDir(node.rel) && <em className="studio-file-parent">{parentDir(node.rel)}</em>}
          </span>
        </button>
        <a
          className="studio-file-download"
          href={downloadUrl}
          download={/\.html$/i.test(node.name) ? node.name.replace(/\.html$/i, ".zip") : node.name}
          title={t("studio.files.download")}
          aria-label={t("studio.files.download")}
          onClick={(event) => event.stopPropagation()}
        >
          <span aria-hidden="true">⤓</span>
        </a>
      </div>
    );
  };

  let body: React.ReactNode;
  if (loading && totalFiles === 0) {
    body = <div className="studio-files-empty">{t("studio.files.loading")}</div>;
  } else if (isEmpty) {
    body = <div className="studio-files-empty">{t("studio.files.empty")}</div>;
  } else if (filter === "all") {
    body = <div className="studio-files-tree">{renderTree(tree, 0)}</div>;
  } else if (filter === "folder") {
    body = (
      <div className="studio-files-tree">
        {allDirs.map((dir) => (
          <div key={dir.key} className="studio-file-row is-dir" style={{ paddingLeft: 10 }}>
            <span className="studio-file-icon"><FolderIcon size={14} /></span>
            <span className="studio-file-name">{dir.name}<em className="studio-file-parent">{parentDir(dir.rel)}</em></span>
            <span className="studio-file-count">{t("studio.files.count", { count: dir.fileCount })}</span>
          </div>
        ))}
        {allDirs.length === 0 && <div className="studio-files-empty">{t("studio.files.empty")}</div>}
      </div>
    );
  } else {
    const matching = allFiles.filter((file) => file.category === filter);
    body = (
      <div className="studio-files-tree">
        {matching.map((file) => renderFileRow(file, 0, true))}
        {matching.length === 0 && <div className="studio-files-empty">{t("studio.files.empty")}</div>}
      </div>
    );
  }

  const filterItems: Array<{ key: Filter; label: string; count: number }> = [
    { key: "all", label: t("studio.files.all"), count: totalFiles },
    { key: "folder", label: t("studio.files.folders"), count: allDirs.length },
    { key: "page", label: t("studio.files.pages"), count: counts.page },
    { key: "script", label: t("studio.files.scripts"), count: counts.script },
    { key: "binary", label: t("studio.files.binary"), count: counts.binary },
    { key: "other", label: t("studio.files.other"), count: counts.other },
  ];
  const filters = filterItems.filter((item) => item.key === "all" || item.count > 0);

  return (
    <div className="studio-files-panel">
      <div className="studio-files-head">
        <div className="studio-files-title">
          <span>{t("studio.files.tab")}</span>
          {totalFiles > 0 && <span className="studio-files-total">{totalFiles}</span>}
        </div>
        <button
          type="button"
          className="studio-files-refresh"
          title={t("studio.files.refresh")}
          aria-label={t("studio.files.refresh")}
          onClick={() => { setLoading(true); setReloadKey((key) => key + 1); }}
        >
          ⟳
        </button>
      </div>

      {totalFiles > 0 && (
        <div className="studio-files-filters">
          {filters.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`studio-files-filter${filter === item.key ? " is-active" : ""}`}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}<span>{item.count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="studio-files-body">
        {body}
        {truncated && <div className="studio-files-note">{t("studio.files.truncated")}</div>}
      </div>

      {preview && (
        <div className="studio-files-modal" role="dialog" aria-modal="true" aria-label={preview.name}>
          <div className="studio-files-modal-backdrop" onClick={() => setPreview(null)} />
          <div className="studio-files-modal-panel">
            <div className="studio-files-modal-head">
              <span className="studio-files-modal-name" title={preview.rel}>{preview.name}</span>
              <button
                type="button"
                className="studio-files-modal-close"
                title={t("studio.files.close")}
                aria-label={t("studio.files.close")}
                onClick={() => setPreview(null)}
              >
                ✕
              </button>
            </div>
            <div className="studio-files-modal-body">
              <FileViewer
                key={preview.path}
                filePath={preview.path}
                cwd={cwd ?? undefined}
                sourceSessionId={sessionId}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
