import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * Credentials for the standalone tools a session calls: the TTS endpoint that
 * narrates a video, and the web-search backend the research stage queries. Each is
 * just a key + the URL it talks to. Stored globally under the pi agent dir — NOT
 * per project: every Studio project is a fresh folder, so a per-project key would
 * have to be re-entered every time — in a 0600 file beside auth.json, and read when
 * a session starts.
 */
export interface AppKeys {
  /** TTS (video narration): API key. */
  ttsKey?: string;
  /** TTS endpoint the key talks to. */
  ttsUrl?: string;
  /** Web search: API key. */
  webSearchKey?: string;
  /** Web-search endpoint the key talks to. */
  webSearchUrl?: string;
}

const KNOWN_FIELDS: (keyof AppKeys)[] = ["ttsKey", "ttsUrl", "webSearchKey", "webSearchUrl"];

export function appKeysPath(agentDir = getAgentDir()): string {
  return join(agentDir, "app-keys.json");
}

function readRaw(agentDir = getAgentDir()): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(appKeysPath(agentDir), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unreadable: no keys configured yet.
  }
  return {};
}

function stringField(raw: Record<string, unknown>, key: keyof AppKeys): string | undefined {
  const value = raw[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The stored keys, secrets included. Server-side only. */
export function readAppKeys(agentDir = getAgentDir()): AppKeys {
  const raw = readRaw(agentDir);
  return {
    ttsKey: stringField(raw, "ttsKey"),
    ttsUrl: stringField(raw, "ttsUrl"),
    webSearchKey: stringField(raw, "webSearchKey"),
    webSearchUrl: stringField(raw, "webSearchUrl"),
  };
}

/** A masked secret: set/not-set plus a last-4 hint, never the full value. */
export interface MaskedSecret { set: boolean; hint?: string }

function mask(value: string | undefined): MaskedSecret {
  if (!value) return { set: false };
  return { set: true, hint: value.length > 4 ? `••••${value.slice(-4)}` : "••••" };
}

/** What the settings UI shows: whether each secret is set (masked) plus the URLs. */
export interface AppKeysMasked {
  ttsKey: MaskedSecret;
  ttsUrl: string;
  webSearchKey: MaskedSecret;
  webSearchUrl: string;
}

export function maskAppKeys(keys: AppKeys): AppKeysMasked {
  return {
    ttsKey: mask(keys.ttsKey),
    ttsUrl: keys.ttsUrl ?? "",
    webSearchKey: mask(keys.webSearchKey),
    webSearchUrl: keys.webSearchUrl ?? "",
  };
}

/**
 * Merge a patch into the stored keys and write them back. A field set to "" or null
 * clears it; an omitted field is left untouched. So the UI can save one group
 * without erasing the other, or save the URL without erasing the key.
 */
export function updateAppKeys(patch: Partial<Record<keyof AppKeys, unknown>>, agentDir = getAgentDir()): AppKeys {
  const raw = readRaw(agentDir);
  for (const field of KNOWN_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null || value === undefined || value === "") {
      delete raw[field];
    } else if (typeof value === "string") {
      raw[field] = value.trim();
    }
  }
  // Drop any fields this build no longer knows about so the file stays tidy.
  for (const stale of Object.keys(raw)) {
    if (!KNOWN_FIELDS.includes(stale as keyof AppKeys)) delete raw[stale];
  }

  const path = appKeysPath(agentDir);
  const parent = dirname(path);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* best effort on platforms without chmod */ }
  return readAppKeys(agentDir);
}
