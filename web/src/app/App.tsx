import { useEffect, type JSX } from "react";
import { useTheme } from "../common/useTheme.ts";
import { CwdPicker } from "../settings/CwdPicker.tsx";
import { SettingsDialog } from "../settings/SettingsDialog.tsx";
import { TokenGate } from "../settings/TokenGate.tsx";
import { AppShell } from "../shell/AppShell.tsx";
import { ZoomModal } from "../studio/bench/ZoomModal.tsx";
import { useSessionStore } from "../store/sessionStore.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore } from "../store/uiStore.ts";

const Toast = (): JSX.Element => {
  const toast = useUiStore((state) => state.toast);
  const sessionToast = useSessionStore((state) => state.toast);
  const studioToast = useStudioStore((state) => state.toast);
  const text = toast ?? sessionToast ?? studioToast;
  return (
    <div className={`toast${text ? " is-show" : ""}`} id="toast" role="status" aria-live="polite">
      {text ?? ""}
    </div>
  );
};

export const App = (): JSX.Element => {
  const { theme, setTheme, toggleLightDark } = useTheme();
  const bootstrap = useStudioStore((state) => state.bootstrap);
  const startNewProject = useStudioStore((state) => state.startNewProject);
  const boot = useSessionStore((state) => state.boot);
  const startDraft = useSessionStore((state) => state.startDraft);
  const openCwdGate = useUiStore((state) => state.openCwdGate);

  // 启动：先拉全量（设置 / 项目 / 模型 / 密钥），再接会话；没有工作目录就先引导选目录
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await bootstrap();
      if (cancelled) return;
      const { settings, project } = useStudioStore.getState();
      if (!settings?.workCwd) {
        openCwdGate();
        return;
      }
      // 1) 记住过会话（刷新页面）：续上；它已被回收 / 属于别的项目就交给 boot 按项目从磁盘接回历史
      const remembered = window.localStorage.getItem("studio:session");
      // 2) 当前项目已有历史（目录已存在）：接回来，不会新建文件夹
      const currentProject = settings.projectId && project ? settings.projectId : null;
      if (remembered || currentProject) {
        await boot({ sessionId: remembered, ...(currentProject ? { projectId: currentProject } : {}) });
        return;
      }
      // 3) 全新状态：进草稿态，不建任何文件夹；首次生成才建项目。
      //    两个 store 都要进：只动会话的话输入台会停在"没连上后端"，一个字都发不出去。
      startNewProject();
      startDraft();
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrap, boot, startNewProject, startDraft, openCwdGate]);

  // 会话流里的 `project_changed` / run 结束 / 阶段变化 → 合并成一次项目快照重拉
  const projectVersion = useSessionStore((state) => state.projectVersion);
  const sessionProjectId = useSessionStore((state) => state.projectId);
  const refreshProject = useStudioStore((state) => state.refreshProject);
  useEffect(() => {
    if (projectVersion === 0) return;
    const timer = setTimeout(() => void refreshProject(), 120);
    return () => clearTimeout(timer);
  }, [projectVersion, refreshProject]);

  // 换项目（服务端给的会话属于别的项目）时同步项目快照
  useEffect(() => {
    const current = useStudioStore.getState().project?.project.id;
    if (sessionProjectId && current && sessionProjectId !== current) {
      void refreshProject();
    }
  }, [sessionProjectId, refreshProject]);

  // 标签页重新可见：项目目录可能在本机被改过
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === "visible") {
        void refreshProject();
        void useStudioStore.getState().refreshProjects();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshProject]);

  return (
    <>
      <AppShell onToggleTheme={toggleLightDark} />
      <ZoomModal />
      <CwdPicker />
      <SettingsDialog theme={theme} onPickTheme={setTheme} />
      <TokenGate />
      <Toast />
    </>
  );
};
