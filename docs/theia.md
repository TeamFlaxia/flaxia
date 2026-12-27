# Flaxia Theia

- Status: design draft (2026-12-27)
- Page: `/theia`
- Scope: an in-browser Alpine Linux agent workspace that replaces Flaxia Computers.

> Naming note: Flaxia already has a separate product named Theia
> (`TeamFlaxia/theia`, the Crowd-backed diffusion language-model chat service).
> This document describes an independent workspace feature. In code and docs where
> ambiguity matters, call it **Theia Workspace**; it shares no runtime or data with
> `TeamFlaxia/theia`.

## 1. Goals

- Give each Flaxia account a browser-accessible **Alpine Linux** environment
  (`Alpine 3.24.4 aarch64`, via unkernel) on `/theia`.
- Make it an **agent workspace** in the spirit of DeepSeek Harness and OpenMuse:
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
- Kernel start: `createKernel({ distro, net, mounts, worker: true, cpus, ... })`.
  The browser must self-host the distro image; GitHub release assets are not
  CORS-fetchable.
- Distro image: build `alpine.erofs` with unkernel's Alpine distro build
  (`guest/build.sh distro alpine`, wrapped by `packages/flaxia-theia/image/build.sh`
  and kept in step with the pinned unkernel ref). Publish it to R2 bucket
  `flaxia-content` under a `theia/` prefix and serve it via a Range-capable
  endpoint (e.g. `/theia/alpine.erofs`, adapting the former
  `src/routes/computers/debian.erofs/+server.ts` proxy pattern).
- Guest integration:
  - files/workspace: 9p over vsock (`vm.mount()`, `MemoryFs`/custom `Fs`);
  - terminal/processes: vsock pty and `execSubprocess`/`vm.connect()`;
  - networking: Wisp v1 through `wss://wisp.flaxia.app/` (see `docs/wisp.md`).
    UDP streams are unavailable on Cloudflare Workers and are refused by the
    proxy; no Wisp DNS (the guest uses the 198.18.0.0/15 placeholder range and
    the proxy resolves hostnames).
- Persistence:
  - account-scoped Alpine data disk stored in R2, with an OPFS local cache for
    speed (reuse the kwsparse/disk approach from the retired Computers feature);
  - disk reset / versioning is user-visible;
  - session history and plugin state for the MVP live client-side (IndexedDB,
    scoped to the user id) behind a session-store plugin; server-side sync is
    later.

## 3. UI

- Route: `src/routes/theia/+page.svelte`, auth-gated like other private pages,
  listed in `PRIVATE_ROUTE_IDS`, added to `src/lib/router.ts` (`RouteView`),
  `src/lib/page-title.ts`, command palette, and locales.
- Hidden behind the experimental-features flag at first
  (`src/lib/nav-items.ts`, `src/lib/settings.ts`).
- Layout: agent/session rail on the left, Alpine work surface in the centre
  (terminal, file editor, preview/browser), tools/artifacts/mail/search panels on
  the right. Use `flaxia-render` + `src/lib/layout/` boxes and the Flaxia design
  language (`@flaxia/design-language`). Add `src/lib/svelte/theia` to
  `design.config.json` scan lists so `npm run check:design` covers it. Do not
  revive the XP skin.
- The workspace must be embeddable in the 3-column shell without breaking the
  route-scoped isolation rules.

## 4. Plugin harness (in-house, lightweight)

"Everything is a plugin" in the DeepSeek Harness sense, scoped to what Flaxia
needs and built on SvelteKit/browser primitives (no Node runtime):

- plugin kinds: **model adapter**, **tool**, **skill**, **panel**, **command**,
  **session store**, **subagent**;
- registry with typed manifest (id, title, capabilities, permissions) loaded at
  runtime; built-ins are registered the same way as third-party plugins;
- agent loop: stream model output, tool calls, abort/cancel, traces; subagents
  run nested loops with their own tool permissions;
- permissions: per-tool policy (`read-only` / `ask` / `allow`) evaluated in the
  client; tools that touch Flaxia account data or the guest ask by default;
- trace/timeline UI visible to the user, with "take over" controls on the guest;
- model adapters support **BYOK** (section 7); the agent runtime runs in the
  browser (where vault keys and vault-only E2EE data can be handled), not in the
  Worker.

### MVP plugins

- **Dev**: shell tool (guest via vsock), file read/write/edit
  (9p workspace mount), simple editor + terminal panel, preview/run recipe,
  package installs through Alpine `apk`.
- **Flaxia Mail**: section 5.
- **Search**: section 6.
- **Video**: empty slot + manifest only; UI disabled until implemented.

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
  mail send flow already sends (sealed payloads).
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

## 7. Models: BYOK + experimental providers via Wisp

- Users provide their own API keys. Keys are stored **encrypted in the Personal
  Vault** on the client; no Flaxia server stores or logs keys.
- Model calls go through the **wisp-worker LLM forwarder** (experimental;
  `https://wisp.flaxia.app/llm/...`, see `docs/wisp.md` section 10):
  - the browser agent runtime sends the vault-decrypted key per request;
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
    `/anthropic/v1/messages`); Bearer key; send a stable `x-opencode-session`
    per conversation and an identifying User-Agent (OpenCode Go requires coding
    agent traffic to identify itself).
  - **CommandCode**: OpenAI-compatible base
    `https://api.commandcode.ai/provider/v1` (`/chat/completions`,
    `/responses`), Anthropic Messages `/messages`; Bearer key; send
    `CommandCode-Session-Id` per conversation.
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
  from presets plus optional `/models` fetch.
- Model adapters are plugins, so providers/models/base URLs can be added without
  touching the agent loop. OpenAI chat/tool-calling is the baseline shape;
  Anthropic Messages adapters are needed for OpenCode Go / CommandCode models
  that expose that family.
- Failures (missing key, vault locked, rate limit, provider error) surface in
  the agent UI.

## 8. Security and constraints

- `allow-same-origin` is permanently banned on all iframes (unchanged).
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

1. **Computers removal** (separate change): delete `/computers` route and UI, the
   Computers libs/packages/tests/docs/screenshots, `wland`/`xp.css`/`@wterm`
   usage, and Computers-specific headers/CSP/locales/config; keep `unkernel` and
   capture the reusable R2-range/disk/terminal patterns before deleting.
2. **Wisp proxy**: implement `wisp-worker/` on `wisp.flaxia.app`; see `docs/wisp.md`.
3. **Theia MVP**: `/theia` route + Alpine boot + terminal/file workspace + plugin
   harness + Dev plugin + BYOK forwarder + Mail embed/tools + Search tools; tests
   include unit tests for harness/permissions and browser tests for boot; keep
   experimental flag until stable.
4. **Later**: video plugin (reuse `src/lib/editor/*`), snapshots/rewind,
   cross-device sync, additional plugins.

## 10. Open items

- Final visual layout/component breakdown for the workspace shell.
- Whether to expose Wisp proxy policy controls in Settings (per-account allowlist
  preview) once usage patterns are known.
- Session sync semantics across devices (after MVP).
