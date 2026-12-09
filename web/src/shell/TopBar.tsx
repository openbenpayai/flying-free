/**
 * 顶栏：项目名 · 演示状态切换（原型专用）· 工作目录 · 设置 · 主题。
 * DOM / class 与原型 `index.html` 的 `<header class="topbar">` 一致。
 */
import type { JSX } from "react";
import { IconFolder, IconMoon, IconPanel, IconSettings, IconSpark } from "../common/icons.tsx";
import { shortPath, useUiStore, type DemoState } from "../store/uiStore.ts";

const DEMO_STATES: { id: DemoState; label: string }[] = [
  { id: "empty", label: "首屏" },
  { id: "running", label: "生成中" },
  { id: "drafts", label: "草稿对比" },
  { id: "preview", label: "预览导出" },
];

export const TopBar = ({ onToggleTheme }: { onToggleTheme: () => void }): JSX.Element => {
  const railCollapsed = useUiStore((state) => state.railCollapsed);
  const toggleRail = useUiStore((state) => state.toggleRail);
  const demoState = useUiStore((state) => state.demoState);
  const setDemoState = useUiStore((state) => state.setDemoState);
  const workCwd = useUiStore((state) => state.workCwd);
  const openPicker = useUiStore((state) => state.openPicker);
  const openSettings = useUiStore((state) => state.openSettings);

  return (
    <header className="topbar">
      <button
        className="icon-btn"
        id="railToggle"
        title="收起 / 展开最近项目"
        aria-label="收起或展开最近项目"
        aria-expanded={!railCollapsed}
        onClick={toggleRail}
      >
        <IconPanel />
      </button>
      <div className="brand">
        <span className="brand-mark">
          <IconSpark size={15} />
        </span>
        <span>Flying Free</span>
      </div>
      <div className="crumb">
        工作区 <span>/</span> <b>内容生成实验室</b>
      </div>

      <div className="top-actions">
        {/* 原型专用：演示状态切换 */}
        <div className="demo-seg" role="group" aria-label="演示状态">
          <span className="demo-seg-label">演示</span>
          {DEMO_STATES.map((demo) => (
            <button
              key={demo.id}
              data-set-state={demo.id}
              className={demoState === demo.id ? "is-active" : undefined}
              onClick={() => setDemoState(demo.id)}
            >
              {demo.label}
            </button>
          ))}
        </div>

        <button className="ghost-btn" id="cwdBtn" title="创作工作目录" onClick={openPicker}>
          <IconFolder size={14} />
          <span>工作目录</span>
          <span className="path">{shortPath(workCwd)}</span>
        </button>
        <button className="ghost-btn" id="settingsBtn" onClick={() => openSettings()}>
          <IconSettings size={14} />
          <span>设置</span>
        </button>
        <button className="icon-btn" id="themeBtn" title="切换深色 / 浅色" aria-label="切换深色或浅色主题" onClick={onToggleTheme}>
          <IconMoon />
        </button>
      </div>
    </header>
  );
};
