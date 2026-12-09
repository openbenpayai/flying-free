import { useEffect, type JSX } from "react";
import { useTheme } from "../common/useTheme.ts";
import { CwdPicker } from "../settings/CwdPicker.tsx";
import { SettingsDialog } from "../settings/SettingsDialog.tsx";
import { AppShell } from "../shell/AppShell.tsx";
import { ZoomModal } from "../studio/bench/ZoomModal.tsx";
import { useSessionStore } from "../store/sessionStore.ts";
import { useUiStore } from "../store/uiStore.ts";

const Toast = (): JSX.Element | null => {
  const toast = useUiStore((state) => state.toast);
  const sessionToast = useSessionStore((state) => state.toast);
  const text = toast ?? sessionToast;
  return (
    <div className={`toast${text ? " is-show" : ""}`} id="toast" role="status" aria-live="polite">
      {text ?? ""}
    </div>
  );
};

export const App = (): JSX.Element => {
  const { theme, setTheme, toggleLightDark } = useTheme();
  const boot = useSessionStore((state) => state.boot);

  // 启动：建会话 + 接 SSE + 拉 transcript
  useEffect(() => {
    void boot();
  }, [boot]);

  return (
    <>
      <AppShell onToggleTheme={toggleLightDark} />
      <ZoomModal />
      <CwdPicker />
      <SettingsDialog theme={theme} onPickTheme={setTheme} />
      <Toast />
    </>
  );
};
