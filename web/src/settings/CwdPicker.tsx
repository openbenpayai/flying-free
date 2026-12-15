/**
 * 工作目录选择器 + 首次进入的目录引导（原型 `div#picker` / `div#cwdGate`）。
 * 目录来自 `GET /api/fs/dirs`（真实文件系统），选定后写进设置（`PATCH /api/settings`）。
 */
import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { IconChevronRight, IconChevronUp, IconClose, IconFolder, IconFolderStar } from "../common/icons.tsx";
import type { DirListing } from "../store/protocol.ts";
import { useSessionStore } from "../store/sessionStore.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { shortPath, useUiStore } from "../store/uiStore.ts";

const segmentsOf = (path: string): string[] => (path ?? "").split("/").filter(Boolean);

export const CwdPicker = (): JSX.Element => {
  const open = useUiStore((state) => state.pickerOpen);
  const closePicker = useUiStore((state) => state.closePicker);
  const pickerPath = useUiStore((state) => state.pickerPath);
  const setPickerPath = useUiStore((state) => state.setPickerPath);
  const createOpen = useUiStore((state) => state.pickerCreateOpen);
  const setCreateOpen = useUiStore((state) => state.setPickerCreateOpen);
  const gateOpen = useUiStore((state) => state.cwdGateOpen);
  const closeGate = useUiStore((state) => state.closeCwdGate);

  const workCwd = useStudioStore((state) => state.settings?.workCwd ?? null);
  const setWorkCwd = useStudioStore((state) => state.setWorkCwd);
  const listDirs = useStudioStore((state) => state.listDirs);
  const createDir = useStudioStore((state) => state.createDir);
  const showToast = useStudioStore((state) => state.showToast);

  const [listing, setListing] = useState<DirListing | null>(null);
  const [typed, setTyped] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (path: string): Promise<boolean> => {
      setLoading(true);
      try {
        const next = await listDirs(path);
        setListing(next);
        setPickerPath(next.path);
        setError(null);
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      } finally {
        setLoading(false);
      }
    },
    [listDirs, setPickerPath],
  );

  // 打开时从当前工作目录（没有就从 home）起步
  useEffect(() => {
    if (!open) return;
    void load(pickerPath || workCwd || "");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setTyped(pickerPath);
  }, [pickerPath]);

  useEffect(() => {
    if (createOpen) nameRef.current?.focus();
  }, [createOpen]);

  // Esc：先关新建目录小框，再关选择器
  useEffect(() => {
    if (!open && !gateOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (createOpen) setCreateOpen(false);
      else if (open) closePicker();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, gateOpen, createOpen, setCreateOpen, closePicker]);

  const go = (path: string): void => {
    void load(path);
  };

  const loaded = listing && typeof listing.path === "string" ? listing : null;
  const node = loaded ?? { path: pickerPath || "", parent: null, dirs: [] };
  const dirs = Array.isArray(node.dirs) ? node.dirs : [];
  const segments = segmentsOf(node.path);

  const choose = (): void => {
    void (async () => {
      try {
        await setWorkCwd(node.path);
        // 换了工作目录就没有"当前项目"了：会话也退回草稿态，
        // 否则输入台还连着旧目录的会话，发的消息会落进已经看不见的项目里
        useSessionStore.getState().startDraft();
        closePicker();
        closeGate();
        showToast(`工作目录已保存：${shortPath(node.path)}`);
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : "保存失败");
      }
    })();
  };

  return (
    <>
      <div className={`sheet${open ? " is-open" : ""}`} id="picker" role="dialog" aria-modal="true" aria-label="选择创作工作目录">
        <div className="sheet-backdrop" data-close-sheet="picker" onClick={closePicker} />
        <div className="sheet-panel picker-panel">
          <div className="sheet-head">
            <div>
              <b>创作工作目录</b>
              <span className="sheet-sub">所有项目的作品都会生成在这个目录下，每个项目一个独立文件夹</span>
            </div>
            <button className="icon-btn" data-close-sheet="picker" aria-label="关闭" onClick={closePicker}>
              <IconClose />
            </button>
          </div>

          <div className="picker-crumbs" id="pickerCrumbs" aria-label="当前路径">
            <button data-crumb="/" onClick={() => go("/")}>
              /
            </button>
            {segments.map((segment, index) => {
              const path = `/${segments.slice(0, index + 1).join("/")}`;
              return (
                <span key={path} style={{ display: "contents" }}>
                  <i>/</i>
                  <button data-crumb={path} onClick={() => go(path)}>
                    {segment}
                  </button>
                </span>
              );
            })}
          </div>

          <div className="picker-bar">
            <button
              className="icon-btn"
              id="pickerUp"
              title="转到上级目录"
              aria-label="转到上级目录"
              disabled={!node.parent}
              onClick={() => node.parent && go(node.parent)}
            >
              <IconChevronUp />
            </button>
            <input
              className="picker-path"
              id="pickerPath"
              type="text"
              spellCheck={false}
              autoComplete="off"
              aria-label="目录路径"
              placeholder="/path/to/projects 或 ~/projects"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  go(typed.trim());
                }
              }}
            />
            <button className="btn" id="pickerGo" onClick={() => go(typed.trim())}>
              转到
            </button>
          </div>

          <div className="picker-current">
            <IconFolder size={13} />
            <span>当前目录</span>
            <code id="pickerCurrent">{shortPath(node.path)}</code>
            {loading ? <span className="picker-loading">读取中…</span> : null}
          </div>

          {error ? (
            <p className="picker-error" id="pickerError">
              {error}
            </p>
          ) : null}

          <div className="picker-list" id="pickerList" role="listbox" aria-label="子目录">
            {dirs.length === 0 ? (
              <div className="picker-empty">
                {loading ? "正在读取…" : "这个目录下没有子目录"}
                <br />
                可以直接「选择此文件夹」，或点「新建目录」
              </div>
            ) : (
              dirs.map((dir) => {
                const child = node.path === "/" ? `/${dir.name}` : `${node.path}/${dir.name}`;
                return (
                  <button
                    className={`picker-entry${dir.project ? " is-project" : ""}`}
                    role="option"
                    data-dir={child}
                    key={dir.name}
                    onClick={() => go(child)}
                  >
                    {dir.project ? <IconFolderStar size={14} /> : <IconFolder size={14} />}
                    <span className="name">{dir.name}</span>
                    <span className="meta">{dir.note ?? ""}</span>
                    <IconChevronRight size={13} className="chev" />
                  </button>
                );
              })
            )}
          </div>

          <div className="sheet-foot">
            <button className="btn" id="pickerNew" onClick={() => setCreateOpen(true)}>
              新建目录
            </button>
            <span className="spacer" />
            <button className="btn" data-close-sheet="picker" onClick={closePicker}>
              取消
            </button>
            <button className="btn btn-primary" id="pickerSelect" onClick={choose}>
              选择此文件夹
            </button>
          </div>

          {/* 新建目录：叠在选择器之上的小对话框 */}
          <div className="picker-create" id="pickerCreate" hidden={!createOpen}>
            <form
              className="picker-create-card"
              id="pickerCreateForm"
              onSubmit={(event) => {
                event.preventDefault();
                const name = nameRef.current?.value.trim();
                if (!name) return;
                void (async () => {
                  try {
                    const created = await createDir(node.path, name);
                    setCreateOpen(false);
                    await load(created);
                    showToast(`已创建 ${name}`);
                  } catch (cause) {
                    showToast(cause instanceof Error ? cause.message : "创建失败");
                  }
                })();
              }}
            >
              <b>新建目录</b>
              <label htmlFor="pickerCreateName">目录名</label>
              <input id="pickerCreateName" ref={nameRef} type="text" placeholder="请输入目录名" autoComplete="off" spellCheck={false} />
              <div className="picker-create-actions">
                <button className="btn btn-primary" type="submit" id="pickerCreateOk">
                  创建
                </button>
                <button className="btn" type="button" id="pickerCreateCancel" onClick={() => setCreateOpen(false)}>
                  取消
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>

      {/* 首次进入：必须先选一个工作目录 */}
      <div className={`sheet${gateOpen ? " is-open" : ""}`} id="cwdGate" role="dialog" aria-modal="true" aria-labelledby="cwdGateTitle">
        <div className="sheet-backdrop" />
        <div className="gate-card">
          <span className="gate-icon">
            <IconFolder size={22} />
          </span>
          <b id="cwdGateTitle">创作工作目录</b>
          <p>选择一个工作目录，创作台才能读写其中的文件。</p>
          <button
            className="btn btn-primary btn-lg"
            id="cwdGateChoose"
            onClick={() => {
              closeGate();
              useUiStore.getState().openPicker("");
            }}
          >
            选择目录
          </button>
        </div>
      </div>
    </>
  );
};
