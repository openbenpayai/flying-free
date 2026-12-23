/**
 * 作品空间设置：只保留「外观 / 作品存储 / 关于」三块。
 * 模型、密钥、工具、子代理、运行参数都由宿主 Agent 管理，不再出现在这里。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import { IconCheck, IconClose, IconFolder } from "../common/icons.tsx";
import { useDialog } from "../common/useDialog.ts";
import { THEMES } from "../data/themes.ts";
import type { ViewerAppInfo } from "./types.ts";

export interface ViewerSettingsProps {
  open: boolean;
  onClose: () => void;
  theme: string;
  onPickTheme: (id: string) => void;
  appInfo: ViewerAppInfo | null;
}

export const ViewerSettings = ({ open, onClose, theme, onPickTheme, appInfo }: ViewerSettingsProps): JSX.Element => {
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialog(open, panelRef, onClose);

  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const copyWorkDir = (): void => {
    const text = appInfo?.workCwd ?? "";
    if (!text) return;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };

  if (!open) return <></>;

  return (
    <div className="v-sheet is-open" id="settings" role="dialog" aria-modal="true" aria-label="设置">
      <div className="v-sheet-backdrop" onClick={onClose} />
      <div className="v-sheet-panel" ref={panelRef} tabIndex={-1}>
        <div className="v-sheet-head">
          <b>设置</b>
          <span className="spacer" />
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            <IconClose size={14} />
          </button>
        </div>
        <div className="v-sheet-body">
          <section className="v-settings-group" data-settings-group="appearance">
            <h3>外观</h3>
            <p className="v-settings-note">主题会立刻应用到整个作品空间。</p>
            <div className="v-theme-grid" role="radiogroup" aria-label="外观">
              {THEMES.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`v-theme-tile${theme === item.id ? " is-active" : ""}`}
                  role="radio"
                  aria-checked={theme === item.id}
                  data-theme-pick={item.id}
                  onClick={() => onPickTheme(item.id)}
                >
                  {item.id === "auto" ? (
                    <span className="v-theme-swatch" style={{ background: "var(--bg-panel)" }}>
                      <span className="bar" style={{ background: "#ffffff", border: "1px solid rgba(128,128,128,.3)" }} />
                      <span className="bar" style={{ background: "#1a1a1a" }} />
                    </span>
                  ) : (
                    <span className="v-theme-swatch" data-theme={item.id} style={{ background: "var(--bg-panel)" }}>
                      <span className="bar" style={{ background: "var(--bg)", border: "1px solid var(--border)" }} />
                      <span className="chip" style={{ background: "var(--accent)" }} />
                    </span>
                  )}
                  <span className="v-theme-name">
                    {item.name}
                    <IconCheck size={13} className="check" />
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="v-settings-group" data-settings-group="storage">
            <h3>作品存储</h3>
            <p className="v-settings-note">
              作品默认保存在作品目录下，每个项目一个独立文件夹；这里只读展示当前生效的目录。
            </p>
            <div className="v-dir-row">
              <IconFolder size={14} />
              <span className="v-dir-label">{appInfo?.workDirLabel ?? "~/flying-free"}</span>
              <span className="v-dir-full" title={appInfo?.workCwd ?? ""}>
                {appInfo?.workCwd ?? ""}
              </span>
              <button type="button" className="v-btn v-btn-sm" onClick={copyWorkDir}>
                {copied ? "已复制" : "复制路径"}
              </button>
            </div>
          </section>

          <section className="v-settings-group" data-settings-group="about">
            <h3>关于</h3>
            <div className="v-about-row">
              <b>Flying Free</b>
              <span className="v-muted">v{appInfo?.version ?? "—"}</span>
            </div>
            <p className="v-settings-note">Agent 负责创作，Flying Free 负责作品管理、预览和交付。</p>
          </section>
        </div>
      </div>
    </div>
  );
};
