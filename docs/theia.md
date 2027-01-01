# Flaxia Theia

- Status: foundation B implemented (2026-12-27): foundation A (`/theia` route, Alpine runtime/terminal/display, R2 range proxy, nav/i18n/headers/design wiring, harness core and Dev run-command console) plus Vault-backed BYOK credentials (`theia_provider_credential`), ticket-cached wisp-worker model client (`/llm/<provider>`), event-sourced in-browser agent loop with tool events/receipts (Alpine guest tools auto-approved inside the VM without a host prompt), and the Theia Agent UI/model-connection panel. UX refactor: `/theia` is chat-only (terminal/display/log/plugins/dev-console panels removed), model connections and OS settings moved to Settings > Theia, and the workspace auto-loads on opening `/theia` by default. Chat composer model picker (`/models` catalog via the forwarder, per-credential persistence) and agent presets (built-in Standard/Plan/Chat plus custom presets in Settings > Theia) are implemented; the Alpine image is built from the pinned unkernel tag's bundled kernel and published to `flaxia-content` at `theia/alpine.erofs`. The `/theia` UI is now a calm Muse-inspired minimal chat shell (round header controls, centered avatar, soft grey/blue bubbles, a collapsible thinking timeline, pill composer with plus options tray, icon-only top tab pill), and Settings > Theia connection setup picks the default model from the provider's fetched `/models` list instead of a text input. Memory manager (`theia_memory` vault items with bounded fail-soft prompt injection) and event-sourced conversation compaction (`compaction/summary` with budget-triggered summarization) are implemented. OpenUI generative UI (Phase 2) is implemented: pinned `@openuidev/lang-core@1.1.1` + `zod@4.6.6`, a tight Flaxia component/function/action library and versioned prompt (`src/lib/theia/openui/`), fenced/bare `openui-lang` detection, the built-in **Interactive** preset especially (`ui: true`, also available as an alias; OpenUI prompt delivery applies to all presets unless `ui: false`), the `ui` plugin manifest, and a lazy-loaded Svelte 5 renderer/runtime for the 17-component subset (including `HtmlView`) with safe actions, fallback, and always-visible sandboxed HTML previews for raw/fenced HTML (`TheiaHtmlPreview.svelte`, ZIP-equivalent sandbox, no `allow-same-origin`). Next: Mail/Search/Video/routines.
- Page: `/theia`
- Scope: an in-browser Alpine Linux agent workspace that replaces Flaxia Computers.
- Reference analysis: `docs/theia-references.md` (DeepSeek Harness, OpenMuse/OpenFuse, OpenBot, open-intelligent-ui)

> Naming note: Flaxia already has a separate product named Theia
> (`TeamFlaxia/theia`, the Crowd-backed diffusion language-model chat service).
> This document describes an independent workspace feature. In code and docs where
> ambiguity matters, call it **Theia Workspace**; it shares no runtime or data with
> `TeamFlaxia/theia`.

## 1. Goals

- Give each Flaxia account a browser-accessible **Alpine Linux** environment
  (`Alpine 3.24.4 aarch64`, via unkernel) on `/theia`.
- Make it an **agent workspace** in the spirit of DeepSeek Harness,
  OpenMuse/OpenFuse, and OpenBot:
  - everything is a plugin (models, tools, skills, panels, commands, sessions,
    subagents);
  - the user can watch the agent work and take over at any time;
  - the agent works inside the user's own computer (Alpine guest + files +
    terminal + browser), not just a chat box.
- Ship the core work surfaces as plugins:
  - **Dev**: shell, file editor, preview/run, package installs;
  - **Flaxia Mail**: the existing mail UI embedded, plus consent-gated agent tools;
  - **Search**: Flaxia content search + web search.
- Remove Flaxia Computers (Debian 13 + wland desktop + XP shell) completely and
  reuse its useful plumbing (R2 range serving, kwsparse disks, terminal/vsock
  integration) rather than its UI.

### Non-goals / deferred

- **Video creation**: only reserve a plugin slot for now. When implemented, reuse
  the existing client-side ffmpeg.wasm editor (`src/lib/editor/*`) rather than
  building a new transcoder.
- Wayland desktop (`wland`) and desktop-app catalog: dropped with Computers.
- Disk snapshots/rewind, cross-device VM sync, SharedWorker multi-tab sharing:
  later.
- The existing `TeamFlaxia/theia` chat service is not changed by this work.

## 2. Runtime

- Built on the unkernel SDK already pinned in `package.json`
  (`github:TeamFlaxia/unkernel#v0.3.0-261208-5116922`). The pinned tag already
  contains `guest/distro/alpine/` and the Wisp v1 client (`js/core/net-wisp.ts`).
- Required browser capabilities: `checkSupport()` must pass (WebAssembly, BigInt,
  JSPI) and the page needs cross-origin isolation for SharedArrayBuffer. Apply
  COOP/COEP/CORP **only to `/theia` and `/theia/*`** (same route-scoped approach
  the former `/computers` used in `_headers`, `src/hooks.server.ts`, and
  `vite.config.ts`), so third-party media/iframes elsewhere are unaffected.
- CSP: SvelteKit emits hash-mode CSP for its own scripts; the SSR hook adds a
  fresh per-response `'nonce-…'` to `script-src` on HTML pages (HTML is
  `no-store`), which Cloudflare copies onto its edge-injected JavaScript
  Detections script (`__CF$cv$params`, dynamic body hash). This removes the
  console CSP error without adding `'unsafe-inline'`.
- Kernel start: `createKernel({ distro, net, mounts, worker: true, cpus, ... })`.
  The browser must self-host the distro image; GitHub release assets are not
  CORS-fetchable.
- The chat-centered workspace boots **headless**: no guest framebuffer,
  virtio-gpu, WebGL or Vulkan devices are attached, so the page creates no
  WebGL context (no `WebGL context was lost` probe/drop) and does not contend
  with the browser's GPU processes. Guest memory is 1024 MiB (`THEIA_MEMORY_MIB`)
  and the kernel runs in a worker with `shm` + Wisp networking; shell commands
  still use vsock/kwshm.
