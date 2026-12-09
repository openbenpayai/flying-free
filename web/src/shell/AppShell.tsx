/**
 * 三栏骨架（原型 `div.app`）：顶栏 / 项目栏 / 中栏 / 右侧工作台。
 * 响应式完全交给 studio.css 的媒体查询（`.app.is-rail-collapsed`、≤1240 / ≤1040 / ≤780）。
 */
import type { JSX } from "react";
import { ProjectSidebar } from "../studio/sidebar/ProjectSidebar.tsx";
import { StageBar } from "../studio/stage/StageBar.tsx";
import { Composer } from "../studio/chat/Composer.tsx";
import { Hero } from "../studio/chat/Hero.tsx";
import { Transcript } from "../studio/chat/Transcript.tsx";
import { Workbench } from "../studio/bench/Workbench.tsx";
import { TopBar } from "./TopBar.tsx";
import { useSessionStore } from "../store/sessionStore.ts";
import { useUiStore } from "../store/uiStore.ts";

export const AppShell = ({ onToggleTheme }: { onToggleTheme: () => void }): JSX.Element => {
  const railCollapsed = useUiStore((state) => state.railCollapsed);
  const demoState = useUiStore((state) => state.demoState);
  const hasLive = useSessionStore((state) => state.items.length > 0);

  // 首屏空态：真实会话还没有消息时才显示 hero
  const showHero = demoState === "empty" && !hasLive;

  return (
    <div className={`app${railCollapsed ? " is-rail-collapsed" : ""}`} id="app" data-state={demoState}>
      <TopBar onToggleTheme={onToggleTheme} />
      <ProjectSidebar />
      <main className="work">
        <StageBar />
        {showHero ? <Hero /> : null}
        <Transcript />
        <Composer />
      </main>
      <Workbench />
    </div>
  );
};
