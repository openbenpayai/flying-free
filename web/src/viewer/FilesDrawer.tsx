/**
 * 右侧「项目文件」抽屉：展示项目目录里的全部文件——交付文件、设计方案、其他文件与参考资料。
 * 分组只是方便阅读：交付文件 / 设计方案里的路径会从「其他文件」剔除，一个文件只出现一次；
 * 点开头的隐藏目录与文件由服务端文件列表统一过滤。
 */
import { useRef, type JSX } from "react";
import {
  IconClose,
  IconCode,
  IconDownload,
  IconFile,
  IconImage,
  IconVideo,
} from "../common/icons.tsx";
import { useDialog } from "../common/useDialog.ts";
import { downloadUrl, fileUrl } from "./api.ts";
import { fmtBytes, stampOfPath } from "./format.ts";
import type { ViewerFile, ViewerState } from "./types.ts";

export interface FilesDrawerProps {
  open: boolean;
  projectId: string;
  state: ViewerState | null;
  onClose: () => void;
  onPreviewDraft: (draftId: string) => void;
  onPreviewVideo: () => void;
  onPreviewExport: (specKey: string) => void;
  onPreviewPage: () => void;
}

const FileIcon = ({ path }: { path: string }): JSX.Element => {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  if (["mp4", "webm", "mov", "m4v"].includes(ext)) return <IconVideo size={14} className="v-file-icon is-video" />;
  if (["html", "htm"].includes(ext)) return <IconCode size={14} className="v-file-icon is-page" />;
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"].includes(ext)) {
    return <IconImage size={14} className="v-file-icon is-image" />;
  }
  return <IconFile size={14} className="v-file-icon" />;
};

const DownloadLink = ({ href, name }: { href: string; name: string }): JSX.Element => (
  <a className="v-file-dl" href={href} title={`下载 ${name}`} aria-label={`下载 ${name}`} download={name}>
    <IconDownload size={13} />
  </a>
);

const FileRow = ({
  path,
  label,
  bytes,
  href,
  onPreview,
}: {
  path: string;
  label?: string;
  bytes?: number;
  href: string;
  onPreview?: () => void;
}): JSX.Element => {
  const name = path.split("/").pop() ?? path;
  return (
    <div className="v-file-row" data-file={path}>
      <FileIcon path={path} />
      <span className="v-file-name" title={label ? `${path} · ${label}` : path}>
        <span className="v-file-path">{path}</span>
        {label ? <span className="v-file-tag">{label}</span> : null}
      </span>
      {bytes === undefined ? null : <span className="v-file-size">{fmtBytes(bytes)}</span>}
      {onPreview ? (
        <button type="button" className="v-link-btn" onClick={onPreview}>
          预览
        </button>
      ) : null}
      <DownloadLink href={href} name={name} />
    </div>
  );
};

/** 除交付文件与设计方案外的其余文件：同样全部列出，包括内部配置、封面与自检拼图。 */
const otherFiles = (state: ViewerState): ViewerFile[] => {
  const deliveries = new Set(
    [state.video, state.page, ...(state.exports ?? []).map((item) => item.mp4)].filter(
      (item): item is string => item !== null,
    ),
  );
  const draftFiles = new Set(state.drafts.map((draft) => draft.file));
  return state.files.filter((file) => !deliveries.has(file.path) && !draftFiles.has(file.path));
};

