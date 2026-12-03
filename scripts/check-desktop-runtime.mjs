#!/usr/bin/env node
// Verifies that Electron's bundled Node.js satisfies package.json's engines.node.
//
// The desktop shell runs the app's own `bin/flying-free.js` server with
// ELECTRON_RUN_AS_NODE, so the runtime that matters in a packaged app is
// Electron's Node, not the developer's. Electron 33 shipped Node 20, which the
// startup check rejects with "requires Node.js 22.19.0 or newer" — and inside
// the app that surfaced only as "The local server exited (code 1)". Catch the
// mismatch at build time instead.
//
// Usage: node scripts/check-desktop-runtime.mjs

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

/** Electron's executable path as installed by the `electron` package. */
function electronBinary() {
  const electronDir = dirname(require.resolve("electron/package.json"));
  const pathFile = join(electronDir, "path.txt");
  if (!existsSync(pathFile)) return null;
  const relative = readFileSync(pathFile, "utf8").trim();
  return join(electronDir, "dist", relative);
}

function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

/** True when `version` is at least `minimum`, comparing numerically. */
function satisfiesMinimum(version, minimum) {
  const current = parseVersion(version);
  const floor = parseVersion(minimum);
  if (!current || !floor) return false;
  for (let index = 0; index < floor.length; index += 1) {
    if (current[index] > floor[index]) return true;
    if (current[index] < floor[index]) return false;
  }
  return true;
}

const minimum = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).engines ?? {}).node;
if (!minimum) {
  console.log("[desktop-runtime] package.json declares no engines.node; nothing to check");
  process.exit(0);
}
const floor = /(\d+\.\d+\.\d+)/.exec(minimum)?.[1];

const binary = electronBinary();
if (!binary || !existsSync(binary)) {
  console.error(
    "[desktop-runtime] Electron is not installed. Run `npm install` before building the desktop app.",
  );
  process.exit(1);
}

let nodeVersion;
try {
  nodeVersion = execFileSync(binary, ["-e", "process.stdout.write(process.versions.node)"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
  }).trim();
} catch (error) {
  console.error(
    "[desktop-runtime] could not query Electron's Node.js version:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

const electronVersion = JSON.parse(
  readFileSync(join(dirname(require.resolve("electron/package.json")), "package.json"), "utf8"),
).version;

if (!floor || !satisfiesMinimum(nodeVersion, floor)) {
  console.error(
    [
      `[desktop-runtime] Electron ${electronVersion} bundles Node.js ${nodeVersion}, but flying-free needs ${minimum}.`,
      "The packaged app would exit with \"The local server exited (code 1)\" on launch.",
      "Upgrade the `electron` devDependency to a release that bundles a newer Node.js",
      "(Electron 36 is the first with Node 22.19.0) and rebuild.",
    ].join("\n"),
  );
  process.exit(1);
}

console.log(
  `[desktop-runtime] Electron ${electronVersion} bundles Node.js ${nodeVersion}, which satisfies ${minimum}`,
);
