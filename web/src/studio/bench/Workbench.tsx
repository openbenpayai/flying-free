/**
 * 右侧工作台（原型 `aside.panel`）：页签 + 面板内容 + 原始数据抽屉。
 * 页签沿用原型的 画布 / 资料 / 选稿 / 文件（文档的 预览 / 文件 / 版本 未采用，见 README）。
 */
import type { JSX } from "react";
import { IconCanvas, IconColumns, IconFolder, IconSearch } from "../../common/icons.tsx";
import { demoRaw } from "../../data/demo.ts";
import type { PanelTab } from "../../store/protocol.ts";
import { useUiStore } from "../../store/uiStore.ts";
import { DraftsPane } from "./DraftsPane.tsx";
import { ExportBar } from "./ExportBar.tsx";
import { FilesPane } from "./FilesPane.tsx";
import { PreviewStage } from "./PreviewPane.tsx";
import { ResearchPane } from "./ResearchPane.tsx";

const TABS: { id: PanelTab; label: string; count?: number; icon: JSX.Element }[] = [
  { id: "stage", label: "画布", icon: <IconCanvas size={13} /> },
  { id: "research", label: "资料", count: 3, icon: <IconSearch size={13} /> },
  { id: "drafts", label: "选稿", count: 3, icon: <IconColumns size={13} /> },
  { id: "files", label: "文件", count: 9, icon: <IconFolder size={13} /> },
];

export const Workbench = (): JSX.Element => {
  const tab = useUiStore((state) => state.tab);
  const setTab = useUiStore((state) => state.setTab);
  const demoState = useUiStore((state) => state.demoState);
  const rawOpen = useUiStore((state) => state.rawOpen);
  const toggleRaw = useUiStore((state) => state.toggleRaw);
  const rawFile = useUiStore((state) => state.rawFile);
  const setRawFile = useUiStore((state) => state.setRawFile);

  const isEmpty = demoState === "empty";
  const rawNames = Object.keys(demoRaw);

  return (
    <aside className="panel" aria-label="创作阶段面板">
      <div className="tabs" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`tab${tab === item.id ? " is-active" : ""}`}
            role="tab"
            data-tab={item.id}
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            {item.label}
            {item.count === undefined ? null : <span className="count">{item.count}</span>}
          </button>
        ))}
      </div>

      <div className="panel-body">
        <div className="canvas" data-panel="stage" hidden={tab !== "stage"}>
          <PreviewStage />
          <ExportBar hidden={isEmpty} />
        </div>

        <div className="section" data-panel="research" hidden={tab !== "research"}>
          <ResearchPane />
        </div>

        <div className="drafts" data-panel="drafts" hidden={tab !== "drafts"}>
          <DraftsPane />
        </div>

        <div className="files" data-panel="files" hidden={tab !== "files"}>
          <FilesPane />
        </div>
      </div>

      {/* 原始数据 */}
      <div className="raw">
        <button className="raw-toggle" id="rawToggle" aria-expanded={rawOpen} onClick={toggleRaw}>
          <span id="rawArrow">{rawOpen ? "▾" : "▸"}</span> 原始数据
          <span className="spacer" />
          <span style={{ fontWeight: 500 }}>workflow-state.json 等 {rawNames.length} 个</span>
        </button>
        <div className="raw-body" id="rawBody" hidden={!rawOpen}>
          <div className="raw-files" id="rawFiles">
            {rawNames.map((name) => (
              <button
                key={name}
                data-raw={name}
                className={rawFile === name ? "is-active" : undefined}
                onClick={() => setRawFile(name)}
              >
                {name}
              </button>
            ))}
          </div>
          <pre id="rawPre">{demoRaw[rawFile] ?? ""}</pre>
        </div>
      </div>
    </aside>
  );
};