export const FilesDrawer = ({
  open,
  projectId,
  state,
  onClose,
  onPreviewDraft,
  onPreviewVideo,
  onPreviewExport,
  onPreviewPage,
}: FilesDrawerProps): JSX.Element => {
  const panelRef = useRef<HTMLElement>(null);
  useDialog(open, panelRef, onClose);

  const research = state?.research ?? null;
  const researchCount =
    research?.lanes?.reduce((total, lane) => total + (lane.facts?.length ?? 0), 0) ?? 0;
  const hasResearch = !!research && ((research.lanes?.length ?? 0) > 0 || (research.cautions?.length ?? 0) > 0);
  const rest = state ? otherFiles(state) : [];
  const hasDeliveries = !!state && !!(state.video || state.page || (state.exports ?? []).length > 0);
  const empty =
    !!state &&
    !hasDeliveries &&
    state.drafts.length === 0 &&
    rest.length === 0 &&
    !hasResearch;

  return (
    <aside
      className={`v-drawer${open ? " is-open" : ""}`}
      id="filesDrawer"
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="项目文件"
      aria-hidden={!open}
      tabIndex={-1}
      inert={!open}
    >
      <div className="v-drawer-head">
        <b>项目文件</b>
        {state ? <span className="v-muted">{state.files.length} 个文件</span> : null}
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="关闭文件面板" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </div>
      <div className="v-drawer-body">
        {!state ? (
          <p className="v-muted v-drawer-empty">正在读取项目文件…</p>
        ) : (
          <>
            {hasDeliveries ? (
              <section className="v-drawer-sec">
                <h3>交付文件</h3>
                {(state.exports ?? []).map((item) => (
                  <FileRow
                    key={`${item.specKey}:${item.mp4}`}
                    path={item.mp4}
                    label={`${item.label}${item.stale ? " · 已过期" : ""}`}
                    bytes={item.bytes}
                    href={fileUrl(projectId, item.mp4, item.mp4Version, true)}
                    onPreview={() => onPreviewExport(item.specKey)}
                  />
                ))}
                {state.video &&
                !(state.exports ?? []).some((item) => item.mp4 === state.video) ? (
                  <FileRow
                    path={state.video}
                    bytes={state.files.find((file) => file.path === state.video)?.bytes}
                    href={fileUrl(projectId, state.video, state.videoVersion, true)}
                    onPreview={onPreviewVideo}
                  />
                ) : null}
                {state.page ? (
                  <FileRow
                    path={state.page}
                    label="页面源文件（HTML）"
                    bytes={state.files.find((file) => file.path === state.page)?.bytes}
                    href={fileUrl(projectId, state.page, state.pageVersion, true)}
                    onPreview={onPreviewPage}
                  />
                ) : null}
              </section>
            ) : null}

            {state.page ? (
              <section className="v-drawer-sec">
                <h3>便携交付</h3>
                <div className="v-portable-links">
                  <a className="v-btn v-btn-sm is-quiet" href={downloadUrl(projectId, "html")} download>
                    离线 HTML
                  </a>
                  <a className="v-btn v-btn-sm is-quiet" href={downloadUrl(projectId, "zip")} download>
                    作品 ZIP
                  </a>
                  <a className="v-btn v-btn-sm is-quiet" href={downloadUrl(projectId, "source")} download>
                    源码 ZIP
                  </a>
                </div>
              </section>
            ) : null}

            {state.drafts.length > 0 ? (
              <section className="v-drawer-sec">
                <h3>设计方案</h3>
                {state.drafts.map((draft) => (
                  <div className="v-file-row" data-draft={draft.id} data-file={draft.file} key={draft.id}>
                    <IconCode size={14} className="v-file-icon is-page" />
                    <span className="v-file-name" title={`${draft.file} · ${draft.name}`}>
                      <span className="v-file-path">{draft.file}</span>
                      <span className="v-file-tag">{draft.name}</span>
                      {draft.recommended ? <span className="v-badge is-recommend">推荐</span> : null}
                      {draft.selected ? <span className="v-badge is-selected">已选择</span> : null}
                    </span>
                    <span className="v-file-size">
                      {fmtBytes(state.files.find((file) => file.path === draft.file)?.bytes)}
                    </span>
                    <button type="button" className="v-link-btn" onClick={() => onPreviewDraft(draft.id)}>
                      预览
                    </button>
                    <DownloadLink
                      href={fileUrl(projectId, draft.file, stampOfPath(state.files, draft.file), true)}
                      name={`${draft.name}.html`}
                    />
                  </div>
                ))}
              </section>
            ) : null}

            {rest.length > 0 ? (
              <section className="v-drawer-sec">
                <h3>其他文件</h3>
                {rest.map((file) => (
                  <FileRow
                    key={file.path}
                    path={file.path}
                    bytes={file.bytes}
                    href={fileUrl(projectId, file.path, `${Math.round(file.mtime)}-${file.bytes}`, true)}
                  />
                ))}
              </section>
            ) : null}

            {hasResearch && research ? (
              <details className="v-drawer-sec v-fold" open>
                <summary>
                  <h3>参考资料</h3>
                  <span className="v-muted">{researchCount > 0 ? `${researchCount} 条事实` : "已收集"}</span>
                </summary>
                <div className="v-fold-body">
                  {research.cautions && research.cautions.length > 0 ? (
                    <div className="v-caution">
                      <b>注意事项</b>
                      <ul>
                        {research.cautions.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {(research.lanes ?? []).map((lane, index) => (
                    <div className="v-lane" key={lane.id ?? `lane-${index}`}>
                      <h4>{lane.title ?? `第 ${index + 1} 路资料`}</h4>
                      {lane.summary ? <p className="v-muted">{lane.summary}</p> : null}
                      {lane.facts && lane.facts.length > 0 ? (
                        <ul className="v-facts">
                          {lane.facts.map((fact, factIndex) => (
                            <li key={`${lane.id ?? index}-${factIndex}`}>
                              {fact.claim}
                              {fact.source ? <span className="v-source"> — {fact.source}</span> : null}
                              {fact.detail ? <div className="v-muted">{fact.detail}</div> : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}

            {empty ? <p className="v-muted v-drawer-empty">项目里还没有文件</p> : null}
          </>
        )}
      </div>
    </aside>
  );
};
