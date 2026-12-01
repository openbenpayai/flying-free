// The studio's "initial working directory": a folder the user picks once and we
// remember in localStorage. The path is only an internal allow-list key, so it is
// never displayed from here — the UI shows it only in the picker.
//
// Why it exists: allowed file roots live in memory (see lib/allowed-roots.ts), so
// a dev-server restart forgets every folder that has no pi session yet and every
// project route answers 403 "Access denied". Re-registering the remembered folder
// through /api/cwd/validate on page load repairs that without the user noticing.

export const STUDIO_INITIAL_CWD_KEY = "studio:initial-cwd";

export function readStudioInitialCwd(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(STUDIO_INITIAL_CWD_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function writeStudioInitialCwd(cwd: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (cwd) window.localStorage.setItem(STUDIO_INITIAL_CWD_KEY, cwd);
    else window.localStorage.removeItem(STUDIO_INITIAL_CWD_KEY);
  } catch {
    // Storage can be unavailable (private mode, quota); the picker still works
    // for the current page load, it just will not be remembered.
  }
}

/** Validate a candidate folder and register it as an allowed root. */
export async function validateStudioCwd(cwd: string): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
  try {
    const response = await fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    });
    const data = (await response.json()) as { success?: boolean; cwd?: string; error?: string };
    if (!response.ok || !data.success || !data.cwd) {
      return { ok: false, error: data.error ?? `HTTP ${response.status}` };
    }
    return { ok: true, cwd: data.cwd };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}
