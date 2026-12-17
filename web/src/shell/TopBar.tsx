/**
 * 顶栏：项目栏折叠 · 工作目录 · 设置 · 主题。
 * DOM / class 与原型 `index.html` 的 `<header class="topbar">` 一致（去掉了原型的"演示"切换）。
 */
import type { JSX } from "react";
import { IconFolder, IconMoon, IconPanel, IconSettings } from "../common/icons.tsx";
import logoUrl from "../assets/logo.png";
import { useStudioStore } from "../store/studioStore.ts";
import { shortPath, useUiStore } from "../store/uiStore.ts";

export const TopBar = ({ onToggleTheme }: { onToggleTheme: () => void }): JSX.Element => {
  const railCollapsed = useUiStore((state) => state.railCollapsed);
  const toggleRail = useUiStore((state) => state.toggleRail);
  const openPicker = useUiStore((state) => state.openPicker);
  const openSettings = useUiStore((state) => state.openSettings);
  const workCwd = useStudioStore((state) => state.settings?.workCwd ?? null);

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
        <img className="brand-mark" src={logoUrl} alt="" aria-hidden="true" />
        <span>Flying Free</span>
      </div>
      <div className="crumb">
        工作区 <span>/</span> <b>内容生成实验室</b>
      </div>

      <div className="top-actions">
        <button
          className="ghost-btn"
          id="cwdBtn"
          title="创作工作目录"
          onClick={() => openPicker(workCwd ?? "")}
        >
          <IconFolder size={14} />
          <span>工作目录</span>
          <span className="path">{workCwd ? shortPath(workCwd) : "未选择"}</span>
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
