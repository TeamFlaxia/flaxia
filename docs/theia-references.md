# Theia — Reference Implementation Analysis

- Status: reference analysis (2026-12-27)
- Applies to: `docs/theia.md` (Theia Workspace) and `docs/wisp.md` (Wisp + LLM forwarder)
- Purpose: record what was learned from the reference projects, what Flaxia
  adopts as design input, and what is deliberately not copied.

The reference repositories were cloned locally for reading (not vendored into
Flaxia). If any code fragment is copied later, keep the upstream MIT notice and
attribution.

| Reference | Upstream | Commit analyzed | License | Role |
|---|---|---|---|---|
| DeepSeek Harness | https://github.com/deepseek-ai/deepseek-harness | `a27af8b2` (2026-12-26) | MIT | plugin-first agent harness (Cordis) |
| OpenMuse / OpenFuse | https://github.com/CopilotKit/openfuse | `40b772ee` (2026-12-09) | MIT | personal agent with its own computer (retired; merged into OpenBot as a skin) |
| OpenBot | https://github.com/CopilotKit/OpenBot | `b267acaf` (2026-12-26) | MIT | self-hostable AI-coworker platform, AG-UI harness contract, approvals/audit |
| open-intelligent-ui | https://github.com/thesysdev/open-intelligent-ui | `068982d` (2026-11-26) | MIT | OpenUI Lang generative-UI demo (`@openuidev/*` packages are MIT) |

> Notes:
> - `CopilotKit/openmuse` redirects to `CopilotKit/openfuse`. OpenFuse is now a
>   skin inside `CopilotKit/OpenBot` and the standalone repo is marked no longer
>   maintained. Treat it as a reference, not a dependency.
> - OpenBot's browser app, harness adapters, shared contracts/specs, and docs are
>   in the repository. The Hono API server, DB migrations, policy engine, and
>   scheduler are distributed as `ghcr.io/copilotkit/openbot` images; CopilotKit
>   Intelligence has a separate license. Only the open parts are design input.

## 1. DeepSeek Harness

### What it is

- 457-package pnpm monorepo (Node `^24.22.3 || >=26.13.1`, TypeScript) built on
  a vendored **Cordis** plugin runtime: "everything is a plugin".
- Core units (all under `packages/`): `core/*` (session, tools, agent loop,
  system prompt), `llm/*`, `shell/*`, `fs/*`, `web/*`, `mcp/*`, `skill/*`,
  `subagent/*`, `team/*`, `interaction/*`, `schedule/*`, `jobs/*`,
  `credentials/*`, `client/ui-*` (React 19), `host/webserver` (Node HTTP/WS),
  `apps/{cli,desktop,web}`.

### Patterns adopted

- **Capability seams**: `interface + provider registry + consumer`
  (e.g. `ctx.llm`, `ctx.tools`, `ctx.sessions`, `ctx.skills`, `ctx.web`), with
  `inject` dependency declarations, effect-based cleanup, and typed events
  (`waterfall` / `serial` / `bail`). Copy the separation, not Cordis itself.
- **Model adapter contract** (`docs/cookbook/adding-an-llm-adapter.md`):
  - `StreamChunk` rules: `usage` before `finish`; raw JSON string
    `argumentsDelta` for tool calls; first-seen block indexes; errors either
    thrown (`LlmError`) or `finish{kind:'error'|'aborted'}`; honor
    `AbortSignal`; unsupported options throw `UNSUPPORTED_OPTION`;
    provider replay state only across routes of the same adapter instance.
  - `ctx.llm.stream` / `prepareCall` / `registerAdapter(routes, adapter)`.
  - Custom providers: one protocol per provider (`openai-completions`,
    `openai-responses`, `anthropic-messages`, `google-generative-ai`),
    arbitrary base URL, `credential` referenced by name, not value.
