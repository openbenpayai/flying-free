/**
 * 导出卡：后端**没有** HTML→MP4 的导出能力（内核只有文件工具，没有浏览器 / ffmpeg）。
 * 所以这里不伪造进度条：只说明现状——项目里已有 index.mp4 时给下载入口，
 * 没有时提示成片由 agent 生成（把请求发进对话）。
 */
import type { JSX } from "react";
import { IconDownload } from "../../common/icons.tsx";
import { projectFileUrl } from "../../store/api.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";

export const ExportBar = ({ hidden = false }: { hidden?: boolean }): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const video = useStudioStore((state) => state.project?.video ?? null);
  const page = useStudioStore((state) => state.project?.page ?? null);
  const send = useSessionStore((state) => state.send);
  const sessionId = useSessionStore((state) => state.sessionId);
  const running = useSessionStore((state) => state.running);

  return (
    <div className="export-card" id="exportCard" hidden={hidden}>
      <div className="export-row" id="exportRow">
        <b>导出成片</b>
        <span className="spacer" />
        <span className="export-meta" id="exportMeta">
          {video ? "index.mp4 已生成" : "尚未接入自动导出"}
        </span>
      </div>

      {video && projectId ? (
        <a
          className="btn btn-primary btn-lg"
          id="exportDownload"
          style={{ width: "100%" }}
          href={projectFileUrl(projectId, video, true)}
          download="index.mp4"
        >
          <IconDownload size={14} />
          下载 index.mp4
        </a>
      ) : null}

      {!video ? (
        <div id="exportIdle">
          <button
            className="btn btn-soft btn-lg"
            id="exportBtn"
            style={{ width: "100%" }}
            disabled={!sessionId || running || !page}
            title={!page ? "先生成 index.html" : undefined}
            onClick={() => void send("请把当前的 index.html 导出成 index.mp4 成片。")}
          >
            请 agent 导出成片
          </button>
          <p className="export-note">
            服务端还没有接入渲染器（无头浏览器 / ffmpeg）。这一步会把需求发给 agent，由它决定怎么产出成片。
          </p>
        </div>
      ) : null}
    </div>
  );
};
