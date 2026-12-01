"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailStack,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
} from "@/components/SettingsUi";

/** What GET /api/settings/keys returns: each secret's set state + a last-4 hint. */
interface MaskedSecret { set: boolean; hint?: string }
interface MaskedKeys {
  ttsKey: MaskedSecret;
  ttsUrl: string;
  webSearchKey: MaskedSecret;
  webSearchUrl: string;
}

type Group = "tts" | "search";

/**
 * Settings › Keys: a left list (TTS / Web search) and the right pane configuring the
 * selected one as an API key + the URL it talks to. Stored globally and read when a
 * session starts. A saved key shows only its last four characters.
 */
interface KeysConfigProps {
  embedded?: boolean;
  onClose: () => void;
}

export function KeysConfig({ embedded = true, onClose }: KeysConfigProps) {
  const { t } = useI18n();
  const [masked, setMasked] = useState<MaskedKeys | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Group | null>(null);
  const [saveError, setSaveError] = useState<{ group: Group; message: string } | null>(null);
  const [flash, setFlash] = useState<Group | null>(null);
  const [selected, setSelected] = useState<Group>("tts");

  // Drafts for the selected group: empty key means "leave the stored one".
  const [ttsKey, setTtsKey] = useState("");
  const [ttsUrl, setTtsUrl] = useState("");
  const [searchKey, setSearchKey] = useState("");
  const [searchUrl, setSearchUrl] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/keys", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MaskedKeys;
      setMasked(data);
      setTtsUrl(data.ttsUrl);
      setSearchUrl(data.webSearchUrl);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async (group: Group) => {
    setSaving(group);
    setSaveError(null);
    setFlash(null);
    const patch: Record<string, unknown> = group === "tts"
      ? { ttsUrl: ttsUrl.trim() }
      : { webSearchUrl: searchUrl.trim() };
    const key = group === "tts" ? ttsKey : searchKey;
    if (key.trim()) patch[group === "tts" ? "ttsKey" : "webSearchKey"] = key.trim();
    try {
      const res = await fetch("/api/settings/keys", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      setMasked((await res.json()) as MaskedKeys);
      if (group === "tts") setTtsKey(""); else setSearchKey("");
      setFlash(group);
      window.setTimeout(() => setFlash((v) => (v === group ? null : v)), 1800);
    } catch (error) {
      setSaveError({ group, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(null);
    }
  }, [ttsKey, ttsUrl, searchKey, searchUrl]);

  const clearKey = useCallback(async (group: Group) => {
    setSaving(group);
    setSaveError(null);
    try {
      const res = await fetch("/api/settings/keys", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [group === "tts" ? "ttsKey" : "webSearchKey"]: "" }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setMasked((await res.json()) as MaskedKeys);
      if (group === "tts") setTtsKey(""); else setSearchKey("");
    } catch (error) {
      setSaveError({ group, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(null);
    }
  }, []);

  const shell = (body: React.ReactNode) => (
    <ConfigPanelShell embedded={embedded} title={t("settings.keys")} subtitle="~/.pi/agent/app-keys.json" closeLabel={t("i18n.close")} onClose={onClose}>
      {body}
    </ConfigPanelShell>
  );

  if (loadError) {
    return shell(<ConfigDetail><p className="keys-note">{t("keys.loadError")}: {loadError}</p></ConfigDetail>);
  }
  if (!masked) {
    return shell(<ConfigDetail><p className="keys-note">{t("keys.loading")}</p></ConfigDetail>);
  }

  const isTts = selected === "tts";
  const keySet = isTts ? masked.ttsKey : masked.webSearchKey;
  const keyValue = isTts ? ttsKey : searchKey;
  const setKeyValue = isTts ? setTtsKey : setSearchKey;
  const urlValue = isTts ? ttsUrl : searchUrl;
  const setUrlValue = isTts ? setTtsUrl : setSearchUrl;
  const urlPlaceholder = isTts ? t("keys.tts.urlPlaceholder") : t("keys.search.urlPlaceholder");

  return shell(
    <ConfigSplitView>
      <ConfigSidebar>
        <ConfigSidebarList>
          <ConfigSidebarItem active={selected === "tts"} onClick={() => setSelected("tts")}>
            <ConfigSidebarText className="is-grow">{t("keys.tts.title")}</ConfigSidebarText>
          </ConfigSidebarItem>
          <ConfigSidebarItem active={selected === "search"} onClick={() => setSelected("search")}>
            <ConfigSidebarText className="is-grow">{t("keys.search.title")}</ConfigSidebarText>
          </ConfigSidebarItem>
        </ConfigSidebarList>
      </ConfigSidebar>

      <ConfigDetail>
        <ConfigDetailStack>
          <p className="keys-intro">{t("keys.intro")}</p>
          <div className="keys-card">
            <div className="keys-card-title">{isTts ? t("keys.tts.title") : t("keys.search.title")}</div>
            <label className="keys-row">
              <span className="keys-label">{t("keys.apiKey")}</span>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                className="keys-input"
                value={keyValue}
                placeholder={keySet.set
                  ? t("keys.savedPlaceholder", { hint: keySet.hint ?? "••••" })
                  : t("keys.emptyPlaceholder")}
                onChange={(e) => setKeyValue(e.target.value)}
              />
            </label>
            <label className="keys-row">
              <span className="keys-label">{t("keys.url")}</span>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                className="keys-input"
                value={urlValue}
                placeholder={urlPlaceholder}
                onChange={(e) => setUrlValue(e.target.value)}
              />
            </label>
            <div className="keys-actions">
              <ConfigButton variant="primary" disabled={saving === selected} onClick={() => { void save(selected); }}>
                {t("keys.save")}
              </ConfigButton>
              {keySet.set && (
                <ConfigButton variant="secondary" disabled={saving === selected} onClick={() => { void clearKey(selected); }}>
                  {t("keys.clear")}
                </ConfigButton>
              )}
              {flash === selected && <span className="keys-flash">{t("keys.saved")}</span>}
              {saveError?.group === selected && <span className="keys-error">{t("keys.saveError")}: {saveError.message}</span>}
            </div>
          </div>
        </ConfigDetailStack>
      </ConfigDetail>
    </ConfigSplitView>,
  );
}