- **Event-sourced sessions**: append-only `SessionEvent` log
  (`turn/start`, `step/start`, `assistant/message` including `stream`/`usage`,
  `tool/call`, `tool/result` with replay `meta`, `turn/end`, `compaction/*`);
  "model-visible ⟺ logged"; history is re-derived with `deriveMessages()`;
  `SESSION_FORMAT_VERSION` with adjacent migration packages. Persistence is
  pluggable (JSONL or SQLite).
- **Tool pipeline**: `pre-execute` waterfall → monotonic guards → approval
  (one-shot, fail-closed) → `execute` with `exec.signal` → post-execute →
  finalize → result event. `output.schema` (canonical JSON for the model),
  `output.render`, and replay-pure `presentCall`/`presentResult` UI data are
  separate. Background tools create job receipts.
- **Approval / permission presets**: separate sandbox mode and approval policy
  (`ask` | `never`); only `allowed-once` is an allow outcome; `tools.guard()`
  is monotonic (later listeners cannot re-allow).
- **Skills**: `SKILL.md` + YAML frontmatter (`name`, `description`,
  `whenToUse`, `disable-model-invocation`, `user-invocable`), ranked discovery
  roots, catalog/body split, `SkillProvider` registry, invalidation on changes.
- **Presets and subagents**: per-session preset declares persona, tools, model,
  permissions; subagent providers (spawn/fork/external CLI), depth limits,
  parent/caller delivery; team shared task DAG with CAS revisions.
- **Web seam** (`WebSearchProvider` / `WebFetchProvider`) and MCP client
  registering external server tools as native tools.

### Not copied

- Node HTTP/WS host, `node:fs`, chokidar, pnpm-based plugin install/market,
  Landlock native addon, Electron desktop, vendored Cordis patches.
- React 19 client packages and the `ui-*` slot runtime (use the slot/extension
  idea with Svelte 5 in Flaxia).
- Typert decorator codegen and the custom `window.__DSH_BOOT__` module loader;
  SvelteKit/ESM/Hono JSON is sufficient.
- 457 packages / per-file 100% coverage / large gate suite.

## 2. OpenMuse / OpenFuse

### What it is

- Expo/React Native (web/iOS/Android) + **Hono on Node** server + CopilotKit
  runtime/AG-UI + TanStack AI + **PGlite/PostgreSQL** single `records` JSONB
  table. The standalone repo was renamed to OpenFuse and is now retired into
  OpenBot as a skin.
- Agent computer: Playwright browser worker with persistent profiles + CSP
  takeover console, Dockerized Linux terminal (read-only rootfs, no network,
  caps dropped), or E2B Desktop VM.
- No plugin system; MCP is used only as a client for a web-search server;
  model keys live in server env (single-owner `OPENFUSE_ACCESS_KEY` auth).
- Conversation persistence requires **CopilotKit Intelligence** (external
  service, separate from the MIT repo).

### Patterns adopted

- **Action review for outbound writes** (`docs/theia.md` Mail/actions):
  `propose()` stores an `awaiting_review` record with a content hash + expiry;
  `decide(approve|deny)` verifies hash/connection, atomically claims
  `executing`; the agent has no approval tool; failures become
  `outcome_unknown` and are not retried automatically. UI shows a detail view
  with approve/deny.
- **Idempotent receipts**: `operationId` required for computer commands;
  receipt statuses `running|succeeded|failed|timed_out|interrupted`;
  interrupted means outcome unknown with an inspect-before-retry instruction.
- **Fixed JSON stdio file API** (`files.py`): `/workspace`-only, symlink
  refusal (`O_NOFOLLOW` + fd-relative), atomic replace, byte/entry limits.
- **Untrusted-data boundary**: prompts and error strings state that tool
  output/mail/pages/files are data, not instructions; bounded output sizes.
- **Computer tool schema** usable against the Alpine guest: status/start/stop,
  `run_computer_command(operationId)`, list/read/write/mkdir/PDF import-export,
  screenshot-per-action desktop tools.
- **Browser takeover console** pattern: signed short-lived URLs + CSP +
  screenshot polling; API-side console never executes page code.

### Not copied

