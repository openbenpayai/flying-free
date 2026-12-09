/**
 * 左侧项目栏：新建 + 项目列表（原型 `aside.rail`）。
 * 项目列表还是演示数据——后端没有 projects 接口（§11 Q：下一轮接）；
 * 「新建项目」会真的开一个新会话（清掉旧会话的本地记录）。
 */
import type { JSX } from "react";
import { IconArchive, IconPlus, IconRefresh } from "../../common/icons.tsx";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

export const ProjectSidebar = (): JSX.Element => {
  const projects = useUiStore((state) => state.projects);
  const activateProject = useUiStore((state) => state.activateProject);
  const archiveProject = useUiStore((state) => state.archiveProject);
  const refreshProjects = useUiStore((state) => state.refreshProjects);
  const setDemoState = useUiStore((state) => state.setDemoState);
  const showToast = useUiStore((state) => state.showToast);
  const demoState = useUiStore((state) => state.demoState);
  const dispose = useSessionStore((state) => state.dispose);
  const boot = useSessionStore((state) => state.boot);

  return (
    <aside className="rail" aria-label="最近项目">
      <div className="rail-scroll">
        <button
          className="new-project"
          id="newProjectBtn"
          onClick={() => {
            setDemoState("empty");
            dispose();
            void boot();
            showToast("已回到新建项目");
          }}
        >
          <IconPlus size={15} />
          新建项目
        </button>

        <div className="rail-group">
          <div className="rail-label">
            <span>最近项目</span>
            <button id="refreshBtn" title="刷新项目" aria-label="刷新项目" onClick={refreshProjects}>
              <IconRefresh size={13} />
            </button>
          </div>
          <div id="projectList">
            {projects.map((project, index) => (
              <div
                key={project.id}
                className={`project${project.active ? " is-active" : ""}${project.running ? " is-running" : ""}`}
                role="button"
                tabIndex={0}
                data-project={index}
                aria-current={project.active ? "true" : "false"}
                onClick={() => {
                  activateProject(project.id);
                  // 原型：切到别的项目只提示；回到第一个项目才切演示状态
                  if (index !== 0) showToast(`原型演示：已切换到「${project.title}」`);
                  else setDemoState(demoState);
                }}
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
                    {project.tag ? <span className="project-tag">{project.tag}</span> : null}
                    <span>{project.sub}</span>
                  </span>
                </span>
                <span className="project-time">{project.time}</span>
                <span
                  className="project-action"
                  title="归档"
                  aria-label="归档"
                  role="button"
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    archiveProject(project.id);
                  }}
                >
                  <IconArchive size={13} />
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rail-foot">
          <b>提示</b>　所有作品生成在当前工作目录下，每个项目一个独立文件夹。
        </div>
      </div>
    </aside>
  );
};
