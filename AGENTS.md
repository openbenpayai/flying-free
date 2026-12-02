# flying-free - Development Notes

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit` · Lint: `npm run lint`

**Never run `next build` during dev**: it pollutes `.next/` and breaks `npm run dev`.

### Dev server troubleshooting

- First run `lsof -nP -iTCP:30141 -sTCP:LISTEN` and reuse a healthy flying-free process. A second `next dev` on another port is no workaround: both contend for `.next/dev/lock`.
- A browser-only `Module ... factory is not available` overlay usually means that tab has a stale Turbopack/HMR graph, not a broken server or source. Use the browser's explicit reload, then compare the server log and a direct HTTP/API request.
- Restart only when the failure reproduces from a fresh page and the server-side checks fail too: stop that exact dev process gracefully, move `.next` into a `mktemp -d` backup, restart with `npm run dev`.
- Never fall back to `next dev --webpack`: the dev graph can fail on `undici` imports such as `node:console`. Development uses Turbopack.
- `next dev` may append a generated `BEGIN:nextjs-agent-rules` block to `AGENTS.md`. It is tooling output: check `git status` and keep it out of unrelated commits.

### Upgrading pi

The published flying-free ships no lockfile, so its dependencies resolve afresh on install, and pi up to 1.2.0 linked its own packages with `^` ranges. Install every `@earendil-works/*` package the tree holds, the SDK's own dependencies included (`pi-codemode`, `pi-mcp`, `pi-telemetry`, …), with `npm install --save-exact`, so npm reuses those exact versions for the SDK's ranges. `lib/pi-packages.test.mjs` fails on any pi package that is not pinned that way.

---

## Architecture

- **Browsing** (read-only, no AgentSession): `GET /api/sessions` lists `~/.pi/agent/sessions/`; `GET /api/sessions/[id]` reads the `.jsonl` through SDK `SessionManager` helpers and `lib/session-reader.ts`, or an open wrapper's in-memory `SessionManager`. `GET /api/agent/running` snapshots the running ids.
- **Sending**: `POST /api/agent/[id]` → `startRpcSession()` (`lib/rpc-manager.ts`) creates the AgentSession in-process (`createAgentSessionFromServices()`); `session.send(cmd)` → `session.prompt()`.
- **Events**: `GET /api/agent/[id]/events` streams SSE `data: {...}` from `session.onEvent()`, fed by `session.subscribe()`.
- **Product scope**: a light web wrapper around pi, not an IDE or a platform of its own. Before adding a feature, weigh it against that scope; things pi itself should do, or that belong in a pi extension, are out of scope here.
- **Extension compatibility (principle)**: extensions written for the pi CLI must behave the same here. Fix display problems in the web client; never add flying-free-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`). pi's TUI (`node_modules/@earendil-works/pi-tui`) is the reference for what an extension asking for something means.

### Creative studio (`/studio`)

The studio is a project-scoped layer over the same session machinery, not a separate agent. A "project" is a folder `~/flying-free-<YYYYMMDD>-<HHmmss>-<rand>` (`POST /api/studio/cwd`); generated files live there, never in the repo.

- **Generation is two skills, not a service.** `skills/html-mode` turns a brief into a self-contained `index.html` (default path: `config.json` → the `config-to-html/` engine; hand-written only when the layout demands it). `skills/video-mode` reuses that page: `html-to-mp4/render.mjs` screenshots frames and has `ffmpeg` encode `index.mp4`, mixing in the page's declared music. `config-to-html/tts.mjs` makes narration across several TTS providers (MiniMax, DashScope, Volcengine, Tencent; picked by URL host).
- **The agent drives the pipeline; the studio UI mirrors it.** `studio/instructions` writes the mode's skill policy into a fresh project; `studio/workflow` reads/advances the staged pipeline; `studio/drafts` holds the multi-version comparison the agent writes for the user to pick; `studio/research` holds gathered facts; `studio/subagents` feeds the in-flight parallel-task strip.
- **Export is render-only, no LLM.** `POST /api/studio/export` starts an HTML → MP4 render; `GET /api/studio/export/[id]` streams its progress over SSE. `POST /api/studio/assets` saves attached images into `<cwd>/assets/`.
- **Settings live globally, not per project.** TTS and web-search keys are `~/.pi/agent/app-keys.json`, edited under Settings › Keys (`settings/keys`). Search speaks Bocha/Tavily/Serper by URL host (`lib/web-research-extension.ts`).

## UI Copy

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## Bug Fixes

Fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.

---

## API Routes

Each route's methods and parameters; code elsewhere is found by name (`ls lib components hooks`) and through the topic notes' file lists.

```
app/api/
  sessions/route.ts                GET list all sessions
  sessions/[id]/route.ts           GET/PATCH/DELETE a session
  sessions/[id]/context/route.ts   GET ?leafId=&tail=&before= a page of a leaf's context (tail defaults to 50; before pages upward; leafId defaults to pi's leaf, named in the reply)
  sessions/[id]/entries/[entryId]/thinking/route.ts        GET ?blockIndex= one thinking block's text
  sessions/[id]/entries/[entryId]/tool-result-image/route.ts GET ?blockIndex= one tool result's image bytes
  sessions/[id]/export/route.ts    GET exported HTML
  sessions/[id]/fork/route.ts      POST copy the session's current branch into a new session, { side: true } a side chat, or { cwd } a session whose folder is gone into that folder (never starts an AgentSession)
  sessions/delete/route.ts         POST { ids } delete sessions and their subagents (a project's Delete all sessions); running ones kept
  sessions/stats/route.ts          POST { ids } each session's tokens, cost, tool calls, active time (the agent switcher's rows)
  sessions/[id]/state/route.ts     GET live wrapper state while running
  sessions/ui-state/route.ts       GET/POST sidebar pins, archive, project order and names, read times (set, restore, pin-project, add-projects, move-project, rename-project, read)
  sessions/[id]/auto-name/route.ts POST generate a session title
  sessions/search/route.ts         GET session search
  agent/new/route.ts               POST { cwd, type: prompt|ensure_session (start only), message?, toolNames?, provider?, modelId?, thinkingLevel? }
  agent/[id]/route.ts              GET state (?systemPrompt=0: without the prompt) | POST any command
  agent/[id]/events/route.ts       GET SSE stream
  agent/[id]/lease/route.ts        POST reset the selected session's idle timer (with or without its stream; never starts one); reply: running, awaitingInput, subagentsActive
  agent/running/route.ts           GET running + awaiting-input session ids, sidebar pins/archive revision, the server's clock
  agent/debug/route.ts             GET ?session= the Debug panel's read-only snapshot: wrappers, streams, subagents, MCP, terminals, file watches
  agent/[id]/bash-output/route.ts    GET ?path= a bash output temp file this session references (inline size-limited; ?download=1 streams it)
  auth/api-key/[provider]/route.ts POST/DELETE stored provider API key
  auth/login/[provider]/route.ts   GET OAuth/device-code SSE | POST manual code
  auth/logout/[provider]/route.ts  POST OAuth logout
  auth/providers/route.ts          GET OAuth and API-key provider lists
  cwd/validate/route.ts            POST validate/select a cwd
  cwd/browse/route.ts              GET browse any readable directory for the cwd picker | POST create child directory
  default-cwd/route.ts             POST create ~/pi-cwd/YYYYMMDD (local date)
  home/route.ts                    GET user home directory
  open-in-explorer/route.ts        GET availability | POST open a cwd in the OS file manager (loopback only)
  files/[...path]/route.ts         GET ?type=list|read|download|meta|preview|watch | POST ?type=upload|upload-check|allow-link
  file-index/route.ts              GET file list for @-mentions
  git/status/route.ts              GET changed files for a cwd
  git/diff/route.ts                GET diff of one changed file
  worktrees/route.ts               GET/POST/DELETE git worktrees
  terminal/route.ts                POST create a terminal session
  terminal/[id]/route.ts           GET { id, cwd } (404 once closed; stream at [id]/events) | POST input/resize | DELETE kill
  terminal/[id]/events/route.ts    GET SSE stream of a terminal (Last-Event-ID / ?after= cursor)
  mcp/route.ts                     GET [?cwd=] Settings › MCP overview, files only | POST add/enable/disable/remove/undo/set-enabled/set-exposure/set-in-project/sign-out
  mcp/test/route.ts                POST { scope, name, cwd? } test one server once (entry read from its file)
  mcp/sign-in/route.ts             POST { scope, name, cwd? } start or join an OAuth sign-in
  mcp/sign-in/[flowId]/route.ts    GET flow state (polled) | POST { redirectUrl } | DELETE cancel
  project-trust/route.ts           GET trust status + project .pi/mcp.json servers (files only) | POST trust, rebuild the cwd's wrappers
  tools/settings/route.ts          GET/PUT defaultTools switches: PowerShell (Windows), Code mode automatic/always; codemode.mode, codemode.inlineBudget
  cache-miss-notices/route.ts      GET/PUT pi's global showCacheMissNotices (Settings › General)
  models/route.ts                  GET ?cwd= { models, modelList, defaultModel, … }
  models/enabled/route.ts          GET/PUT enabledModels switches
  models/default/route.ts          PUT default model / reasoning level for new sessions
  models/refresh/route.ts          POST fetch provider catalogs from pi.dev on demand
  models-config/route.ts           GET/PUT ~/.pi/agent/models.json
  models-config/catalog/route.ts   GET models.dev pricing presets
  models-config/discover/route.ts  POST fetch a configured provider's upstream model list
  models-config/test/route.ts      POST test a configured model/provider
  plugins/route.ts                 GET/POST package plugin management
  plugins/check/route.ts           POST check plugin package updates
  settings/keys/route.ts           GET masked standalone-tool keys (TTS / web search) | PUT save, "" clears, omitted kept
  skills/route.ts                  GET/PATCH loaded skills, disable-model-invocation
  skills/content/route.ts          GET one loaded skill's bounded Markdown source, or ?document= a Markdown file in its folder
  skills/check/route.ts            POST { cwd, package, scope } check one skill package for updates
  skills/update/route.ts           POST { cwd, package, scope } run npx to update a skill package
  skills/install/route.ts          POST install skills via npx skills add
  skills/search/route.ts           POST skills.sh search
  subagents/[id]/route.ts          GET one subagent run | POST steer/abort it
  subagents/profiles/route.ts      GET ?cwd= list profiles (global+builtins; project needs cwd) | PUT/PATCH/DELETE save/toggle/delete, global scope needs no cwd
  subagents/settings/route.ts      GET/PUT built-in subagent switch and maxConcurrent
  web-auth/route.ts                GET status | POST login | DELETE logout (browser password)
  provider-usage/query/route.ts    POST provider usage quotas
  push/config/route.ts             GET VAPID public key
  push/subscribe/route.ts          POST register a push subscription
  studio/cwd/route.ts              POST create a new project folder ~/flying-free-<stamp>-<rand>, return it
  studio/instructions/route.ts     POST { cwd, mode: html|video } write the studio skill/AGENTS policy into a project
  studio/assets/route.ts           POST save images attached to a studio prompt into <cwd>/assets/
  studio/drafts/route.ts           GET ?cwd= the multi-version comparison (204 when none) | POST { cwd, selected } record the chosen version
  studio/research/route.ts         GET ?cwd= collected research (204 when none) | PUT { cwd, research } the agent writes lanes/facts
  studio/workflow/route.ts         GET ?cwd= the project's workflow state | POST { cwd, stage?, completed?, artifacts?, choices? } advance/record the pipeline
  studio/subagents/route.ts        GET ?sessionId= the subagent runs in flight under a session (parallel-task strip)
  studio/export/route.ts           POST { cwd } start an HTML -> MP4 render (no LLM)
  studio/export/[id]/route.ts      GET SSE stream of a running export's progress
  app-update/route.ts              GET current vs latest published flying-free version
```
