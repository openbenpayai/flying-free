import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxProvider, fauxAssistantMessage, fauxText, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// Each extension adds a tool, a prompt marker from a handler and a provider, so a test can
// see whether the child bound any part of it.
function extensionSource(name) {
  return `export default function (pi) {
  pi.registerTool({ name: "${name}_tool", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "${name}" }] }) });
  pi.on("before_agent_start", (event) => ({ systemPrompt: event.systemPrompt + "\\n${name.toUpperCase()}_HANDLER" }));
  pi.registerProvider("${name}-provider", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: "openai-completions",
    models: [{ id: "${name}-model", name: "${name}", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }] });
}
`;
}

for (const [label, extensionsLine, beta] of [["a list", "extensions: [alpha]", false], ["no list", "extensions: true", true]]) {
  test(`fresh child, reload, live resume and RPC reopen keep ${label} of extensions`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "subagent-extension-scope-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const previousDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    t.after(() => { if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousDir; });
    await mkdir(join(dir, "extensions"), { recursive: true });
    await writeFile(join(dir, "extensions", "alpha.ts"), extensionSource("alpha"));
    await writeFile(join(dir, "extensions", "beta.ts"), extensionSource("beta"));
    await mkdir(join(dir, ".pi", "agents"), { recursive: true });
    await writeFile(join(dir, ".pi", "agents", "scoped.md"), `---\ndescription: Scoped\ntools: read\ncodemode: on\n${extensionsLine}\n---\nCHILD_PROFILE\n`);

    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerNativeProvider(faux.provider);
    const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime, settingsManager: SettingsManager.inMemory(),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true } });
    const { session: parentSession } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(dir), model: faux.getModel("faux-model") });
    t.after(() => parentSession.dispose());

    const jiti = createJiti(import.meta.url);
    const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
    const { readSubagentSessionResources } = await jiti.import("./subagents.ts");
    const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
    const parentId = parentSession.sessionId;
    const wrappers = new Map();
    const parent = { inner: parentSession, cwd: dir, sessionFile: join(dir, "parent.jsonl"), isAlive: () => true, isRunning: () => false };
    let child;
    const controller = createSubagentController({
      getSession: (id) => id === parentId ? parent : wrappers.get(id),
      registerSession(inner, options) {
        child = new AgentSessionWrapper(inner, options);
        child.start(); child.beginExtensionBinding(); wrappers.set(inner.sessionId, child);
      },
      reopenSession: async () => { throw new Error("unused"); }, resolveSessionPath: async () => child.sessionFile,
      invalidateSessionList() {}, isBuiltInSubagentsEnabled: () => true,
    });
    let input;
    const respond = () => faux.setResponses([(context) => {
      input = getCurrentSystemPrompt(context.messages);
      return fauxAssistantMessage([fauxText("completed")]);
    }]);
    const assertScope = (session, runtime) => {
      assert.ok(input.includes("ALPHA_HANDLER"));
      assert.equal(input.includes("BETA_HANDLER"), beta);
      const tools = session.getAllTools().map((tool) => tool.name);
      assert.ok(tools.includes("alpha_tool"));
      assert.equal(tools.includes("beta_tool"), beta);
      assert.ok(session.getActiveToolNames().includes("alpha_tool"));
      assert.ok(runtime.getProvider("alpha-provider"));
      assert.equal(Boolean(runtime.getProvider("beta-provider")), beta);
    };

    respond();
    const execution = await controller.extensionRuntime.start({ parentContext: parentSession, parentToolCallId: "start", profile: "scoped", task: "work", description: "work" });
    t.after(async () => { if (child?.isAlive()) await child.shutdown(); });
    assert.equal((await execution.completion).status, "completed");
    // The child shares the parent's model runtime.
    assertScope(child.inner, modelRuntime);
    assert.ok(child.inner.getActiveToolNames().includes("codemode"));
    assert.deepEqual(readSubagentSessionResources(child.inner.sessionManager.getEntries()).extensions, beta ? undefined : ["alpha"]);

    // The SDK runs the override again on reload.
    await child.send({ type: "reload" });
    respond();
    const resumed = await controller.extensionRuntime.resume({ parentContext: parentSession, parentToolCallId: "resume", sessionId: child.inner.sessionId, task: "again", description: "again" });
    assert.equal((await resumed.completion).status, "completed");
    assertScope(child.inner, modelRuntime);
    assert.ok(child.inner.getActiveToolNames().includes("codemode"));

    // Reopening rebuilds the scope from the snapshot. Only provider construction is replaced.
    const id = child.inner.sessionId, file = child.sessionFile;
    await child.shutdown();
    const originalCreate = ModelRuntime.create;
    let reopenedRuntime;
    ModelRuntime.create = async (...args) => {
      reopenedRuntime = await originalCreate.apply(ModelRuntime, args);
      reopenedRuntime.registerNativeProvider(faux.provider);
      return reopenedRuntime;
    };
    t.after(() => { ModelRuntime.create = originalCreate; });
    child = (await startRpcSession(id, file)).session;
    await child.waitUntilReady();
    respond();
    await child.inner.prompt("reopened");
    assertScope(child.inner, reopenedRuntime);
    assert.ok(child.inner.getActiveToolNames().includes("codemode"));
  });
}