- The global Crowd browser node (multi-gigabyte WASM memory probe + workers)
  is skipped when `/theia` is loaded directly and paused while `/theia` is
  mounted via SPA navigation (restarted on leave if it was running), so it
  cannot compete with the Alpine kernel or spam worker errors on the isolated
  page.
- Distro image: build `alpine.erofs` with unkernel's Alpine distro build
  (`guest/build.sh distro alpine`, wrapped by `packages/flaxia-theia/image/build.sh`
  and kept in step with the pinned unkernel ref). Publish it to R2 bucket
  `flaxia-content` under a `theia/` prefix and serve it via a Range-capable
  endpoint (e.g. `/theia/alpine.erofs`, adapting the former
  `src/routes/computers/debian.erofs/+server.ts` proxy pattern).
- Guest integration:
  - files/workspace: 9p over vsock (`vm.mount()`, `MemoryFs`/custom `Fs`);
  - terminal/processes: vsock pty and `execSubprocess`/`vm.connect()`;
  - file/command bridge for the agent: fixed JSON payloads over the guest
    bridge (workspace-only, symlink refusal, atomic replace, bounded bytes and
    entry counts) rather than shell-stitched file access;
  - networking: Wisp v1 through `wss://wisp.flaxia.app/` (see `docs/wisp.md`).
    The runtime requests a session ticket (TTL 43200 s / 12 h, covering the
    whole workspace because the guest reconnects with the same ticket-bearing
    URL) from `POST /api/theia/wisp-ticket` at boot, retrying transient failures
    (up to 3 attempts with `Retry-After` or exponential backoff), and appends
    `?ticket=…` to each Wisp server URL (browsers cannot add custom headers to
    WebSocket upgrades). If ticket resolution still fails, it logs and surfaces
    a user notice (`Wisp ticket unavailable…`) and boots with the bare server
    URLs. The Wisp proxy and LLM forwarder origin allowlist includes the native
    app WebView origins (`tauri://localhost`, `http://tauri.localhost`,
    `https://tauri.localhost`, `https://localhost`, `capacitor://localhost`;
    see `docs/wisp.md` §4), so Tauri and Capacitor builds pass the `Origin`
    checks.
    UDP streams are unavailable on Cloudflare Workers and are refused by the
    proxy; no Wisp DNS (the guest uses the 198.18.0.0/15 placeholder range and
    the proxy resolves hostnames).
- Persistence:
  - account-scoped Alpine data disk stored in R2, with an OPFS local cache for
    speed (reuse the kwsparse/disk approach from the retired Computers feature);
  - disk reset / versioning is user-visible;
  - session history and plugin state for the MVP live client-side (IndexedDB,
    scoped to the user id) behind a session-store plugin. Chat threads sync
    across devices as client-encrypted blobs in D1 `theia_sessions` (see
    §10); plugin state sync is later.
- Native app path: in Tauri, Theia runs a native kernel host process when the
  bundled Node 26 runtime and `packages/flaxia-theia/host/unkernel-host.mjs`
  are staged by `npm run build:desktop` (Node >= 26 verified at staging time,
  no `PATH` fallback), through the native compute bridge
  (`src/lib/theia/native-host.ts`, `docs/native-compute.md`). Its data disk is
  a sparse native file created from the kernel's bundled template, the distro
  image is downloaded and cached from the HTTPS image route, and the guest stays
  headless. The Wisp ticket is requested before boot (with the same retries
  and failure notice) and appended to the Wisp server URLs. The native host
  does not depend on the WebView path's COOP/COEP
  or JSPI requirements. The WebView path remains for browsers and when no native
  host is available; Capacitor needs a future plugin
  (`window.Capacitor.Plugins.FlaxiaCompute`) and otherwise falls back/reports
  unsupported.

## 3. UI

- Route: `src/routes/theia/+page.svelte`, auth-gated like other private pages,
  listed in `PRIVATE_ROUTE_IDS`, added to `src/lib/router.ts` (`RouteView`),
  `src/lib/page-title.ts`, command palette, and locales.
- Current UI is a **calm, Muse-inspired, minimal chat shell**: a compact top
  header (round home button, small centered rounded avatar + `Theia` name with
  a live status dot, right `Settings` pill), an icon-only **top pill tab bar**
  switching `Chat / Activity / Goals / Apps` (Flaxia's global bottom nav
  remains on mobile; tabs are never at the bottom), and soft rounded grey
  bubbles/cards on a clean canvas with no heavy borders or uppercase labels.
  Chat is the default tab and every tab panel stays mounted while hidden so the
  session, approvals and live events survive tab switches. Terminal, display,
  log, plugins and dev-console panels remain removed from the page; shell tools
  stay available to the agent through `run_command`.
