/**
 * 左侧项目栏：新建 + 工作目录下的真实项目列表（`GET /api/projects`）。
 * 点项目 → 切到那个项目（换会话）；归档 → 写 `.project.json` 的 `archived`。
 */
import type { JSX } from "react";
import { IconArchive, IconPlus, IconRefresh } from "../../common/icons.tsx";
import type { ProjectSummary } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const STAGE_LABEL: Record<string, string> = {
  brief: "需求",
  research: "资料",
  directions: "选稿",
  revise: "预览",
  deliver: "导出",
};

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_PROJECTS: ProjectSummary[] = [];

const relativeTime = (timestamp: number, now: number): string => {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return `${Math.floor(seconds / 86400)} 天前`;
};

export const ProjectSidebar = (): JSX.Element => {
  const projects = useStudioStore((state) => state.projects ?? NO_PROJECTS);
  const activeId = useStudioStore((state) => state.project?.project.id ?? null);
  const workCwd = useStudioStore((state) => state.settings?.workCwd ?? null);
  const loading = useStudioStore((state) => state.loading);
  const createProject = useStudioStore((state) => state.createProject);
  const openProject = useStudioStore((state) => state.openProject);
  const archiveProject = useStudioStore((state) => state.archiveProject);
  const refreshProjects = useStudioStore((state) => state.refreshProjects);
  const showToast = useStudioStore((state) => state.showToast);
  const openPicker = useUiStore((state) => state.openPicker);

  const dispose = useSessionStore((state) => state.dispose);
  const boot = useSessionStore((state) => state.boot);
  const running = useSessionStore((state) => state.running);

  const now = Date.now();

  const activate = (project: ProjectSummary): void => {
    if (project.id === activeId) return;
    void (async () => {
      try {
        await openProject(project.id);
        dispose();
        await boot({ sessionId: null, projectId: project.id });
      } catch (error) {
        showToast(error instanceof Error ? error.message : "打开项目失败");
      }
    })();
  };

  return (
    <aside className="rail" aria-label="最近项目">
      <div className="rail-scroll">
        <button
          className="new-project"
          id="newProjectBtn"
          disabled={!workCwd}
          title={workCwd ? undefined : "先选择工作目录"}
          onClick={() => {
            void (async () => {
              try {
                await createProject();
                dispose();
                await boot({ sessionId: null });
              } catch (error) {
                showToast(error instanceof Error ? error.message : "新建项目失败");
              }
            })();
          }}
        >
          <IconPlus size={15} />
          新建项目
        </button>

        <div className="rail-group">
          <div className="rail-label">
            <span>最近项目</span>
            <button id="refreshBtn" title="刷新项目" aria-label="刷新项目" onClick={() => void refreshProjects()}>
              <IconRefresh size={13} />
            </button>
          </div>
          <div id="projectList">
            {projects.map((project, index) => {
              const isActive = project.id === activeId;
              const isRunning = isActive ? running : project.running;
              return (
                <div
                  key={project.id}
                  className={`project${isActive ? " is-active" : ""}${isRunning ? " is-running" : ""}`}
                  role="button"
                  tabIndex={0}
                  data-project={index}
                  data-project-id={project.id}
                  aria-current={isActive ? "true" : "false"}
                  onClick={() => activate(project)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.currentTarget.click();
                    }
                  }}
                >
                  <i className="project-dot" />
                  <span className="project-body">
                    <span className="project-title">{project.title}</span>
                    <span className="project-sub">
                      {project.hasVideo ? <span className="project-tag">MP4</span> : null}
                      <span>{isRunning ? "运行中" : STAGE_LABEL[project.stage] ?? "需求"}</span>
                    </span>
                  </span>
                  <span className="project-time">{relativeTime(project.updatedAt, now)}</span>
                  <span
                    className="project-action"
                    title="归档"
                    aria-label={`归档 ${project.title}`}
                    role="button"
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation();
                      void archiveProject(project.id).catch((cause: unknown) =>
                        showToast(cause instanceof Error ? cause.message : "归档失败"),
                      );
                    }}
                  >
                    <IconArchive size={13} />
                  </span>
                </div>
              );
            })}
            {!loading && projects.length === 0 ? (
              <div className="rail-empty">
                {workCwd ? (
                  "这个工作目录下还没有项目"
                ) : (
                  <button className="btn btn-sm btn-soft" onClick={() => openPicker("")}>
                    选择工作目录
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>

        <div className="rail-foot">
          <b>提示</b>　所有作品生成在当前工作目录下，每个项目一个独立文件夹。
        </div>
      </div>
    </aside>
  );
};