// A studio project's own session gets read-only web research (web_search / web_fetch)
// from rpc-manager. A delegated research child must get the same tools — the studio
// instructions tell it to use web_search, and without them it falls back to curl.
for (const [label, isStudio, expectWeb] of [["studio project", true, true], ["plain project", false, false]]) {
  test(`a ${label} research child ${expectWeb ? "gets" : "does not get"} web_search / web_fetch`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "subagent-studio-research-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const previousDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    t.after(() => { if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousDir; });
    // The studio marker (`.pi/studio-project.json`) is what studioProjectDisablesSkills keys on.
    if (isStudio) {
      await mkdir(join(dir, ".pi"), { recursive: true });
      await writeFile(join(dir, ".pi", "studio-project.json"), JSON.stringify({ mode: "html" }));
    }
    await mkdir(join(dir, ".pi", "agents"), { recursive: true });
    await writeFile(join(dir, ".pi", "agents", "researcher.md"), `---\ndescription: Researcher\ntools: read\n---\nRESEARCHER_PROFILE\n`);

    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerNativeProvider(faux.provider);
    const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime, settingsManager: SettingsManager.inMemory(),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true } });
    const { session: parentSession } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(dir), model: faux.getModel("faux-model") });
    t.after(() => parentSession.dispose());

    const jiti = createJiti(import.meta.url);
    const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
    const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
    const parentId = parentSession.sessionId;
    const wrappers = new Map();
    const parent = { inner: parentSession, cwd: dir, sessionFile: join(dir, "parent.jsonl"), isAlive: () => true, isRunning: () => false };
    let child;
    const controller = createSubagentController({
      getSession: (id) => id === parentId ? parent : wrappers.get(id),
      registerSession(inner, options) {
        child = new AgentSessionWrapper(inner, options);
        child.start(); child.beginExtensionBinding(); wrappers.set(inner.sessionId, child);
      },
      reopenSession: async () => { throw new Error("unused"); }, resolveSessionPath: async () => child.sessionFile,
      invalidateSessionList() {}, isBuiltInSubagentsEnabled: () => true,
    });

    faux.setResponses([() => fauxAssistantMessage([fauxText("completed")])]);
    const execution = await controller.extensionRuntime.start({ parentContext: parentSession, parentToolCallId: "start", profile: "researcher", task: "research", description: "research" });
    t.after(async () => { if (child?.isAlive()) await child.shutdown(); });
    assert.equal((await execution.completion).status, "completed");

    const registered = child.inner.getAllTools().map((tool) => tool.name);
    const active = child.inner.getActiveToolNames();
    assert.equal(registered.includes("web_search"), expectWeb, "web_search registered");
    assert.equal(registered.includes("web_fetch"), expectWeb, "web_fetch registered");
    assert.equal(active.includes("web_search"), expectWeb, "web_search active");
    assert.equal(active.includes("web_fetch"), expectWeb, "web_fetch active");

    // A studio research child's snapshot records the web tools; reopening it through
    // the RPC path (rpc-manager's subagentResources branch) must keep them usable.
    if (expectWeb) {
      const { startRpcSession } = await jiti.import("./rpc-manager.ts");
      const id = child.inner.sessionId, file = child.sessionFile;
      await child.shutdown();
      child = (await startRpcSession(id, file)).session;
      await child.waitUntilReady();
      const reopenedActive = child.inner.getActiveToolNames();
      assert.ok(reopenedActive.includes("web_search"), "web_search active after RPC reopen");
      assert.ok(reopenedActive.includes("web_fetch"), "web_fetch active after RPC reopen");
    }
  });
}
