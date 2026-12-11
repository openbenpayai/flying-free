"use strict";

/* eslint-disable @typescript-eslint/no-require-imports */

// Electron shell around flying-free. It does not reimplement the app: it starts
// the existing Hono server as a child process and shows it in a window. Keeps
// the web app and its server the single source of truth.
//
// The server is TypeScript source (`src/server/index.ts`) and is shipped as
// source inside the bundle, together with a production-only `node_modules`
// (see scripts/prepare-desktop-deps.mjs). It runs on Electron's own Node via
// ELECTRON_RUN_AS_NODE, so a packaged app needs no system Node install.

const { app, BrowserWindow, shell, dialog } = require("electron");
const { spawn, execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const http = require("node:http");

const HOST = "127.0.0.1";
const PORT = process.env.FLYING_FREE_PORT || "30140";
// In development, point at an already-running server instead of spawning one
// (keeps Vite's HMR intact; no build needed).
const DEV_URL = process.env.FLYING_FREE_ELECTRON_DEV_URL || "";
const URL = DEV_URL || `http://${HOST}:${PORT}`;
// API token. The server requires it on every /api request, so that other
// processes on this machine (and other users of it) cannot drive the app or
// read project files. It travels main → server child and main → preload
// through the environment only; it is never served over HTTP.
// - Spawning our own server: generate one unless the caller fixed it.
// - Dev (attaching to a server someone else started): use whatever they set;
//   if they set nothing, the server generated its own and printed it, and the
//   renderer falls back to the ?token= in the address bar / localStorage.
const TOKEN = process.env.FLYING_FREE_TOKEN || (DEV_URL ? "" : randomBytes(24).toString("base64url"));
if (TOKEN) process.env.FLYING_FREE_TOKEN = TOKEN;
// The server answers /api/health as soon as it is listening.
const READY_URL = DEV_URL ? DEV_URL : `http://${HOST}:${PORT}/api/health`;
const READY_TIMEOUT_MS = 60_000;
// The child prints the reason it died (an unsupported Node, a missing build,
// a taken port) on stderr and exits with a bare code; keep the tail so the
// dialog can show that reason instead of just the number.
const LOG_TAIL_LINES = 12;

let server = null;
let win = null;
let quitting = false;
// Set while startServer() is still waiting for the port: a child that dies then
// is reported by that startup path, so the exit handler must not also report it.
let startupPending = false;
// { code, output } once the child has ended, so the readiness poll can fail
// fast instead of waiting out its timeout.
let serverExit = null;

/** Resolve the app root: in dev it is the repo; packaged, it sits under resources. */
function appRoot() {
  return app.isPackaged ? path.join(process.resourcesPath, "app") : path.join(__dirname, "..");
}

// macOS quarantines everything downloaded from the network. Without notarization
// Gatekeeper then refuses to launch the app ("cannot verify the developer" /
// "Apple cannot check it for malicious software") until the user clears the
// flag by hand. Since this build is ad-hoc signed (see scripts/after-sign-adhoc
// / release.yml), do that first launch step for the user: strip the quarantine
// attribute from our own .app bundle. It is a metadata-only change — it does
// not touch the binary, the signature or the saved data — and it is exactly
// what `xattr -dr com.apple.quarantine` or "System Settings > Open Anyway" do.
// Best-effort: any failure just leaves the user to open it manually once.
function clearSelfQuarantine() {
  if (process.platform !== "darwin" || !app.isPackaged) return;

  // execPath: /Applications/flying-free.app/Contents/MacOS/flying-free
  // The bundle root (.app) is three levels up.
  let bundle = path.dirname(path.dirname(path.dirname(app.getPath("exe"))));
  if (!bundle.endsWith(".app")) {
    const idx = bundle.indexOf(".app/");
    if (idx === -1) return;
    bundle = bundle.slice(0, idx + 4);
  }

  try {
    // -d delete, -r recursive: clear the flag across the whole bundle.
    // Non-zero exit is fine (no attribute present = nothing to do).
    execFileSync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", bundle], {
      stdio: "ignore",
    });
    console.log("[main] cleared quarantine on", bundle);
  } catch {
    // No attribute, permission denied, etc. User can still open manually.
  }
}