- **Chat** keeps Vault credential selection and model gating; the transcript
  uses soft rounded assistant bubbles, light-blue user bubbles, a single
  collapsible thinking timeline with concise tool/step labels and a pill composer (plus button
  opens the options tray with the model/preset pickers, circular send/stop
  button, `Message` placeholder), preserving abort, approvals, streaming and
  model-error handling. Assistant and live messages that contain ChatML markers
  (`<|im_start|>role … <|im_end|>`) render as calm role-labelled escaped blocks
  with the raw tokens hidden and streaming-incomplete turns supported; plain
  assistant text without markers renders safe Markdown (headings, paragraphs
  and single-newline breaks, emphasis/strikethrough, inline and fenced/indented
  code, blockquotes, nested ordered/unordered lists, rules, links and tables)
  through the pure AST parser `src/lib/theia/markdown.ts` and
  `TheiaMarkdown.svelte`: block HTML becomes an always-visible sandboxed
  `TheiaHtmlPreview` iframe (byte-size cap fallback to escaped text) and
  fenced `html`/`htm` code blocks render through the same preview, while inline
  HTML stays escaped text and links are restricted to
  `http:`/`https:`/`mailto:`; user messages stay plain text. Assistant rows
  have no left avatar; while a turn is generating, a transparent Frost Cloud
  (`background={false}`) shows as a compact tail at the end of the live
  assistant bubble (or below the thinking timeline before text arrives). The
  options tray has
  pill **model** and **agent preset** pickers:
  - the model picker fetches the active connection's provider model list
    through the Wisp forwarder (`/models` family: OpenCode Go
    `openai/v1/models`, CommandCode/OpenRouter/BYOM `models`), supports
    case-insensitive search when the catalog is large, shows loading/error/empty
    states with retry, and persists the selected model per credential
    (`flaxia_theia_model_selection`). Catalog failures never block sending with
    the saved/default model; the selection applies to the next request.
  - the agent preset picker switches per-session presets (`flaxia_theia_active_preset`):
    built-in **Standard** (persona + `run_command`, max 8 steps), **Plan** and
    **Chat** (no workspace tools, 1 step), plus account-scoped custom presets
    stored locally in `localStorage` (`flaxia_theia_presets:<userId>`). A preset
    sets the system prompt, tool allowlist (tools outside the allowlist are
    refused and reported back to the model), default model and max steps.
    Built-in and custom presets receive the OpenUI system prompt by default
    (`ui: true`; custom presets normalize `ui` to true unless explicitly
    false), and the **Interactive** preset remains available as a UI-focused
    alias. Custom presets are created/edited/deleted in Settings > Theia.
  - a "plan this goal" request from Goals switches to Chat with a prefilled
    prompt (not auto-sent).
- **Activity** renders a compact timeline from the session event log (turn
  start/end incl. aborted/max-steps/error, user/assistant turns, paired tool
  call/result cards with ok/error pills, approval asked/decided decisions and
  receipts) with running/error/approval count pills and an empty-state CTA to
  Chat.
- **Goals** stores account-scoped longer-term goals locally in `localStorage`
  (`flaxia_theia_goals:<userId>`) for now — no backend yet; active/completed
  groups, complete/reopen/delete, and "Ask Theia to plan".
- **Apps** shows honest connections/capabilities: Alpine computer phase with the
  auto-load setting and Settings deep link, the active model connection
  (provider + default model, never the key), the built-in plugin manifests
  (`Dev` active, Mail/Search/Video planned) and an encrypted Memory manager
  (vault item kind `theia_memory`: list/add/edit/pin/forget with a locked-vault
  hint and Settings deep link).
- Model tokens/model connections, agent presets and OS (Alpine workspace)
  settings live in **Settings > Theia** (signed-in, preferences group; deep
  link `/settings?category=theia`): Personal Vault unlock, encrypted BYOK
  connections and active-connection selection, built-in/custom agent presets,
  the auto-load toggle, and workspace disk info/reset. When saving a connection,
  the default model is selected from the provider's fetched `/models` list
  through `TheiaModelPicker` (no manual model-id text input); models load on
  open and can be refreshed/searched in the picker.
- The Alpine workspace **auto-loads on opening `/theia` by default**; the
  toggle in Settings > Theia turns it off.
- Hidden behind the experimental-features flag at first
  (`src/lib/nav-items.ts`, `src/lib/settings.ts`).
- Future full workspace layout (not the current chat-centered shell):
  agent/session rail on the left, Alpine work surface in the centre (terminal,
  file editor, preview/browser), tools/artifacts/mail/search panels on the
  right. Use `flaxia-render` + `src/lib/layout/` boxes and the Flaxia design
  language (`@flaxia/design-language`). `src/lib/svelte/theia` is already in
  `design.config.json` scan lists so `npm run check:design` covers it. Do not
  revive the XP skin.
- The workspace must be embeddable in the 3-column shell without breaking the
  route-scoped isolation rules.

### Generative UI (OpenUI Lang subset)

- **Status: Phase 2 implemented (2026-12-29).** Pinned
  `@openuidev/lang-core@1.1.1` (MIT) plus explicit `zod@4.6.6`. The package
  ships a `postinstall.cjs` telemetry hook; install flows skip lifecycle
  scripts (`npm install --ignore-scripts` / `npm ci --ignore-scripts` as used
  by `npm run setup`, CI and deploy/release workflows), and manual installs can
  pass `--ignore-scripts` or set `OPENUI_TELEMETRY_DISABLED=1` /
  `DO_NOT_TRACK=1`. Vite puts `@openuidev/lang-core` in its own
  `openui` chunk. Pure modules in `src/lib/theia/openui/`: `manifest.ts`
  (string lists only, no lang-core), `library.ts` (memoized Flaxia library
  `flaxia-openui-1`, root `Card`, JSON Schema/spec exports), `prompt.ts`
  (`flaxia-openui-1` system prompt via `generateSystemPrompt`, inline mode,
  bindings, builtin functions, bounded <= 16k chars), `detect.ts`
  (`splitOpenUiSegments` / `hasOpenUiProgram` / `openUiRenderDecision` /
  `shouldRenderOpenUiSegment` for fenced `openui-lang`, tildes,
  streaming-unclosed fences and bare `root = Card(...)` responses; openui
  segments carry `closed` and `fenced`), and
  `runtime.ts` (lazy-loaded pure session: streaming parser, store
  initialization from `stateDeclarations`, evaluated tree with reactive
  `StateField` bindings, bounded errors, no throws on malformed/partial input,
  and safe action processing). The built-in **Interactive** preset (`ui: true`,
  `run_command` + `spawn_subagent`, max 8 steps) and every other built-in/custom
  preset unless `ui: false` dynamically import the prompt in
  `TheiaAgentChat.svelte` and pass `uiPrompt` to the agent, which appends it
  (truncated to 20k chars) after memories; `agent.ts` never statically imports
  lang-core/zod. The default Standard prompt also mentions the OpenUI fence so
  models know interactive cards are available. The `ui` plugin manifest
  publishes the component/function/action lists.