- Node server, `fs/promises`, Docker CLI/E2B/Playwright workers, PGlite, Google
  OAuth (Flaxia Mail is used instead), CopilotKit Intelligence.
- Single-owner shared access key auth.
- The iframe console's `allow-same-origin` (contradicts Flaxia's permanent
  ban).
- Public VNC URLs / E2B port exposure.

## 3. OpenBot

### What it is

- Self-hostable "AI coworker" platform: React 19 + Vite SPA, Hono API server
  image, PostgreSQL + pgvector, S3-compatible storage, K8s/Docker compose,
  Expo mobile, Tauri desktop, Chrome extension, 16 `agent-*` harness adapters
  (LangGraph, CrewAI, LlamaIndex, Claude Agent SDK, Strands, …).
- OpenFuse is one of its skins (`app/src/skins/openfuse/`); skins only lay out
  existing routes and add no endpoint. `openmuse` → `openfuse` is recorded in
  `shared/user-preferences.ts` (`RENAMED_SKIN_IDS`).
- Server/DB implementation is not in the OSS tree (published image); shared
  contracts, OpenAPI/AsyncAPI specs, UI/adapters/docs and tests are readable.

### Patterns adopted

- **AG-UI-compatible harness contract** (the most important pattern):
  - `POST /` = AG-UI over SSE, `GET /health`, `GET /capabilities` with custom
    capability flags; constant-time bearer token check.
  - Server sends the full thread in `messages` on every run, so a harness is
    stateless across runs. Server injects `standing-role`, conversation
    instructions, working rules, tool guidance, and skill guidance.
  - Tool calls end the run and hand back to the server; the server executes
    under approval/audit/MCP/skill grants and re-runs with results.
  - Reserved `forwardedProps` namespace (`openbotBotId`, `openbotRun`,
    `openbotModelRoute`, `openbotHarnessProfile`, …) is authoritative; callers
    cannot overwrite reserved values. Signed run assertions identify
    initiator/credential/depth.
  - **Short-lived model pass** (about 10 minutes, refreshable up to 2 hours with
    engine-secret auth) lets agents reach the model gateway without holding
    provider keys.
- **Model gateway and policy**:
  - Organization vault (admin-managed encrypted keys) vs personal BYOK
    (per-person connection; admins cannot read/use it).
  - Provider list includes OpenRouter and custom OpenAI-compatible; OpenCode Go
    and CommandCode have no presets upstream, so Flaxia defines them.
  - `shared/model-call-policy.json`: per-route cache/reasoning/refusal/usage/
    size/limit policy; `shared/model-retry.json`: error classification
    (`spent`/`setup`/`daily`/`wrongKey`/`tooLarge`), backoff, and fallback
    after three consecutive overloads (429 does not fall back).
  - Token usage API split by org/person/team/Bot/model and cache read/write.
- **Approvals and audit**:
  - Precedence: action kinds (delete/send/share/post/pay/credential/security
    always ask) → rules (strictest of user/admin/conversation) → auto-review
    (LLM safety check; holds on failure) → ask-before (Risky vs Every change).
  - Answers: Allow once / Allow for this conversation / Always allow for this
    Bot / Deny. The agent gets no approval tool. Read-only actions never ask;
    artifacts the Bot created in the conversation do not re-ask for followed
    edits (until sent/shared/posted).
  - Audit records allowed/refused/failed with initiator kind/id, credential
    kind/id, redacted payloads; CSV export guards formula injection.
- **Computer governance**:
  - Policy decisions and audit happen in a server gateway *before* forwarding
    to the computer; the computer does not know policy. Fail-closed egress
    proxy (`allow_all` / `defaults_plus_allowlist` / `allowlist_only` /
    `deny_all`; cloud metadata always denied); per-computer HMAC token; screen
    and terminal WebSockets pass the same authorization; Bot actions are
    refused while a human has control (takeover/help).
