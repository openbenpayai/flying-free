/**
 * 工作目录选择器 + 首次进入的目录引导（原型 `div#picker` / `div#cwdGate`）。
 * 假文件系统——后端还没有目录浏览接口；接上之后 `fs` 换成接口返回。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconChevronRight, IconChevronUp, IconClose, IconFolder, IconFolderStar } from "../common/icons.tsx";
import { shortPath, useUiStore } from "../store/uiStore.ts";

export const CwdPicker = (): JSX.Element => {
  const open = useUiStore((state) => state.pickerOpen);
  const closePicker = useUiStore((state) => state.closePicker);
  const pickerPath = useUiStore((state) => state.pickerPath);
  const navigatePicker = useUiStore((state) => state.navigatePicker);
  const selectPicker = useUiStore((state) => state.selectPicker);
  const fs = useUiStore((state) => state.fs);
  const createOpen = useUiStore((state) => state.pickerCreateOpen);
  const setCreateOpen = useUiStore((state) => state.setPickerCreateOpen);
  const createDir = useUiStore((state) => state.createPickerDir);
  const gateOpen = useUiStore((state) => state.cwdGateOpen);
  const closeGate = useUiStore((state) => state.closeCwdGate);

  const [typed, setTyped] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  const node = fs[pickerPath] ?? { parent: null, dirs: [] };
  const segments = pickerPath.split("/").filter(Boolean);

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
    navigatePicker(path.replace(/^~/, "/Users/wangruoxing"));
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
              placeholder="/path/to/project 或 ~/project"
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
            <code id="pickerCurrent">{shortPath(pickerPath)}</code>
          </div>

          <div className="picker-list" id="pickerList" role="listbox" aria-label="子目录">
            {node.dirs.length === 0 ? (
              <div className="picker-empty">
                这个目录下没有子目录
                <br />
                可以直接「选择此文件夹」，或点「新建目录」
              </div>
            ) : (
              node.dirs.map((dir) => {
                const child = pickerPath === "/" ? `/${dir.name}` : `${pickerPath}/${dir.name}`;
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
            <button className="btn btn-primary" id="pickerSelect" onClick={selectPicker}>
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
                createDir(name);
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
              useUiStore.getState().openPicker();
            }}
          >
            选择目录
          </button>
        </div>
      </div>
    </>
  );
};