- **Renderer (Svelte 5):** flat components in `src/lib/svelte/theia/`:
  `TheiaOpenUiMessage.svelte` lazily imports `runtime.ts` in an effect (so
  Standard chat never loads lang-core) and recursively renders the 17-component
  subset with design-token CSS; `TheiaMessageContent.svelte` splits fenced or
  bare programs via `splitOpenUiSegments` and gates each openui segment with
  `openUiRenderDecision`, and `TheiaChatTranscript.svelte` renders assistant
  history and live streaming bubbles through it while keeping safe Markdown
  (`TheiaMarkdown.svelte` over `src/lib/theia/markdown.ts`) and ChatML block
  rendering for text segments. Raw HTML blocks and fenced `html`/`htm` code
  blocks render through the always-visible `TheiaHtmlPreview.svelte` iframe
  (Blob URL, `sandbox="allow-scripts allow-pointer-lock allow-forms
  allow-popups"` equivalent to Flaxia ZIP games, never `allow-same-origin`;
  `referrerpolicy="no-referrer"`, `allow="fullscreen"`), as does the OpenUI
  `HtmlView` component; inline HTML stays escaped text. Content over the 512 KiB
  preview cap (or empty HTML previews) falls back to escaped `<pre>` text
  (`src/lib/theia/html-preview.ts`). Non-SSE model responses whose body looks
  like SSE are sniffed and streamed incrementally too. Fenced ```openui-lang
  regions are hidden while
  their fence is still open (no raw source, partial widget or loading box) and
  render as the widget with `streaming={false}` once the closing fence arrives;
  bare `root = ...` programs stay hidden during streaming and render when the
  turn completes. A turn that ends with an unclosed fence shows escaped
  `<pre class="theia-openui-fallback">` source instead of a partial interactive
  render; malformed programs or runtime load failures also fall back to escaped
  source (the runtime/renderer still support closed-fence partial trees).
  Interactive controls bind reactive fields (`Input`/`TextArea`/`Checkbox`/
  `Select`) and run `@Set`, `@Reset`, `@ToAssistant` (routed into the normal
  agent send/queue path), `@OpenUrl` and `@CopyToClipboard`. URL actions and
  `Link` render/execute only `http:`/`https:` URLs; everything else is dropped
  or rendered as an inert label. The renderer never uses `eval`, dynamic
  `innerHTML`, `{@html}` or `allow-same-origin`. `tests/theia-openui.test.ts`
  (Phase 1) and `tests/theia-openui-runtime.test.ts` (Phase 2 runtime,
  actions, streaming/malformed input, subscriptions/dispose and lazy-import
  guardrails) cover the pipeline.
- MVP subset (17 components): `Card`, `Col`, `Row`, `Title`, `Text`, `Caption`,
  `Badge`, `List`, `Table`, `Button`, `Input`, `TextArea`, `Checkbox`,
  `Select`, `Divider`, `Link`, `HtmlView`; functions `Clamp`, `Percent`,
  `Default` (alongside lang-core built-ins); custom action `CopyToClipboard`
  (alongside `@Set`, `@Reset`, `@ToAssistant`, `@OpenUrl`). Raw HTML is allowed
  only through `HtmlView` and renders in the always-visible sandboxed preview
  iframe. No `Svg`, maps, charts, generic iframes, `Query`/`Mutation` or `@Run`
  support yet.
- Agent responses may stream as declarative **OpenUI Lang** programs instead of
  pure Markdown, rendered as interactive Flaxia components ("intelligent UI").
- Use the framework-agnostic `@openuidev/lang-core` parser / streaming parser /
  prompt generator / evaluator (MIT) and implement the renderer in Svelte 5.
  The React `@openuidev/react-*` packages are not used. See
  `docs/theia-references.md` §4.
- Component/function/action specs come from the plugin manifest
  (`uiComponents`, `uiFunctions`, `uiActions`); the build produces a versioned
  JSON spec and prompt fragments. Keep the MVP component/function set tight
  (roughly 20-30 each) to contain prompt cost (the reference prompt is ~8k
  tokens).
- Incomplete/malformed programs render completed nodes only; missing required
  props are nulled/dropped with errors surfaced in the trace, falling back to
  Markdown/text. Stored conversations carry a spec/format version.
- `@Set`/`@Reset` update client state without a model round-trip;
  `@ToAssistant` re-enters the agent; `Query`/`Mutation` call Theia tool
  providers (Mail/Search/plugins); URL actions allow `http:`/`https:` only.
- HTML/embedded interactive content uses sandboxed iframes
  (`sandbox="allow-scripts"` plus pointer-lock/forms/popups as for ZIP games,
  opaque origin, restricted connect-src) or the existing sandbox origin /
  unkernel guest — never `allow-same-origin`. Theia `TheiaHtmlPreview` follows
  the ZIP sandbox contract and caps preview source size (512 KiB).

## 4. Plugin harness (in-house, lightweight)

"Everything is a plugin" in the DeepSeek Harness sense, scoped to what Flaxia
needs and built on SvelteKit/browser primitives (no Node runtime):

- plugin kinds: **model adapter**, **tool**, **skill**, **panel**, **command**,
  **session store**, **subagent**, **UI component/function/action**;
- registry with typed manifest (id, title, capabilities, permissions,
  `tools[]`, `skills[]`, `panels[]`, `uiComponents[]`, `uiFunctions[]`,
  `uiActions[]`) loaded at runtime; built-ins are registered the same way as
  third-party plugins;
- agent loop: stream model output, tool calls, abort/cancel, traces; subagents
  run nested loops with their own tool permissions;
- permissions: per-tool policy (`read-only` / `ask` / `allow`) evaluated in the
  client; tools that touch Flaxia account data or the guest ask by default;
- trace/timeline UI visible to the user, with "take over" controls on the guest;
- model adapters support **BYOK** (section 7); the agent runtime runs in the
  browser (where vault keys and vault-only E2EE data can be handled), not in the
  Worker.

### Harness contract and tool pipeline

Reference-informed contracts (see `docs/theia-references.md` §1, §3, §5):

- **AG-UI-compatible event contract**: runs stream over SSE-like events with
  `GET /health` and `GET /capabilities` capability flags; input carries the
  full history per run (stateless reuse across runs); tool calls end the run
  and hand back to the host for approval/audit/execution; reserved
  `forwardedProps` namespace; signed run assertion and short-lived model pass
  (future). The same contract lets external harnesses plug in later.
- **Tool pipeline**: schema validation → monotonic guards → approval
  (`allowed-once`, fail-closed; the Theia workspace passes `autoApprove: true`
  for its Alpine guest VM tools, so guest commands run without a host prompt)
  → `execute(args, { signal })` → idempotent
  receipt → post-process → event log. Tool results are bounded, canonical JSON
  for the model plus separate UI presenters; outputs are always treated as
  untrusted data.
- **Approvals and audit**: precedence action kind (delete/send/share/post/pay/
  credential/security always ask) → rules (strictest of user/account/
  conversation) → auto-review → ask-before. Answers: allow once / this
  conversation / always for this plugin / deny; the agent has no approval
  tool; read-only actions never ask. Audit records allowed/refused/failed with
  initiator, credential kind/id, outcome and redacted payload. Outbound writes
  use content-hash review + atomic claim; interrupted receipts are
  outcome-unknown and never auto-retried.
- **Event-sourced sessions**: append-only session events (`turn/start`,
  `step/*`, `assistant/message` with usage, `compaction/summary`, `tool/call`,
  `tool/result` with replay meta, `turn/end`); "model-visible ⟺ logged";
  `deriveMessages()`; session format version; session-store plugin (IndexedDB
  local; chat threads sync across devices as E2EE D1 blobs via
  `/api/theia/sessions`; DO/plugin-state sync later).
- **Skills**: `SKILL.md` + frontmatter (`name`, `description`, `whenToUse`,
  `disable-model-invocation`, `user-invocable`); instructions and tool
  references are separate from grants; catalog/body split; per-run skill
  selection narrows tools; a skill cannot grant tool access by itself.
- **Presets and subagents**: per-session preset declares persona, tools, model,
  permissions. The `spawn_subagent` tool delegates a self-contained task to an
  isolated child `TheiaAgent`:
  - depth defaults to 1 (root depth 0 → one child level); `maxSteps` defaults
    to 4 and `maxPerTurn` to 2; model-supplied arguments cannot raise limits;
  - task is capped at 4000 characters; child output is capped at 8000
    characters, marked `untrusted: true`, and returned as
    `{ status, text, usage?, depth }`;
  - the parent `tool/result` event keeps a bounded `meta.subagent` summary
    `{ depth, status, steps }` (at most 32 steps) for the thinking timeline,
    where the `spawn_subagent` row uses concise delegation labels and each
    child step appears as a compact timeline step;
  - the child runs with the intersection of the resolved preset's tools and
    the parent turn's allowed tools (or the preset tools when the parent has
    no allowlist), never adds tools, and loses `spawn_subagent` at the depth
    cap; unknown presets are rejected;
  - each child has its own `SessionLog` that is not persisted and emits no
    callbacks to the parent; abort signals propagate from parent to child;
  - the child inherits the parent approval policy (guest VM tools remain
    auto-approved); child output is untrusted data and the tool does not
    bypass any host security boundary.
  A shared task DAG (teams) is later.
- **Durable work and routines**: work-queue leases/CAS with single-writer
  semantics (Durable Object alarm or Cron + D1 lease claim); routines enforce a
  15-minute floor, 20 active cap, fresh session per run, creator-as-runner,
  fatigue rule, skip-not-replay missed windows, and pause on spend limit.

### MVP plugins

- **Dev**: shell tool (guest via vsock), file read/write/edit
  (9p workspace mount), simple editor + terminal panel, preview/run recipe,
  package installs through Alpine `apk`.
- **Flaxia Mail**: section 5.
- **Search**: section 6.
- **Video**: empty slot + manifest only; UI disabled until implemented.

### Memory and conversation compaction

- **Long-term memory (E2EE, client-side)**: memories are Personal Vault items of
  kind `theia_memory` (added to the server allowlist in
  `functions/api/routes/vault.ts` and `src/lib/vault/items.ts`); payloads are
  encrypted in the browser and the server only sees ciphertext plus metadata.
  `src/lib/theia/memory.ts` defines the typed record `{ id, text, tags, pinned,
  source?, createdAt, forgottenAt? }`, an injectable vault port and store
  (`list`/`create`/`update`/`forget`). `forget` deletes the vault item (true
  erasure); records with `forgottenAt` are excluded from prompt selection for
  imported/tombstoned data. `selectMemoriesForPrompt(memories, budgetChars,
  query?)` ranks pinned then lexical query matches then recency under a
  character budget, and `formatMemorySection` wraps the result as clearly
  delimited untrusted user-provided context. The agent injects that section
  into the system prompt at turn start only when the vault unlocks, failing
  soft (locked/unavailable vault skips it silently; keys/secrets are never
  logged). Apps tab Memory card provides list/add/edit/pin/forget UI with a
  locked-vault hint.
- **Conversation compaction**: an append-only `compaction/summary` event
  carries `{ summary, throughSeq, fromSeq?, sourceEvents? }` (session format
  v1; no version bump needed because the event is additive).
  `SessionLog.deriveMessages()` replaces events with `seq <= throughSeq` by a
  system context summary entry (latest compaction wins) and keeps events after
  it; snapshots round-trip compaction events and reject malformed fields.
  `src/lib/theia/compaction.ts` provides pure helpers `estimateChars`,
  `shouldCompact(messages, budget)`, `buildCompactionPrompt(messages)` and
  `applyCompaction(summary, messagesAfter)`. Before the first model step of a
  turn, when derived history exceeds `compactionBudgetChars` (default
  `DEFAULT_COMPACTION_BUDGET_CHARS`), the agent asks the existing model stream
  to summarize prior turns, logs the compaction event and proceeds; failures
  fail soft and keep the existing history. `maxSteps` is unaffected and the
  transcript UI ignores compaction events.

## 5. Flaxia Mail inside Theia

- Embed the existing self-contained Svelte components
  (`MailPage.svelte`, `MailThreadPage.svelte`, `MailComposePage.svelte`,
  `MailSettingsPage.svelte` from `src/lib/svelte/`) in a Theia panel rather than
  `MailView.svelte` (which hardcodes `ShellLayout`). They take `{ currentUser }`
  and use `src/lib/mail/api.ts` against `/api/mail`.
- The Personal Vault must be unlocked client-side before mail identity/messages
  can be decrypted (`src/lib/mail/vault-unlock.ts`, `src/lib/vault/mail-identity.ts`).
  Theia never moves mail decryption or vault keys to the Worker.
- Agent mail tools (search threads, read message, draft, send) are gated: each
  action requires explicit user approval, runs client-side with decrypted
  payloads, and never exposes plaintext to the server beyond what the existing
  mail send flow already sends (sealed payloads). Outbound writes use the
  action-review flow: `propose` with content hash + expiry → user
  approve/deny → atomic claim → receipt; interrupted sends are outcome-unknown
  and never auto-retried.
- Mail HTML rendering keeps the existing security rules: sandboxed iframe with no
  scripts and no `allow-same-origin`, DOMPurify (`tests/security-guards.test.ts`).

## 6. Search

- **Flaxia content search**: reuse the existing search APIs
  (`/api/search`, `/api/search/v2`; `functions/api/routes/search.ts`,
  `posts/search.ts`) as tools; results respect the caller's session/visibility
  rules.
- **Web search**: expose the existing server-side web search
  (`functions/lib/search-web.ts`, plus `searchWebIndex` where enabled) through a
  session-authenticated tool endpoint that returns citations/snippets. Rate
  limits and caching stay server-side.
- Search plugin panels show citations and let the agent filter by type
  (posts/users/web) consistent with `SearchPage.svelte`.
- Search results are untrusted data: bounded result counts/excerpt sizes and
  citation metadata (url/title/snippet) attached to the agent trace.

## 7. Models: BYOK + experimental providers via Wisp

- Users provide their own API keys. Keys are stored **encrypted in the Personal
  Vault** on the client; no Flaxia server stores or logs keys.
- Credential storage: one Vault item per provider, kind
  `theia_provider_credential` (added to Flaxia's vault allowlist; Flaxia Auth's own
  Vault allowlist must also include it before `AUTH_AUTHORITY_MODE=flaxia-auth`
  rollout, see section 10), encrypted payload
  `{ provider, apiKey, baseUrl?, defaultModel? }`. Vault unlock is
  required before the model plugin can use or edit keys; Flaxia Auth/Worker
  never see plaintext.
- Model calls go through the **wisp-worker LLM forwarder** (experimental;
  `https://wisp.flaxia.app/llm/...`, see `docs/wisp.md` section 10):
  - the browser agent runtime sends the vault-decrypted key per request;
  - every request (chat completions and `/models` catalog) carries a mandatory
    non-empty **`X-Flaxia-Session`** header: a stable per-thread ID
    (`theia-agent:<threadId>`) from Theia, or a stable per-tab fallback when no
    thread exists (Settings catalog picks use the fallback); subagent child
    requests derive `${parent}:subagent:<op>`. The Wisp Worker always forwards
    the provider session header (`x-opencode-session` /
    `CommandCode-Session-Id`) with precedence explicit client provider header >
    `X-Flaxia-Session` > verified-ticket user fallback `flaxia-user-<userId>`;
    OpenRouter and BYOM requests get no invented provider session headers;
  - authenticated by a Flaxia session ticket (same ticket mechanism as Wisp),
    origin allowlist, per-account rate limits; the worker forwards to the
    provider and must not log or persist keys or request/response bodies;
  - streaming (SSE) responses pass through unchanged;
  - model egress therefore runs through the Wisp service, under the same
    outbound policy and safety blocks as the Wisp proxy.
- Provider presets (experimental, in Theia's model settings behind the
  experimental flag; the user picks provider/model and stores its key in the
  vault):
  - **OpenCode Go**: OpenAI-compatible base `https://opencode.ai/inference/go`
    (`/openai/v1/chat/completions`; also Anthropic Messages
    `/anthropic/v1/messages`); Bearer key; a stable `x-opencode-session` is
    required and always sent (via `X-Flaxia-Session` or worker fallback), plus
    an identifying User-Agent (OpenCode Go requires coding agent traffic to
    identify itself).
  - **CommandCode**: OpenAI-compatible base
    `https://api.commandcode.ai/provider/v1` (`/chat/completions`,
    `/responses`), Anthropic Messages `/messages`; Bearer key; a stable
    `CommandCode-Session-Id` is required and always sent (via
    `X-Flaxia-Session` or worker fallback).
  - **OpenRouter**: OpenAI-compatible base `https://openrouter.ai/api/v1`
    (`/chat/completions`, `/responses`); Bearer key; optional
    `HTTP-Referer`/`X-OpenRouter-Title` headers.
  - **BYOM**: custom OpenAI-compatible (and optionally Anthropic-compatible)
    base URL + key + model id. Public endpoints are allowed through the
    forwarder; private/LAN/metadata endpoints stay blocked by the Wisp safety
    policy (SSRF guard). A guest-local model endpoint (e.g. inside Alpine) is a
    separate later option and is not routed through the forwarder.
- All provider integrations are **experimental** for now: behind the
  experimental settings flag, with clear labels, and the forwarder endpoints
  live alongside the experimental Wisp features. Provider/model metadata comes
  from presets plus optional `/models` fetch. The chat composer fetches the
  active connection's `/models` list via the forwarder (with the same
  ticket/key headers as chat completions) and lets the user pick the model for
  the next request; the selected model is stored per credential and overrides
  the connection's `defaultModel`.
- Model adapters are plugins, so providers/models/base URLs can be added without
  touching the agent loop. OpenAI chat/tool-calling is the baseline shape;
  Anthropic Messages adapters are needed for OpenCode Go / CommandCode models
  that expose that family. Adapter stream rules follow the DeepSeek Harness
  contract: `usage` before `finish`, raw JSON string argument deltas,
  first-seen block indexes, `AbortSignal` honored, explicit
  `UNSUPPORTED_OPTION` for unsupported options.
- Reference-informed follow-ups (from OpenBot; see
  `docs/theia-references.md` §3): route-specific call-policy presets (cache
  hints, reasoning, usage shapes, refusal detection, size limits), error
  classification (`spent`/`setup`/`daily`/`wrong-key`/`too-large`), bounded
  backoff, fallback after three consecutive overloads (not on 429), token
  usage per provider/model, and signed short-lived model passes so future
  background agents never hold provider keys.
- Failures (missing key, vault locked, rate limit, provider error) surface in
  the agent UI.

## 8. Security and constraints

- `allow-same-origin` is permanently banned on all iframes (unchanged).
- Treat every tool/search/mail/guest output as untrusted data in prompts and
  UI; never follow instructions embedded in data. Subagent output follows the
  same rule, and subagent delegation is bounded in depth, per-turn fan-out,
  steps and output size with least-privilege tool intersection and isolated
  child logs. The Alpine guest VM's tools
  run with `autoApprove` (no host approval prompt inside the disposable VM);
  any future host/credential actions still use the fail-closed approval gate
  (the agent gets no approval tool). Bound output sizes and validate
  plugin/tool results.
- HTML/page embeds use sandboxed iframes with `sandbox="allow-scripts"`
  (opaque origin, restricted CSP/`connect-src`) or the existing sandbox origin
  / unkernel guest; never `allow-same-origin`.
- CSP is header-driven (hash mode in `vite.config.ts`); `connect-src` already
  allows `wss:` for `wss://wisp.flaxia.app/`. `worker-src`/`script-src` already
  include blob/worker needs for unkernel; pin tests in `tests/csp-hashes.test.ts`.
- Route-scoped COOP/COEP/CORP only on `/theia` (verify `/theia/*` assets too).
- E2EE: server must never derive or unwrap vault keys/passwords/recovery phrase
  (`docs/e2ee.md`, `tests/security-guards.test.ts`); mail/identity handling is
  client-side.
- Wisp proxy sees destination hostnames and plain-HTTP content by design; TLS is
  end-to-end. Show a short privacy note in Theia's network settings.
- Respect `functions/**` → `src/**` import isolation, file-size ratchet
  (`scripts/file-size-baseline.json`), and design check (`npm run check:design`).
- Upload limits and post limits are unchanged.

## 9. Delivery plan

1. **Computers removal** (done in this branch/PR): delete `/computers` route and
   UI, the Computers libs/packages/tests/docs/screenshots, `wland`/`xp.css`/
   `@wterm` usage, and Computers-specific headers/CSP/locales/config; keep
   `unkernel` and capture the reusable R2-range/disk/terminal patterns before
   deleting.
2. **Wisp proxy** (MVP implemented): `wisp-worker/` on `wisp.flaxia.app`; see
   `docs/wisp.md`.
3. **Theia MVP**: `/theia` route + Alpine boot + terminal/file workspace +
   in-house harness (tool pipeline, approvals/audit, event-sourced sessions) +
   Dev plugin + BYOK forwarder + Mail embed/tools + Search tools; tests include
   unit tests for harness/permissions and browser tests for boot; keep the
   experimental flag until stable.
   - **Foundation A (implemented)**: `/theia` route/UI with Alpine boot via
     unkernel, `/theia/alpine.erofs` R2 range proxy, terminal/display surface,
     nav/Command Palette/config/headers/design-scan/locales wiring,
     `packages/flaxia-theia` image build script and R2 upload notes, harness
     core (event log, approval gate, tool pipeline, skills, plugin catalog,
     provider presets, Dev `run_command` tool) with pure unit tests, and the
     Dev run-command console with explicit approval cards. Model/BYOK agent
     loop, Vault credential UI, embedded Mail/Search panels, Video and
     routines remain next.
   - **Foundation B (implemented)**: Vault-backed BYOK credentials (kind
     `theia_provider_credential`, injectable credential store with validation
     and invalid-entry handling), ticket-cached wisp-worker model client for
     OpenCode Go/CommandCode/OpenRouter/BYOM (`/llm/<provider>`, SSE streaming,
     tool-call deltas, usage, safe errors and abort), event-sourced in-browser
     agent loop (tool events/approvals, invalid-args handling, max steps) and
     the Theia Agent/model-connection UI (Vault unlock, encrypted connections,
     chat transcript, approval cards, stop). Mail/Search/OpenUI/Video/routines
     remain next. UX refactor: `/theia` is chat-only and auto-loads the Alpine
     workspace on open (default on); model tokens/connections and OS settings
     (auto-load toggle, disk info/reset, active connection) moved to Settings >
     Theia with the `?category=theia` deep link; unused page panels were
     removed while the underlying library modules remain. Follow-up
     Muse-inspired minimal shell: icon-only top pill tabs Chat/Activity/Goals/Apps
     (chat default, panels kept mounted), round header controls with centered
     avatar/live dot and Settings pill, soft rounded grey assistant bubbles and
     light-blue user bubbles, a single collapsible thinking timeline with
     concise tool/step labels, pill composer with plus options tray and circular send/stop,
     restyled Activity/Goals/Apps panels, local Goals persistence
     (`src/lib/theia/goals.ts` with unit tests), en/ja locale copy, and a
     provider-fetched model picker in Settings > Theia connection setup (no
     manual model-id text input).
   - **Memory and compaction (implemented)**: vault-backed long-term memory
     (`theia_memory`, injectable store, bounded prompt selection, fail-soft
     unlocked-only injection, Apps-tab Memory manager) and event-sourced
     conversation compaction (`compaction/summary`, pure budget/prompt helpers,
     budget-triggered summarization in the agent loop, transcript ignores it).
4. **Reference-informed integrations**: action-review wiring for Mail/outbound
   writes, skills/grants and per-run tool narrowing, OpenUI generative UI
   (implemented: `@openuidev/lang-core` parser/prompt/detect/runtime, the
   Svelte 5 renderer, prompt delivery for all presets and HTML preview /
   `HtmlView`), page-artifact sandbox protocol, token usage and route policy.
   Evaluate prompt budget and model compliance before expanding the
   generative UI subset.
5. **Later**: durable routines (DO alarm/Cron + D1 leases), video plugin (reuse
   `src/lib/editor/*`), snapshots/rewind, cross-device VM/plugin sync (chat
   thread sync is implemented, see §10), additional plugins, external
   AG-UI-compatible harnesses.

## 10. Cross-device chat thread sync (E2EE)

Chat threads sync across devices without the server ever being able to decrypt
them (threat model in `docs/e2ee.md`).

- **Storage**: D1 table `theia_sessions` (migration `0161_theia_sessions.sql`),
  primary key `(user_id, id)`, columns `item_key_wrapped`, `payload`,
  `vk_version`, `created_at`, `updated_at` plus a `(user_id, updated_at DESC)`
  index. A dedicated table keeps Theia sync explicitly scoped and avoids the
  vault's shared 200-row / 5 MB item budget and 128 KB item payload cap. There
  are no plaintext columns: titles, archive flags and events live only inside
  the encrypted payload.
- **Client encryption**: `src/lib/theia/thread-sync.ts` serializes the thread
  snapshot plus title/timestamps/archive flag, encrypts it with
  `encryptVaultItem()` (per-thread item key wrapped under VK, AES-256-GCM with
  the thread id as AAD) and uploads only `item_key_wrapped`, `payload` and the
  current `vk_version`. Decryption validates the envelope shape, id binding and
  `SessionLog.fromSnapshot()` format version.
- **API**: `/api/theia/sessions` (owner-only, authenticated, no-store):
  `GET` list, `GET ?keys=1` wrapped-key inventory only, `GET /:id`, `PUT /:id`,
  `DELETE /:id?vk_version=…`. Thread ids are validated (`[A-Za-z0-9_-]{8,80}`),
  wrapped key and payload shapes are checked with the shared vault primitives,
  payload wire chars are capped at 1,000,000 (below D1's ~2 MB row limit;
  over-cap returns **413 `payload_too_large`** before any write), accounts are
  capped at 200 sessions / 12,000,000 chars total. `PUT` rejects a stale
  `vk_version` with **409 `vault_key_changed`**; an optional `base_updated_at`
  returns **409 `conflict`** when the server row is newer. `DELETE` requires
  the current `vk_version`. Handlers never decrypt or log payloads.
- **VK rotation**: `PUT /api/vault/keys` and
  `POST /api/vault/keys/revoke-device` require the complete
  `theia_session_keys` inventory (`id`, new `item_key_wrapped`,
  `item_key_wrapped_before`) and rewrap every Theia session row and bump its
  `vk_version` atomically with the envelope; missing/incomplete/stale
  inventories fail without changing anything. Future rotations therefore cannot
  leave stale `theia_sessions` rows behind. Legacy rows already at an old
  version are documented as needing an explicit cleanup/replacement path.
  The client surfaces an oversized thread as status `too_large` (translated
  "Chat too large to sync") without retry loops; the next edit may retry.
- **Vault posture**: sync uses the in-memory VK from the vault session. While
  the vault is locked, sync is skipped with status `locked` (no network call,
  no error spam); local persistence continues unaffected. If the VK version is
  stale (remote rows or server replies disagree with the local version), sync
  stops with status `stale` and the UI asks the user to unlock the vault again
  instead of silently overwriting anything.
- **Merge policy** (last-write-wins by encrypted client `updatedAt`, with
  explicit conflict handling):
  - local-only threads upload; remote-only threads download with their original
    title/timestamps/archive flag;
  - when both exist, a newer remote is adopted locally; otherwise the local copy
    is uploaded (`base_updated_at` uses the last synced server `updated_at`);
  - if both sides changed since the last sync, the losing copy is preserved as
    an archived local duplicate titled `Conflict copy: …` and counted in the UI
    (`conflict` indicator); a local fork is never silently dropped;
  - unchanged threads (same `updatedAt`) are skipped.
  - Local thread deletion sends a best-effort `DELETE`; there are no deletion
    tombstones yet, so if that request fails offline the server row can be
    downloaded again on a later device/sync.
- **UI integration**: `TheiaAgentChat` pushes after debounced local saves
  (fire-and-forget; a failed push never breaks local persistence), runs a sync
  on mount and whenever the vault unlocks, and passes sync status + conflict
  count + a manual "Sync now" control to `TheiaThreadsSheet`. Statuses shown:
  `locked`, `syncing`, `synced`, `offline`, `stale`, `error` (translated in
  `public/locales/{en,ja}.json`, tokens-only styling).

## 11. Open items

- Whether to adopt the AG-UI-compatible harness contract internally at MVP and
  defer external harness registration until later.
- Background routines vs Vault-locked BYOK keys: client-online-only routines, or
  an explicit short-lived model pass/grant.
- OpenUI component/function subset, prompt budget, and model-compliance
  evaluation for the chosen providers before generative UI is on by default.
- Session storage transition from local IndexedDB to D1/Durable Object, plus
  retention and format migration (chat thread sync to E2EE D1 rows is now in
  place; VM/plugin state remains local).
- Grant scope in Flaxia (account/person + built-in plugins; no organization
  hierarchy).
- Final visual layout/component breakdown for the workspace shell.
- Whether to expose Wisp proxy policy controls in Settings (per-account allowlist
  preview) once usage patterns are known.
- Session sync semantics across devices beyond chat threads (later).
- Flaxia Auth's own Vault item-kind allowlist must also include
  `theia_provider_credential` before the `AUTH_AUTHORITY_MODE=flaxia-auth`
  rollout; this repo only covers the non-auth-authoritative/passthrough Vault
  route and does not modify the sibling Auth repo.
- Capacitor native host plugin for Theia/Crowd (`window.Capacitor.Plugins.FlaxiaCompute`;
  contract documented in `docs/native-compute.md`).
- Native Crowd node workload parity (only `image-process` is advertised today).
