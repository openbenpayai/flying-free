/**
 * 左侧项目栏：搜索 + 最近项目（封面缩略图、类型与时长、更新时间）。
 * 这里展示的是「作品」而不是任务状态：没有新建项目、没有阶段标签、没有使用说明。
 */
import { useState, type JSX } from "react";
import { IconRefresh, IconSearch } from "../common/icons.tsx";
import { projectHref, thumbnailUrl } from "./api.ts";
import { projectSubtitle, relativeTime } from "./format.ts";
import type { ViewerProjectCard } from "./types.ts";

export type SyncTone = "connecting" | "synced" | "updated" | "offline";

const SYNC_TEXT: Record<SyncTone, string> = {
  connecting: "连接中…",
  synced: "已同步",
  updated: "已更新",
  offline: "连接中断，重试中",
};

export interface ProjectSidebarProps {
  projects: ViewerProjectCard[];
  activeId: string | null;
  sync: SyncTone;
  onSelect: (projectId: string) => void;
  onRefresh: () => void;
}

export const ProjectSidebar = ({ projects, activeId, sync, onSelect, onRefresh }: ProjectSidebarProps): JSX.Element => {
  const [query, setQuery] = useState("");
  const keyword = query.trim().toLowerCase();
  const filtered = keyword
    ? projects.filter(
        (item) =>
          item.title.toLowerCase().includes(keyword) || item.projectId.toLowerCase().includes(keyword),
      )
    : projects;
  const now = Date.now();

  return (
    <aside className="v-rail" aria-label="最近项目">
      <div className="v-search">
        <IconSearch size={13} className="v-search-ico" />
        <input
          type="search"
          placeholder="搜索项目"
          aria-label="搜索项目"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="v-rail-label">
        <span>最近项目</span>
        <button type="button" title="刷新项目" aria-label="刷新项目" onClick={onRefresh}>
          <IconRefresh size={13} />
        </button>
      </div>

      <nav className="v-projects" id="projectList" aria-label="项目列表">
        {filtered.map((item) => {
          const sub = projectSubtitle(item);
          const isActive = item.projectId === activeId;
          return (
            <a
              key={item.projectId}
              className={`v-project${isActive ? " is-active" : ""}`}
              href={projectHref(item.projectId)}
              aria-current={isActive ? "page" : undefined}
              data-project={item.projectId}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onSelect(item.projectId);
              }}
            >
              <span className="v-thumb">
                {item.thumbnail ? (
                  <img src={thumbnailUrl(item.projectId, item.thumbnail, item.updatedAt)} alt="" />
                ) : (
                  <span className="v-thumb-letter">{item.title.slice(0, 1).toUpperCase()}</span>
                )}
              </span>
              <span className="v-project-body">
                <span className="v-project-title">{item.title}</span>
                <span className="v-project-sub">{sub || item.projectId}</span>
                {item.sourceDir ? (
                  <span className="v-project-source" title={item.sourceDir}>
                    {item.sourceDir}
                  </span>
                ) : null}
              </span>
              <span className="v-project-time">{relativeTime(item.updatedAt, now)}</span>
              {item.busy ? <i className="v-project-busy" title="导出中" /> : null}
            </a>
          );
        })}
        {filtered.length === 0 ? (
          <p className="v-rail-empty">{keyword ? "没有匹配的项目" : "还没有作品项目"}</p>
        ) : null}
      </nav>

      <div className="v-rail-foot">
        <span className={`v-sync is-${sync}`}>
          <i />
          <span>{SYNC_TEXT[sync]}</span>
        </span>
      </div>
    </aside>
  );
};
