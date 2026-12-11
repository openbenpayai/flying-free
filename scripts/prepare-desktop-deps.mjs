#!/usr/bin/env node
// Prepares a production-only node_modules for the desktop bundle.
//
// The dev tree holds electron, electron-builder, vite, vitest and every test
// tool. The packaged app only needs the runtime dependencies, so this installs
// them into build-desktop/node_modules with `npm ci --omit=dev`, which
// electron-builder then copies into the app's resources (`build.extraResources`
// in package.json → Contents/Resources/app/node_modules).
//
// The server ships as TypeScript source (`src/`), so nothing here is compiled
// or bundled: the app runs `src/server/index.ts` on Electron's own Node with
// --experimental-strip-types (see electron/main.cjs).
//
// Usage: node scripts/prepare-desktop-deps.mjs

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "build-desktop");
const outModules = join(outDir, "node_modules");

console.log("[desktop-deps] installing production dependencies into", outModules);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// npm ci needs a lockfile and a package.json beside it.
const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
// Drop devDependencies so --omit=dev has nothing to consider, and strip the
// electron-builder config (meaningless inside the copied app).
delete pkg.devDependencies;
delete pkg.build;
pkg.scripts = {};
writeFileSync(join(outDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
cpSync(join(repoRoot, "package-lock.json"), join(outDir, "package-lock.json"));

try {
  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts"], {
    cwd: outDir,
    stdio: "inherit",
  });
} catch (error) {
  console.error("[desktop-deps] npm ci failed:", error instanceof Error ? error.message : error);
  process.exit(1);
}

// Trim what the running app never reads, to keep the installer small: type
// declarations, Markdown docs and source maps. Every runtime dependency here is
// plain JavaScript, so nothing executable is removed.
function walk(dir, onFile) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, onFile);
    else if (entry.isFile()) onFile(full, entry.name);
  }
}

let removed = 0;
let removedBytes = 0;

walk(outModules, (full, name) => {
  const drop = name.endsWith(".d.ts") || name.endsWith(".d.mts") || name.endsWith(".d.cts")
    || name.endsWith(".map")
    || /^(readme|changelog|history|license|licence)(\..*)?$/i.test(name);
  if (!drop) return;
  try {
    removedBytes += statSync(full).size;
    rmSync(full, { force: true });
    removed += 1;
  } catch {
    // Already gone.
  }
});

console.log(
  `[desktop-deps] trimmed ${removed} files (${(removedBytes / 1024 / 1024).toFixed(0)}MB): ` +
  "type declarations, docs, source maps",
);
console.log("[desktop-deps] done");
