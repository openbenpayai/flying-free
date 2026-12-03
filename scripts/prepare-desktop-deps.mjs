#!/usr/bin/env node
// Prepares a production-only node_modules for the desktop bundle.
//
// The dev tree holds electron, electron-builder, playwright and every test tool
// (~1.3GB). The packaged app only needs the runtime dependencies, so this
// installs them into build-desktop/node_modules with `npm ci --omit=dev`, which
// electron-builder then copies into the app's resources.
//
// Usage: node scripts/prepare-desktop-deps.mjs

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
pkg.scripts = { postinstall: pkg.scripts?.postinstall ?? "" };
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

// node-pty ships N-API prebuilds for every platform; its install script is
// skipped above (--ignore-scripts), so the platform's binary is already in
// prebuilds/. Its macOS spawn-helper needs the executable bit, which the skipped
// postinstall (bin/prepare-terminal.js) would otherwise set.
const ptyPrebuild = join(outModules, "node-pty", "prebuilds", `${process.platform}-${process.arch}`, "pty.node");
if (!existsSync(ptyPrebuild)) {
  console.warn("[desktop-deps] node-pty prebuild not found for", process.platform, process.arch);
}
if (process.platform === "darwin") {
  for (const dir of ["build/Release", "build/Debug", `prebuilds/darwin-${process.arch}`]) {
    const helper = join(outModules, "node-pty", dir, "spawn-helper");
    try {
      const stat = statSync(helper);
      if ((stat.mode & 0o111) !== 0o111) chmodSync(helper, stat.mode | 0o111);
    } catch {
      // No spawn-helper in this layout.
    }
  }
}

// Trim what the running app never reads, to keep the installer small:
//   - other platforms' node-pty prebuilds (win32 alone is ~23MB),
//   - type declarations, Markdown docs and source maps.
function dirSize(dir) {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) total += dirSize(full);
      else if (entry.isFile()) total += statSync(full).size;
    }
  } catch {
    // Unreadable subtree: count nothing.
  }
  return total;
}

function walk(dir, onFile) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, onFile);
    else if (entry.isFile()) onFile(full, entry.name);
  }
}

const keepPtyPrefix = `${process.platform}-${process.arch}`;
let removed = 0;
let removedBytes = 0;

const ptyPrebuildsDir = join(outModules, "node-pty", "prebuilds");
if (existsSync(ptyPrebuildsDir)) {
  for (const entry of readdirSync(ptyPrebuildsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keepPtyPrefix) continue;
    const target = join(ptyPrebuildsDir, entry.name);
    removedBytes += dirSize(target);
    rmSync(target, { recursive: true, force: true });
    removed += 1;
  }
}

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
  "other-platform prebuilds, type declarations, docs, source maps",
);
console.log("[desktop-deps] done");
