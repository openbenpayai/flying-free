// node-pty 1.1.0 ships macOS spawn-helper binaries without executable bits.
// Remove this workaround once the upstream package preserves those modes.
/* eslint-disable @typescript-eslint/no-require-imports */
const { chmodSync, statSync } = require("node:fs");
const { dirname, join } = require("node:path");

if (process.platform === "darwin") {
  const root = dirname(require.resolve("node-pty/package.json"));
  for (const directory of ["build/Release", "build/Debug", `prebuilds/darwin-${process.arch}`]) {
    const helper = join(root, directory, "spawn-helper");
    const stat = statSync(helper, { throwIfNoEntry: false });
    if (stat?.isFile() && (stat.mode & 0o111) !== 0o111) chmodSync(helper, stat.mode | 0o111);
  }
}

// Install the pi-ask-user extension globally, so its ask-user tool is available
// to every session after `npm install`. This is best-effort: a failed download
// or a missing global agent dir must never fail the whole install. Skip it when
// `pi list` already reports it, which keeps repeat installs cheap.
const { spawnSync } = require("node:child_process");

function installAskUserExtension() {
  let cli;
  try {
    cli = require.resolve("@earendil-works/pi-coding-agent/dist/bundle/cli.js");
  } catch {
    return; // pi is not installed (e.g. a partial/prod-only tree); nothing to do.
  }

  // `pi list` prints installed extension sources; skip when already present.
  try {
    const listed = spawnSync(process.execPath, [cli, "list"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30_000,
    });
    if ((listed.stdout ?? "").includes("pi-ask-user")) return;
  } catch {
    // Listing is an optimization only; fall through to install.
  }

  const result = spawnSync(
    process.execPath,
    [cli, "install", "npm:pi-ask-user"],
    { encoding: "utf8", stdio: "inherit", timeout: 180_000 },
  );
  if (result.error || result.status !== 0) {
    console.warn(
      "[flying-free] could not install the pi-ask-user extension (non-fatal). "
        + "Add it later with: pi install npm:pi-ask-user",
    );
  }
}

try {
  installAskUserExtension();
} catch (error) {
  console.warn(`[flying-free] pi-ask-user install skipped (non-fatal): ${String(error)}`);
}