- **Durable work and routines**:
  - Shared work queue claimed atomically with leases; settled notifications
    re-scanned idempotently. In Cloudflare this maps to Durable Object alarms
    (single writer per owner) or Cron + D1 lease claims.
  - Routine rules: 15-minute floor, 20 active cap, fresh session per run,
    runner is the creator (uses that person's grants), fatigue rule (notify on
    first failure after success; auto-off after 10 consecutive failures),
    missed windows skip instead of replay, pause on spend limit with an explicit
    Keep going / Stop here decision.
- **Skills, MCP, artifacts**:
  - Skill = instructions + tool references; actual tool access is the
    intersection with Bot grants. Per-run skill selection narrows tools when
    there are many (>12) and fails open.
  - MCP by URL: unauthenticated probe → 401 with OAuth discovery/PKCE/DCR or
    API-key requirement → Just me / Everyone (admin); tool list refresh on
    change notifications.
  - Artifacts: strict Zod kinds (slides/docs/dashboards/spreadsheets/charts/
    tables) validated at save, JSON Patch edits, 1:1 export to
    PPTX/XLSX/DOCX/PDF.
  - **Page artifact sandbox**: iframe `sandbox="allow-scripts"` + CSP
    `connect-src 'none'` + MessagePort capabilities (storage/model/apps/user,
    consent on first use). This matches Flaxia's sandbox-bridge principles.
- **Testing / quality**:
  - Strict provider-wire mock (`aimock`: refuses unknown fixtures with 503 and
    rejects what real APIs reject) — useful for the LLM forwarder tests.
  - Screens alongside routes, Trusted Types, Biome/Grit rules banning dangerous
    DOM sinks (`innerHTML`, `eval`, `new Function`) and direct storage access.
  - API specs with long-lived compatibility and contract tests; real-browser
    tests; explicit Bot-explainability requirement (`how_do_i` / docs search).

### Not copied

- Closed server implementation / separate Intelligence license, K8s/Docker/
  pgvector/supervisor, Better Auth/SCIM/SAML and the full org/team/Bot-admin
  hierarchy, Bun/monorepo footprint, Tauri/Expo/Chrome extension.
- CopilotKit React Core/A2UI runtime as an implementation dependency; borrow
  the AG-UI event/capability ideas instead.

## 4. open-intelligent-ui

### What it is

- Next.js 16 + React 19 demo of ChatGPT-style "Intelligent UI": model output is
  a declarative **OpenUI Lang 1.0** program (plain text streamed as SSE), parsed
  incrementally and rendered as interactive React components.
- Packages: `@openuidev/lang-core@1.1.1` (framework-agnostic parser,
  streaming parser, prompt generation, evaluation, store, query manager; MIT),
  plus React-only `react-lang`/`react-ui`/`intelligent-ui-library`
  (55 components, 59 functions). No Svelte renderer is shipped for 1.x.
- Prompt built from a generated `spec.json` (components signatures/JSON Schema,
  functions, actions) plus rules/examples; the reference prompt is about 38 KB
  (~8k tokens). Data tools use `Query()`/`Mutation()`; state uses `$var` +
  `@Set`/`@Reset`/`@ToAssistant`/`@OpenUrl` without a model round-trip.
- Streaming parser reports incomplete/unresolved/orphaned nodes and errors;
  missing required props are nulled/dropped. Rendering is component-only (no
  `dangerouslySetInnerHTML`, `eval`, or `new Function`); URLs allow only
  http(s); `HtmlView` uses `sandbox="allow-scripts"` with an opaque origin and
  strict CSP.

### Patterns adopted

- Use `@openuidev/lang-core` for parsing/streaming/prompt generation/validation
  and write the renderer in Svelte 5 (React packages are not used).
- Generate the component spec + prompt fragments from the Theia plugin manifest
  (`uiComponents`, `uiFunctions`, `uiActions`, `toolSpecs`); keep the MVP subset
  tight (~20-30 components/functions) to contain token cost.
- Treat incomplete/malformed programs as partial UI: render completed nodes,
  surface parse errors in the trace, fall back to Markdown/text.