/** Start `src/server/index.ts` and resolve once its port answers. */
function startServer() {
  const root = appRoot();
  const entry = path.join(root, "src", "server", "index.ts");
  const log = [];
  const record = (chunk) => {
    log.push(chunk.toString());
    if (log.length > LOG_TAIL_LINES * 4) log.splice(0, log.length - LOG_TAIL_LINES * 4);
  };

  // ELECTRON_RUN_AS_NODE: run the plain Node entry with Electron's bundled Node.
  // --experimental-strip-types: the server is TypeScript source; Node erases the
  // types on load (the repo is `erasableSyntaxOnly`, so nothing needs compiling).
  server = spawn(process.execPath, ["--experimental-strip-types", entry], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PORT, FLYING_FREE_TOKEN: TOKEN },
    stdio: ["ignore", "pipe", "pipe"],
  });

  server.stdout.on("data", (c) => {
    record(c);
    process.stdout.write(c);
  });
  server.stderr.on("data", (c) => {
    record(c);
    process.stderr.write(c);
  });
  server.on("error", (error) => {
    // The entry itself could not run (missing files, no permission to exec).
    serverExit = { code: null, output: `Could not run ${entry}\n${error.message}` };
  });
  server.on("exit", (code) => {
    server = null;
    serverExit = { code, output: tailOf(log) };
    if (startupPending || quitting) return; // the startup path reports this one
    dialog.showErrorBox(
      "flying-free stopped",
      `The local server exited (code ${code}). Restart the app to try again.${formatOutput(serverExit.output)}`,
    );
    app.quit();
  });

  startupPending = true;
  return waitForServer().finally(() => {
    startupPending = false;
  });
}

/** Last few non-empty lines of the child's output, for a dialog body. */
function tailOf(chunks) {
  return chunks
    .join("")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .slice(-LOG_TAIL_LINES)
    .join("\n");
}

function formatOutput(output) {
  return output ? `\n\n${output}` : "";
}

/** Poll the port until it answers, so the window never shows a connection error. */
function waitForServer() {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      // The child is gone: fail now with its own message rather than waiting
      // out the timeout on a port nothing will ever open.
      if (serverExit) {
        reject(new Error(formatOutput(serverExit.output).trim() || `The local server exited (code ${serverExit.code}).`));
        return;
      }
      const req = http.get(READY_URL, { headers: TOKEN ? { "x-flying-free-token": TOKEN } : {} }, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() > deadline) {
          reject(new Error(`flying-free did not start on ${URL} in time.`));
          return;
        }
        setTimeout(attempt, 300);
      });
    };
    attempt();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#ffffff",
    title: "flying-free",
    webPreferences: {
      // The app is a full local web client; keep Node out of the renderer.
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  win.loadURL(URL);

  // External links open in the system browser, not inside the shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(URL)) return { action: "allow" };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  win.on("closed", () => { win = null; });
}

app.whenReady().then(async () => {
  // Do this before spawning the server / opening the window: if the bundle was
  // quarantined (e.g. re-downloaded, or moved after first launch), drop the flag
  // so later launches are not blocked by Gatekeeper.
  clearSelfQuarantine();
  try {
    if (DEV_URL) {
      // Connect to the developer's existing server; do not spawn one.
      await waitForServer();
    } else {
      await startServer();
    }
  } catch (error) {
    dialog.showErrorBox("flying-free could not start", String(error && error.message ? error.message : error));
    app.quit();
    return;
  }
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Stop the child server when the app quits, so no orphan process lingers.
app.on("before-quit", () => {
  quitting = true;
  if (server) {
    try { server.kill("SIGTERM"); } catch { /* already gone */ }
    server = null;
  }
});

app.on("window-all-closed", () => {
  // Quit on every platform: the local server must not linger in the background
  // holding the port once its only window is gone.
  app.quit();
});
