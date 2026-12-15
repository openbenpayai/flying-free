/**
 * 右侧工作台（原型 `aside.panel`）：页签 + 面板内容 + 原始数据抽屉。
 * 四个页签的数据全部来自项目目录（`studioStore.project`），计数也是真实数量。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconCanvas, IconColumns, IconFolder, IconSearch } from "../../common/icons.tsx";
import { api } from "../../store/api.ts";
import type { PanelTab, ProjectFile } from "../../store/protocol.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";
import { DraftsPane } from "./DraftsPane.tsx";
import { ExportBar } from "./ExportBar.tsx";
import { FilesPane } from "./FilesPane.tsx";
import { PreviewStage } from "./PreviewPane.tsx";
import { ResearchPane } from "./ResearchPane.tsx";

/** 原始数据抽屉列的阶段产物：项目里有哪个就列哪个。 */
const RAW_CANDIDATES = ["workflow-state.json", "brief.json", "research.json", "drafts.json"];

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_FILES: ProjectFile[] = [];

const RawDrawer = (): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const files = useStudioStore((state) => state.project?.files ?? NO_FILES);
  const rawOpen = useUiStore((state) => state.rawOpen);
  const toggleRaw = useUiStore((state) => state.toggleRaw);
  const rawFile = useUiStore((state) => state.rawFile);
  const setRawFile = useUiStore((state) => state.setRawFile);

  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const names = RAW_CANDIDATES.filter((name) => files.some((file) => file.path === name));
  const active = names.includes(rawFile) ? rawFile : names[0];

  useEffect(() => {
    if (!rawOpen || !projectId || !active) {
      setText("");
      setError(null);
      return;
    }
    let cancelled = false;
    void api
      .readProjectFile(projectId, active)
      .then((file) => {
        if (!cancelled) {
          setText(file.content);
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setText("");
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rawOpen, projectId, active]);

  return (
    <div className="raw">
      <button className="raw-toggle" id="rawToggle" aria-expanded={rawOpen} onClick={toggleRaw}>
        <span id="rawArrow">{rawOpen ? "▾" : "▸"}</span> 原始数据
        <span className="spacer" />
        <span style={{ fontWeight: 500 }}>{names.length > 0 ? `${names.length} 个文件` : "暂无"}</span>
      </button>
      <div className="raw-body" id="rawBody" hidden={!rawOpen}>
        {names.length === 0 ? (
          <p className="raw-empty">项目里还没有阶段数据文件</p>
        ) : (
          <>
            <div className="raw-files" id="rawFiles">
              {names.map((name) => (
                <button
                  key={name}
                  data-raw={name}
                  className={active === name ? "is-active" : undefined}
                  onClick={() => setRawFile(name)}
                >
                  {name}
                </button>
              ))}
            </div>
            <pre id="rawPre">{error ?? text}</pre>
          </>
        )}
      </div>
    </div>
  );
};

export const Workbench = (): JSX.Element => {
  const tab = useUiStore((state) => state.tab);
  const setTab = useUiStore((state) => state.setTab);

  /**
   * 选稿时右侧自动切到「选稿」页签：方向卡就在那儿，用户才能直接看到效果。两种时机：
   * - 选稿阶段的草稿写好 / 换了一批（`drafts.json` 变了）；
   * - agent 让用户选方向（选择卡里带 `select_draft` / `request_more_directions` 动作）。
   * 每个时机只切一次——用户之后自己切走，就不再拉回来（除非草稿又变了或 agent 又问了一次）。
   */
  const draftChoiceId = useSessionStore(
    (state) =>
      Object.values(state.choices).find(
        (card) =>
          !card.resolved &&
          card.options.some((option) => option.action?.startsWith("select_draft") === true || option.action === "request_more_directions"),
      )?.toolCallId ?? null,
  );
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const stage = useStudioStore((state) => state.project?.workflow.stage ?? null);
  const draftsStamp = useStudioStore((state) => state.project?.files.find((file) => file.path === "drafts.json")?.mtime ?? null);
  const draftsKey = stage === "directions" && projectId !== null && draftsStamp !== null ? `${projectId}:${draftsStamp}` : null;
  const switchedFor = useRef(new Set<string>());
  useEffect(() => {
    if (draftChoiceId === null) return;
    const key = `choice:${draftChoiceId}`;
    if (switchedFor.current.has(key)) return;
    switchedFor.current.add(key);
    setTab("drafts");
  }, [draftChoiceId, setTab]);
  useEffect(() => {
    if (draftsKey === null || switchedFor.current.has(draftsKey)) return;
    switchedFor.current.add(draftsKey);
    setTab("drafts");
  }, [draftsKey, setTab]);

  const research = useStudioStore((state) => state.project?.research ?? null);
  const drafts = useStudioStore((state) => state.project?.drafts ?? null);
  const files = useStudioStore((state) => state.project?.files ?? NO_FILES);
  const hasOutput = useStudioStore((state) => (state.project?.page ?? null) !== null || (state.project?.video ?? null) !== null);

  const tabs: { id: PanelTab; label: string; count?: number; icon: JSX.Element }[] = [
    { id: "stage", label: "画布", icon: <IconCanvas size={13} /> },
    { id: "research", label: "资料", ...(research ? { count: research.lanes.length } : {}), icon: <IconSearch size={13} /> },
    { id: "drafts", label: "选稿", ...(drafts ? { count: drafts.versions.length } : {}), icon: <IconColumns size={13} /> },
    { id: "files", label: "文件", ...(files.length > 0 ? { count: files.length } : {}), icon: <IconFolder size={13} /> },
  ];

  return (
    <aside className="panel" aria-label="创作阶段面板">
      <div className="tabs" role="tablist">
        {tabs.map((item) => (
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
          <ExportBar hidden={!hasOutput} />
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

      <RawDrawer />
    </aside>
  );
};