- Version the spec/format and store it with messages so old conversations keep
  rendering.
- `$var` state + `@Set` actions are implemented with Svelte 5 `$state`;
  `Query`/`Mutation` call Theia tool providers (Mail, Search, plugins).
- HTML/interactive embeds go through `sandbox="allow-scripts"` (opaque origin,
  `connect-src` restricted) or the existing sandbox origin / unkernel guest;
  never `allow-same-origin`.
- Golden OpenUI programs parsed in tests, plus a model-output bench/eval
  harness for prompt compliance.

### Not copied

- Next.js/React demo pages, React UI library, OpenUI Cloud Gateway or its
  output-repair behavior, 55-component/59-function default library size,
  localStorage-only thread storage (Theia uses its session-store plugin).

## 5. Resulting Theia decisions

These patterns are reflected in `docs/theia.md`:

1. **Harness contract**: an internal AG-UI-compatible event stream with
   health/capabilities, stateless full-history runs, tool-call handback,
   capability flags, reserved forwarded fields, and a signed short-lived model
   pass (future hardening). External harnesses can later plug in through the
   same contract.
2. **Tool pipeline and approvals**: schema validation → monotonic guards →
   fail-closed approval (allowed-once) → execute with `AbortSignal` → receipt →
   post-process → event log. Outbound writes use content-hash review +
   atomic claim; audit records initiator/credential/outcome; agent output is
   bounded and treated as untrusted data.
3. **Sessions**: append-only event log + `deriveMessages()` with a format
   version; session-store plugin (IndexedDB MVP, D1/DO sync later); tool result
   replay metadata.
4. **Skills**: `SKILL.md` frontmatter + tool references separated from grants;
   catalog/body split; per-run tool narrowing.
5. **Models**: Vault-backed credential item
   (`theia_provider_credential`) resolved per request; wisp-worker LLM
   forwarder; provider presets; route policy/retry/fallback and short-lived
   pass as follow-up; token usage tracking.
6. **Generative UI**: OpenUI Lang subset parsed by `@openuidev/lang-core` and
   rendered by Svelte components fed from the plugin manifest.
7. **Computer governance**: server/gateway-side policy and audit, fail-closed
   egress via Wisp, fixed JSON stdio/9p file protocol, takeover refusing
   concurrent agent actions, sandboxed page protocol without
   `allow-same-origin`.
8. **Durable work**: D1/DO or Cron/Queue leases with single-writer semantics;
   routine floor/cap/fatigue/skip-not-replay/creator-as-runner rules.
9. **Testing**: strict provider-wire mock (aimock-like), golden OpenUI programs,
   and browser tests on real flows.

## 6. Attribution and license obligations

- DeepSeek Harness, OpenFuse, OpenBot, open-intelligent-ui, and the
  `@openuidev/*` packages are MIT licensed. If code or copy is reused, keep the
  copyright notice and MIT text in a `THIRD_PARTY_NOTICES`/NOTICE file.
- This analysis copies no code; it records concepts and contracts. Any future
  copied snippet must carry its upstream notice.
- DeepSeek brand/logo usage is governed separately by DeepSeek Harness's
  `BRAND_GUIDELINES.md`; OpenUI Cloud is a separate commercial service.

## 7. Open questions to validate during Theia implementation

- Which exact AG-UI events/capabilities to implement first (tool handback and
  stateless runs are the priority) and whether to expose external harness
  registration in the MVP.
- Background routines with browser-held BYOK keys: server tasks cannot use a
  locked Vault key; decide between client-online-only routines and an explicit
  short-lived model pass / grant.
- OpenUI prompt budget and model compliance for the chosen BYOK providers
  (OpenCode Go, CommandCode, OpenRouter, BYOM); define a minimal component set
  and an evaluation script before enabling generative UI by default.
- Session storage transition from local IndexedDB to D1/Durable Object and
  retention/format migration.
- No organization/team hierarchy in Flaxia: keep grants scoped to
  account/person plus built-in plugins.
