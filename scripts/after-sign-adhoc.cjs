#!/usr/bin/env node
// electron-builder afterSign hook: ad-hoc sign the macOS bundle.
//
// Why this exists: electron-builder's `mac.identity: null` does NOT re-sign the
// bundle — it leaves Electron's own "linker-signed" ad-hoc signature in place.
// That signature has `Sealed Resources=none` and does not cover our
// extraResources (node-pty's spawn-helper / pty.node), so the bundle is not
// internally consistent and `codesign --verify --deep --strict` fails with
// "code has no resources but signature indicates they must be present".
// On Apple Silicon the kernel validates every arm64 Mach-O on launch, so an
// inconsistent bundle can be SIGKILLed even though it was "signed".
//
// This hook forces a real deep ad-hoc signature (`codesign --sign -`) with
// hardened runtime and our entitlements, which:
//   * covers Resources (Sealed Resources present, verify --deep passes),
//   * signs spawn-helper / pty.node / every nested helper,
//   * applies electron/entitlements.mac.plist (allow-jit, disable-library-
//     validation, dyld env vars, network) so Electron + node-pty keep working.
//
// It is a no-op when a real Developer ID signature was applied (CSC_LINK set):
// in that case electron-builder has already signed + notarized and overriding
// it with ad-hoc would break notarization.
//
// Usage: referenced from package.json `build.afterSign`.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** Collect Mach-O executables / bundles under a directory (spawn-helper, *.node). */
function nativeBinaries(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && (entry.name.endsWith(".node") || entry.name === "spawn-helper")) {
        // Only sign real Mach-O files; skip stray text files with the same name.
        try {
          const head = Buffer.alloc(4);
          const fd = fs.openSync(full, "r");
          fs.readSync(fd, head, 0, 4, 0);
          fs.closeSync(fd);
          const magic = head.readUInt32BE(0);
          // Mach-O magics: 0xcafebabe / 0xfeedface / 0xfeedfacf / 0xcefaedfe / 0xcffaedfe
          if ([0xcafebabe, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) {
            found.push(full);
          }
        } catch {
          // Unreadable: skip.
        }
      }
    }
  };
  walk(root);
  return found;
}

exports.default = async function afterSign(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  if (electronPlatformName !== "darwin") return;

  // A real certificate was supplied: keep electron-builder's signature.
  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    console.log("[after-sign] Developer ID signing in use; skipping ad-hoc re-sign");
    return;
  }

  const appName = packager.appInfo.productFilename; // e.g. "flying-free"
  const appPath = path.join(appOutDir, `${appName}.app`);
  const entitlements = path.join(packager.projectDir, "electron", "entitlements.mac.plist");

  console.log(`[after-sign] ad-hoc deep-signing ${appPath}`);

  // extraResources (node-pty's spawn-helper / *.node) live under Resources/app.
  // `codesign --deep` only *adopts* an existing signature on these rather than
  // re-signing them with our flags, so sign them explicitly first, then deep-
  // sign the whole bundle to seal Resources over the result.
  const resourcesNative = nativeBinaries(path.join(appPath, "Contents"));
  for (const bin of resourcesNative) {
    execFileSync("codesign", ["--force", "--sign", "-", "--options", "runtime", bin], {
      stdio: "inherit",
    });
  }
  if (resourcesNative.length > 0) {
    console.log(`[after-sign] re-signed ${resourcesNative.length} native binaries`);
  }

  execFileSync(
    "codesign",
    [
      "--force",
      "--deep",
      "--sign", "-",
      "--options", "runtime",
      "--entitlements", entitlements,
      appPath,
    ],
    { stdio: "inherit" },
  );

  // Fail the build now if the signature is not internally consistent, rather
  // than shipping a bundle that could be SIGKILLed on another Mac.
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath], {
    stdio: "inherit",
  });
  console.log("[after-sign] ad-hoc signature verified");
};
