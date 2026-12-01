import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const values = await jiti.import("./mcp-config-values.ts");
const transport = await jiti.import("./mcp-transport.ts");
const { configValueEnvVarNames, isCommandConfigValue } = await jiti.import("./mcp-import.ts");
const { loadPiSdkInternals } = await jiti.import("./pi-sdk-internals.ts");

const internals = await loadPiSdkInternals();
assert.equal(internals.ok, true, internals.reason);

test("the server uses the very same value walk and FLYING_FREE_PASSWORD rule", () => {
  assert.equal(transport.resolvedConfigValues, values.resolvedConfigValues);
  assert.equal(transport.findWebPasswordField, values.findWebPasswordField);
  assert.equal(transport.WEB_PASSWORD_VARIABLE, "FLYING_FREE_PASSWORD");
});

test("the browser's parsers find FLYING_FREE_PASSWORD where the SDK's do", () => {
  const browser = { isCommandConfigValue, getConfigValueEnvVarNames: configValueEnvVarNames };
  for (const config of [
    { command: "x", env: { A: "${FLYING_FREE_PASSWORD}" } },
    { command: "x", env: { A: "$flying_free_password" } },
    { command: "x", env: { A: "$$FLYING_FREE_PASSWORD" } },
    { command: "x", env: { A: "!echo $FLYING_FREE_PASSWORD" } },
    { url: "https://x.example/mcp", headers: { Authorization: "Bearer ${FLYING_FREE_PASSWORD}" } },
    { url: "https://x.example/mcp", oauth: { clientSecret: "${FLYING_FREE_PASSWORD}" } },
    { url: "https://x.example/mcp", env: { A: "${FLYING_FREE_PASSWORD}" } },
    { command: "x", headers: { A: "${FLYING_FREE_PASSWORD}" } },
  ]) {
    assert.deepEqual(values.findWebPasswordField(config, browser), values.findWebPasswordField(config, internals), JSON.stringify(config));
  }
});
