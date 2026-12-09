/**
 * 资料面板（原型 `data-panel="research"`）。演示数据——后端还没有 `research_updated` 事件。
 */
import type { JSX } from "react";
import { demoResearch } from "../../data/demo.ts";

const STATUS_TEXT = { running: "进行中", done: "已完成", failed: "失败" } as const;

export const ResearchPane = (): JSX.Element => {
  const running = demoResearch.lanes.filter((lane) => lane.status === "running").length;

  return (
    <>
      <div className="section-head">
        <h3>{running > 0 ? `正在并行采集 ${running} 路资料…` : "已采集资料"}</h3>
        <span className="spacer" />
        <span className="meta">{demoResearch.lanes.length} 路</span>
      </div>

      {demoResearch.lanes.map((lane) => (
        <div className={`lane is-${lane.status}`} key={lane.id}>
          <div className="lane-head">
            <i className="lane-dot" />
            <span className="lane-title">{lane.title}</span>
            <span className="lane-status">{STATUS_TEXT[lane.status]}</span>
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
      ))}

      {demoResearch.cautions.length > 0 ? (
        <div className="cautions">
          {demoResearch.cautions.map((caution) => (
            <div key={caution}>⚠ {caution}</div>
          ))}
        </div>
      ) : null}
    </>
  );
};
