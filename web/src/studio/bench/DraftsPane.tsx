/**
 * 选稿面板：读项目里的 `drafts.json`；选中的方向写回服务端（agent 下一轮读它）。
 * 草稿缩略图直接用 iframe 渲染项目里真实的 `drafts/<id>.html`（没有就显示占位）。
 * 缩略图按**项目画幅**的设计稿尺寸渲染再缩放（草稿和成品是同一个画幅）。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { canvasSizeOf, frameVars } from "../../common/canvas.ts";
import { fileStampOf, previewFileUrl, projectFileUrl } from "../../store/api.ts";
import type { ProjectFile } from "../../store/protocol.ts";

/** 没有快照时的空列表：稳定的引用，别在 selector 里 `?? []`。 */
const EMPTY_FILES: ProjectFile[] = [];
import type { DraftVersion } from "../../store/protocol.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

/** 草稿缩略图：按自身宽度等比缩放设计稿（`designWidth` 来自项目画幅）。 */
const DraftShot = ({ src, name, designWidth }: { src: string; name: string; designWidth: number }): JSX.Element => {
  const ref = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  useEffect(() => {
    const frame = ref.current;
    const box = frame?.parentElement;
    if (!frame || !box) return;
    const fit = (): void => {
      const width = box.clientWidth;
      if (width > 0) frame.style.transform = `scale(${width / designWidth})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [src, designWidth]);

  if (failed) {
    return <div className="draft-shot-empty">这个方向还没有生成预览页</div>;
  }
  return (
    <iframe
      ref={ref}
      title={name}
      scrolling="no"
      src={src}
      onError={() => setFailed(true)}
      onLoad={(event) => {
        // 404 时服务端回的是 JSON，iframe 里会渲染成乱码文本：按"没有预览页"处理
        const doc = (event.currentTarget as HTMLIFrameElement).contentDocument;
        if (doc && doc.body?.textContent?.includes("文件不存在")) setFailed(true);
      }}
    />
  );
};

/** 草稿页面的相对路径：`file` 优先，否则 `drafts/<id>.html`。 */
const draftPath = (version: DraftVersion): string => version.file ?? `drafts/${version.id}.html`;

/** 版本 id → 字母（A / B / C…），与 agent 写 drafts.json 的习惯一致。 */
const letterOf = (version: DraftVersion, index: number): string =>
  /^[a-z]$/i.test(version.id) ? version.id.toUpperCase() : String.fromCharCode(65 + (index % 26));

export const DraftsPane = (): JSX.Element => {
  const projectId = useStudioStore((state) => state.project?.project.id ?? null);
  const previewBase = useStudioStore((state) => state.project?.previewBase ?? null);
  // 选择器必须返回稳定引用：每次新建数组会让 useSyncExternalStore 反复重渲染
  const files = useStudioStore((state) => state.project?.files) ?? EMPTY_FILES;
  const drafts = useStudioStore((state) => state.project?.drafts ?? null);
  const loading = useStudioStore((state) => state.loading);
  const selectDraft = useStudioStore((state) => state.selectDraft);
  const workflowAction = useStudioStore((state) => state.workflowAction);
  const workflowStage = useStudioStore((state) => state.project?.workflow.stage ?? null);
  const showToast = useStudioStore((state) => state.showToast);
  const size = canvasSizeOf(useStudioStore((state) => state.project?.project.canvas ?? null));

  const picked = useUiStore((state) => state.picked);
  const pickDraft = useUiStore((state) => state.pickDraft);
  const setCanvas = useUiStore((state) => state.setCanvas);
  const setTab = useUiStore((state) => state.setTab);
  const send = useSessionStore((state) => state.send);
  const sessionId = useSessionStore((state) => state.sessionId);

  const [mix, setMix] = useState("");
  const [busy, setBusy] = useState(false);

  if (!drafts || !projectId) {
    return (
      <div className="blank">
        <div>
          <p>{loading ? "正在读取项目…" : "还没有草稿"}</p>
          {!loading ? <p className="blank-hint">进入「选稿」阶段后，agent 会把几个方向写进 drafts.json</p> : null}
        </div>
      </div>
    );
  }

  const dimensions = drafts.comparisonDimensions?.length
    ? drafts.comparisonDimensions
    : [...new Set(drafts.versions.flatMap((version) => Object.keys(version.highlights ?? {})))];

  const pickedVersion = drafts.versions.find((version) => version.id === (drafts.selected ?? picked));

  const choose = async (version: DraftVersion): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      // 选稿阶段：走阶段动作（写 drafts.json + 推进到「生成」 + 让 agent 知道）；其余阶段只改选中项
      if (sessionId && workflowStage === "directions") {
        await workflowAction(sessionId, { type: "select_draft", draftId: version.id });
      } else {
        await selectDraft(version.id);
      }
      pickDraft(version.id);
      setCanvas({ kind: "draft", draftId: version.id, path: draftPath(version) });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "选稿失败");
    } finally {
      setBusy(false);
    }
  };

  const sendMix = (): void => {
    const text = mix.trim();
    if (!text) return;
    if (!sessionId) {
      showToast("后端未连接，无法发送");
      return;
    }
    void send(text);
    setMix("");
    showToast("已发送混搭需求");
  };

  return (
    <>
      <div className="section-head">
        <h3>{pickedVersion ? "已选定方向" : "选一个方向"}</h3>
        <span className="spacer" />
        <span className="meta">{pickedVersion ? "可随时改选" : `${drafts.versions.length} 个方向`}</span>
      </div>

      {drafts.versions.map((version, index) => {
        const isPicked = (drafts.selected ?? picked) === version.id;
        return (
          <div
            className={`draft${version.recommended ? " is-rec" : ""}${isPicked ? " is-picked" : ""}`}
            key={version.id}
          >
            <div className="draft-shot" style={frameVars(size)}>
              <DraftShot
                src={
                  previewBase
                    ? previewFileUrl(previewBase, draftPath(version), fileStampOf(files, draftPath(version)))
                    : projectFileUrl(projectId, draftPath(version), false, fileStampOf(files, draftPath(version)))
                }
                name={version.name}
                designWidth={size.width}
              />
              {isPicked ? <span className="badge">已选</span> : version.recommended ? <span className="badge">推荐</span> : null}
              <span className="letter">{letterOf(version, index)}</span>
            </div>
            <div className="draft-name">{version.name}</div>
            {version.tags?.length ? (
              <div className="draft-tags">
                {version.tags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            ) : null}
            {version.recommendReason ? <div className="draft-reason">{version.recommendReason}</div> : null}
            {dimensions.length > 0 ? (
              <dl className="draft-dims">
                {dimensions.map((dimension) => (
                  <div className="draft-dim" key={dimension}>
                    <dt>{dimension}</dt>
                    <dd>{version.highlights?.[dimension] ?? "—"}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <div className="draft-foot">
              <button
                className="btn btn-sm"
                onClick={() => {
                  setCanvas({ kind: "draft", draftId: version.id, path: draftPath(version) });
                  setTab("stage");
                }}
              >
                在画布预览
              </button>
              <span className="spacer" />
              <button
                className={`btn btn-sm ${isPicked ? "btn-soft" : "btn-primary"}`}
                disabled={busy}
                onClick={() => void choose(version)}
              >
                {isPicked ? "已选" : "选这个"}
              </button>
            </div>
          </div>
        );
      })}

      <div className="mix">
        <input
          id="mixInput"
          value={mix}
          placeholder="例如：用 A 的开场 + C 的卡片"
          onChange={(event) => setMix(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              sendMix();
            }
          }}
        />
        <button className="btn btn-sm btn-soft" id="mixSend" onClick={sendMix}>
          发送
        </button>
      </div>
    </>
  );
};
