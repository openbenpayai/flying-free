/**
 * 选稿面板（原型 `data-panel="drafts"`）：多方向对比卡 + 混搭输入。
 * 演示数据——`save_drafts` / `select_draft` 后端还没有；选中的方向会填进输入框发给真实会话。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { demoDrafts, demoDraftsMeta } from "../../data/demo.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

/** 草稿缩略图：按自身宽度等比缩放 1280×720。 */
const DraftShot = ({ id, name }: { id: string; name: string }): JSX.Element => {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    const box = frame?.parentElement;
    if (!frame || !box) return;
    const fit = (): void => {
      const width = box.clientWidth;
      if (width > 0) frame.style.transform = `scale(${width / 1280})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [id]);
  return <iframe ref={ref} data-draft-frame={id} title={name} scrolling="no" srcDoc={demoDrafts[id] ?? ""} />;
};

export const DraftsPane = (): JSX.Element => {
  const picked = useUiStore((state) => state.picked);
  const pickDraft = useUiStore((state) => state.pickDraft);
  const setPreviewDraft = useUiStore((state) => state.setPreviewDraft);
  const setTab = useUiStore((state) => state.setTab);
  const send = useSessionStore((state) => state.send);
  const sessionId = useSessionStore((state) => state.sessionId);
  const showToast = useUiStore((state) => state.showToast);

  const [mix, setMix] = useState("");
  const meta = demoDraftsMeta;
  const pickedVersion = meta.versions.find((version) => version.id === picked);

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
        <h3>{pickedVersion ? "已选定方向" : meta.title}</h3>
        <span className="spacer" />
        <span className="meta">{pickedVersion ? "可随时改选" : `${meta.versions.length} 个方向`}</span>
      </div>

      {meta.versions.map((version) => {
        const isPicked = picked === version.id;
        return (
          <div
            className={`draft${version.recommended ? " is-rec" : ""}${isPicked ? " is-picked" : ""}`}
            key={version.id}
          >
            <div className="draft-shot">
              <DraftShot id={version.id} name={version.name} />
              {isPicked ? <span className="badge">已选</span> : version.recommended ? <span className="badge">推荐</span> : null}
              <span className="letter">{version.letter}</span>
            </div>
            <div className="draft-name">{version.name}</div>
            <div className="draft-tags">
              {version.tags.map((tag) => (
                <span key={tag}>{tag}</span>
              ))}
            </div>
            <div className="draft-reason">{version.reason}</div>
            <dl className="draft-dims">
              {meta.dimensions.map((dimension) => (
                <div className="draft-dim" key={dimension}>
                  <dt>{dimension}</dt>
                  <dd>{version.dims[dimension] ?? "—"}</dd>
                </div>
              ))}
            </dl>
            <div className="draft-foot">
              <button
                className="btn btn-sm"
                onClick={() => {
                  setPreviewDraft(version.id);
                  setTab("stage");
                }}
              >
                在画布预览
              </button>
              <span className="spacer" />
              <button
                className={`btn btn-sm ${isPicked ? "btn-soft" : "btn-primary"}`}
                onClick={() => pickDraft(version.id)}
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
