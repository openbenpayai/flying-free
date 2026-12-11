#!/usr/bin/env node
// Verifies that Electron's bundled Node.js can run this app's server.
//
// The desktop shell runs `src/server/index.ts` with ELECTRON_RUN_AS_NODE, so the
// runtime that matters in a packaged app is Electron's Node, not the
// developer's. Two things must hold, and both only fail *inside* the app
// ("The local server exited (code 1)") if we do not check them here:
//
//   1. Electron's Node satisfies package.json's engines.node (Electron 33
//      shipped Node 20, which is too old).
//   2. Electron's Node can strip TypeScript types from a `.ts` entry that
//      imports another `.ts` file — the server ships as source.
//
// Usage: node scripts/check-desktop-runtime.mjs

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

const nodeEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };

let nodeVersion;
try {
  nodeVersion = execFileSync(binary, ["-e", "process.stdout.write(process.versions.node)"], {
    env: nodeEnv,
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

// Type stripping: a `.ts` entry importing a `.ts` module, with annotations in
// both. This is exactly how src/server/index.ts loads the app.
const probeDir = mkdtempSync(join(tmpdir(), "flying-free-strip-"));
try {
  writeFileSync(join(probeDir, "mod.ts"), "export const value: number = 42;\n");
  writeFileSync(
    join(probeDir, "entry.ts"),
    'import { value } from "./mod.ts";\nconst doubled: number = value * 2;\nprocess.stdout.write(String(doubled));\n',
  );
  const out = execFileSync(binary, ["--experimental-strip-types", join(probeDir, "entry.ts")], {
    env: nodeEnv,
    encoding: "utf8",
  }).trim();
  if (out !== "84") {
    console.error(`[desktop-runtime] type-stripping probe returned "${out}", expected "84".`);
    process.exit(1);
  }
  console.log("[desktop-runtime] Electron's Node.js strips TypeScript types (--experimental-strip-types)");
} catch (error) {
  console.error(
    [
      `[desktop-runtime] Electron ${electronVersion}'s Node.js ${nodeVersion} cannot run TypeScript sources.`,
      "The packaged app would exit with \"The local server exited (code 1)\" on launch.",
      "Upgrade the `electron` devDependency, or bundle the server to JavaScript first.",
      error instanceof Error ? error.message : String(error),
    ].join("\n"),
  );
  process.exit(1);
} finally {
  rmSync(probeDir, { recursive: true, force: true });
}
