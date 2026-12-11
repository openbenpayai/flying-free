#!/usr/bin/env node
// electron-builder afterSign hook: ad-hoc sign the macOS bundle.
//
// Why this exists: electron-builder's `mac.identity: null` does NOT re-sign the
// bundle — it leaves Electron's own "linker-signed" ad-hoc signature in place.
// That signature has `Sealed Resources=none` and does not cover the files we
// add (src/, web/dist/, node_modules/), so the bundle is not internally
// consistent and `codesign --verify --deep --strict` fails with "code has no
// resources but signature indicates they must be present". On Apple Silicon the
// kernel validates every arm64 Mach-O on launch, so an inconsistent bundle can
// be SIGKILLed even though it was "signed".
//
// This hook forces a real deep ad-hoc signature (`codesign --sign -`) with
// hardened runtime and our entitlements, which:
//   * covers Resources (Sealed Resources present, verify --deep passes),
//   * signs every nested helper,
//   * applies electron/entitlements.mac.plist (allow-jit, dyld env vars,
//     network) so Electron and the spawned server keep working.
//
// It is a no-op when a real Developer ID signature was applied (CSC_LINK set):
// in that case electron-builder has already signed + notarized and overriding
// it with ad-hoc would break notarization.
//
// Usage: referenced from package.json `build.afterSign`.

const { execFileSync } = require("node:child_process");
const path = require("node:path");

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
