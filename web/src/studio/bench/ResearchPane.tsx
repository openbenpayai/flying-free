/**
 * 资料面板：读项目里的 `research.json`（`studioStore.project.research`）。
 * agent 每写一次文件就会推 `project_changed`，外层重拉快照，所以这里不需要自己轮询。
 */
import type { JSX } from "react";
import type { ResearchLane } from "../../store/protocol.ts";
import { useStudioStore } from "../../store/studioStore.ts";

const STATUS_TEXT = { running: "进行中", done: "已完成", failed: "失败" } as const;

const laneStatus = (lane: ResearchLane): keyof typeof STATUS_TEXT => lane.status ?? "done";

export const ResearchPane = (): JSX.Element => {
  const research = useStudioStore((state) => state.project?.research ?? null);
  const loading = useStudioStore((state) => state.loading);

  if (!research) {
    return (
      <div className="blank">
        <div>
          <p>{loading ? "正在读取项目…" : "还没有资料"}</p>
          {!loading ? <p className="blank-hint">进入「资料」阶段后，agent 会把采集结果写进 research.json</p> : null}
        </div>
      </div>
    );
  }

  const running = research.lanes.filter((lane) => laneStatus(lane) === "running").length;

  return (
    <>
      <div className="section-head">
        <h3>{running > 0 ? `正在并行采集 ${running} 路资料…` : "已采集资料"}</h3>
        <span className="spacer" />
        <span className="meta">{research.lanes.length} 路</span>
      </div>

      {research.lanes.map((lane) => {
        const status = laneStatus(lane);
        return (
          <div className={`lane is-${status}`} key={lane.id}>
            <div className="lane-head">
              <i className="lane-dot" />
              <span className="lane-title">{lane.title}</span>
              <span className="lane-status">{STATUS_TEXT[status]}</span>
            </div>
            {lane.summary ? <p className="lane-summary">{lane.summary}</p> : null}
            {lane.facts?.length ? (
              <ul className="lane-facts">
                {lane.facts.map((fact) => (
                  <li key={fact.claim}>
                    <span>{fact.claim}</span>
                    {fact.source ? (
                      <a href={fact.source} target="_blank" rel="noreferrer">
                        来源
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}

      {research.cautions?.length ? (
        <div className="cautions">
          {research.cautions.map((caution) => (
            <div key={caution}>⚠ {caution}</div>
          ))}
        </div>
      ) : null}
    </>
  );
};
