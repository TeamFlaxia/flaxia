# Flaxia Wisp Proxy

- Status: MVP implemented (2026-12-27)
- Service: `flaxia-wisp` (`wisp-worker/`), custom domain `wisp.flaxia.app`
- Endpoints: `wss://wisp.flaxia.app/?ticket=...` (trailing slash per Wisp spec),
  `https://wisp.flaxia.app/health`, `https://wisp.flaxia.app/llm/<provider>/...`

## 1. Purpose

Flaxia runs its own Wisp proxy for Theia (and any future wasm guest) instead of
depending on `wss://wisp.unkernel.dev:6680/`. Wisp multiplexes TCP (and optionally
UDP) sockets over one WebSocket connection; the unkernel guest uses it as its
network backend.

Privacy note shown to users: the proxy can see destination hostnames and
plain-HTTP traffic; TLS from the guest stays end-to-end. Hostnames are not
logged in normal operation.

The same Worker also hosts the experimental **model API forwarder** used by
Theia's BYOK adapters (OpenCode Go, CommandCode, OpenRouter, BYOM); see
section 10.

## 2. Protocol compatibility

The unkernel client (`js/core/net-wisp.ts`) implements **Wisp v1**:

- WebSocket binary frames; no subprotocol negotiation; server does not send
  `INFO`.
- Packet format: `type: u8` + `streamId: u32 LE` + `payload`.
- Opcodes:
  - `0x01 CONNECT`: `streamType u8 (1=TCP, 2=UDP)`, `port u16 LE`,
    `hostname` (UTF-8, rest of payload, no NUL);
  - `0x02 DATA`: raw bytes;
  - `0x03 CONTINUE`: `bufferRemaining u32 LE` (per-stream packet credit, TCP
    only);
  - `0x04 CLOSE`: `reason u8`.
- Handshake: the **server opens by sending `CONTINUE` on stream 0** with the
  initial credit (u32 LE). The client starts its first stream at id 1 and waits
  up to 10 s for that packet. There is no `INFO`, no stream-open
  acknowledgement, and no half-close (FIN is not forwarded).
- Stream IDs are chosen by the client. `0` is reserved for the handshake.
- DNS is not part of Wisp v1: the client maps names into `198.18.0.0/15` and
  puts the original hostname in `CONNECT`; the server resolves the name and
  connects. IPv4 literals pass through.
- Credit is counted in **DATA packets**, not bytes. The client decrements credit
  per DATA packet (up to 64 KiB coalesced) and stops when it reaches 0 until
  another `CONTINUE` arrives.
- UDP streams (`type 2`) have no credit; the client sends one DATA per datagram.
- Reference client behaviour: `js/core/net-wisp.ts`; reference fake server in
  unkernel `test/net-helpers.ts:178-217` (`withWisp()`).
- Wisp v2.1 (INFO packet, `Sec-WebSocket-Protocol` negotiation, extensions) is
  out of scope for the MVP. If the client ever negotiates v2, this server can be
  extended later; today a v1 client must be assumed even when the header is
  present.

## 3. Deployment architecture

- New deploy unit `wisp-worker/` in this repository, following the existing
  multi-worker convention (`wrangler.worker.toml`, `multiplayer-worker/`,
  `do-worker/`): its own `wrangler.toml`, `src/index.ts`, and a
  `deploy:wisp` script in `package.json`.
- Worker files (MVP):
  - `wisp-worker/wrangler.toml` — `name = "flaxia-wisp"`, `main = "src/index.ts"`,
    `compatibility_date = "2026-06-02"`, custom domain route
    `{ pattern = "wisp.flaxia.app", custom_domain = true }`, vars `ENVIRONMENT`
    and `WISP_ALLOWED_ORIGINS`, secret `WISP_TICKET_SECRET`
    (`npx wrangler secret put WISP_TICKET_SECRET --config wisp-worker/wrangler.toml`);
  - `wisp-worker/src/index.ts` — fetch router (`/`, `/health`, `/llm/*`),
    WebSocket upgrade auth, `connect()` from `cloudflare:sockets`;
  - `wisp-worker/src/wisp.ts` — dependency-injectable session runtime (flow
    control, FIFO socket pumps, limits);
  - `wisp-worker/src/protocol.ts` — Wisp v1 packet codec and close reasons;
  - `wisp-worker/src/policy.ts` — destination policy and BYOM URL validation;
  - `wisp-worker/src/llm.ts`, `wisp-worker/src/origin.ts` — LLM forwarder and
    origin/CORS allowlist;
  - `shared/wisp-ticket.ts` (HMAC ticket) and `functions/api/routes/theia.ts`
    (`POST /api/theia/wisp-ticket`, mounted at `/api/theia`).
- Workers runtime features used:
  - inbound WebSocket via `fetch()` + `new WebSocketPair()` returning
    `new Response(null, { status: 101, webSocket })` (same pattern as the
    existing DOs and `/api/ws/*`);
  - outbound TCP via `connect()` from `cloudflare:sockets`; each open socket
    counts toward the Worker's simultaneous-connection limit.
- Use a current compatibility date/flags for this new worker (at least as new as
  `wrangler.worker.toml`); the Pages project's older date does not apply.
- No Durable Object is required for MVP stream multiplexing: state is per
  WebSocket connection in the isolate. If cross-connection quota coordination
  becomes necessary, add a DO/KV-backed limiter.
- Route: `wisp.flaxia.app/*` attached to this Worker (custom domain / routes);
  DNS + Cloudflare config is an ops step in `docs/deployment.md`.

## 4. Authentication and origin checks

- Before upgrading, the Worker requires a **session Wisp ticket** issued by
  the main Flaxia app to the signed-in user: `POST /api/theia/wisp-ticket`
  (session-authenticated via `requireAuth`, 30 requests / 60 s per user with a
  fail-closed rate limit; returns `{ ticket, expiresAt, ttlSeconds: 43200,
  wispUrl, llmBaseUrl }`). The ticket is
  `v1.<payload-b64url>.<sig-b64url>` — HMAC-SHA256 over the payload with the
  shared `WISP_TICKET_SECRET` — with payload
  `{ sub: userId, aud: 'theia', iat, exp }` in Unix seconds. **TTL is
  43200 s (12 h)**: Theia embeds the ticket in the guest's Wisp server URL at
  kernel boot, and unkernel's Wisp client reconnects with that same static URL
  and has no ticket-refresh hook, so the earlier 300 s TTL broke reconnects
  after 5 minutes with HTTP 401 `wisp_unauthorized` (the guest still mapped DNS
  locally but every TCP connect stalled). One 12 hour ticket covers a whole
  workspace session; tickets stay user-bound, origin-gated and subject to the
  destination/egress policy below. `expiresAt` is Unix seconds. Missing secret
  → 503 `{ error: 'wisp_ticket_unconfigured' }`. The Worker verifies it with
  the same shared secret and rejects invalid/expired/missing tickets with HTTP
  401 `{ error: 'wisp_unauthorized' }`.
- WebSocket upgrade passes the ticket as the **`?ticket=` query parameter**
  (`wss://wisp.flaxia.app/?ticket=...`); browsers cannot add custom headers to a
  WebSocket handshake. The LLM forwarder uses **`X-Flaxia-Ticket`** (section 10).
- Check the WebSocket `Origin` header against an allowlist: production Flaxia
  origins from `WISP_ALLOWED_ORIGINS` (comma-separated,
  `https://flaxia.app,tauri://localhost,http://tauri.localhost,https://tauri.localhost,https://localhost,capacitor://localhost`),
  plus localhost origins when `ENVIRONMENT` is `development` or `test`. The
  list includes the native app origins — Tauri (`tauri://localhost`,
  `http://tauri.localhost`, `https://tauri.localhost`), Capacitor Android
  (`https://localhost`) and Capacitor iOS (`capacitor://localhost`) — because
  native WebViews send their app-scheme `Origin`. Custom-scheme URLs have an
  opaque `URL.origin` (`'null'`), so the check canonicalizes scheme + host
  itself and requires exact-string origin equality (no path, query, fragment,
  credentials or trailing slash). Reject missing/other origins before upgrade
  with HTTP 403 `{ error: 'origin_forbidden' }`. Tickets are never logged.
- Wisp v1 has no in-protocol authentication; the upgrade check is the only gate.
  Do not rely on client-side policy (`policyBackend`) for server protection.
- Unauthenticated clients never reach `connect()`.

## 5. Destination policy

Default policy: **allow outbound internet TCP**, with safety blocks.

Blocked / refused:

- Cloudflare IP ranges (also blocked by the runtime);
- port 25 (the runtime forbids it; in addition, no SMTP proxying);
- loopback, link-local, private, CGNAT, multicast/broadcast, and cloud metadata
  destinations (after hostname resolution; reject IP literals in these ranges),
  to prevent SSRF against internal services;
- invalid ports (0) and empty/malformed hostnames → `CLOSE 0x41`;
- UDP streams (`type 2`) → immediately `CLOSE 0x48` (Workers cannot open
  outbound UDP sockets; do not call `connect()` for them).

The MVP implements these defaults in `wisp-worker/src/wisp.ts` (session) and
`wisp-worker/src/policy.ts` (destination policy):

- initial credit 64 packets on stream 0 (`CONTINUE(0, 64)`);
- replenish credit with `CONTINUE(streamId, 64)` after every 16 received DATA
  packets;
- max streams per WebSocket: 64 (`CLOSE 0x49`);
- per-stream client→socket FIFO queue cap: 1 MiB (`CLOSE 0x49`);
- max accepted DATA payload: 64 KiB (`CLOSE 0x41`), socket→client chunks are
  split into ≤ 64 KiB packets;
- connect timeout: 10 s (`CLOSE 0x43`); `opened` rejection/error mapping as in
  section 5;
- policy also blocks single-label hostnames, IPv4-mapped/NAT64/6to4 private
  IPv4, and documentation/reserved IPv6 ranges.

Connection failures map to Wisp close reasons on the stream:

- unreachable/DNS failure → `0x42`; connect timeout → `0x43`; refused →
  `0x44`; blocked by policy → `0x48`; throttled → `0x49`; transfer idle timeout →
  `0x47`; other network error → `0x03`.

Limits (tunable constants; documented in code):

- max streams per WebSocket connection (start ~64);
- max packet size accepted from client (guard > 64 KiB, close stream `0x41`);
- per-stream FIFO buffer cap and idle timeout; WebSocket idle timeout;
- ticket issuance is rate-limited per user (30 requests / 60 s, fail-closed) so
  new connections cannot be minted without bound; per-connection stream,
  packet, queue and connect-timeout limits are enforced above;
- per-account concurrent connection/stream quotas coordinated across isolates
  (DO/KV) are follow-up work; the authenticated user id from the ticket is
  available for that;
- optional environment config for extra allow/deny entries.

The policy lives in a testable module separate from the WebSocket plumbing.

## 6. Flow control and implementation notes

- On connection: immediately send `CONTINUE(stream 0, initialCredit)` with a
  server-chosen initial credit (e.g. 64 packets; keep it modest — it is a packet
  credit, not bytes).
- On `CONNECT`:
  - validate stream type/port/hostname, policy check;
  - resolve/connect via `connect({ hostname, port })`; use the `opened` promise
    with a timeout for error mapping;
  - start a reader loop pumping socket chunks to `DATA` packets for that stream.
- On `DATA` (TCP):
  - append to the stream's FIFO queue; write to the socket writer while
    respecting backpressure;
  - replenish client credit with `CONTINUE` packets (e.g. after every N received
    DATA packets and/or when the queue drains) so the client never stalls.
- On `DATA` (UDP): refused at CONNECT; ignore if received.
- On `CLOSE`: close the socket/writer for that stream; remove state.
- On socket EOF/error: send `CLOSE` with the mapped reason (unless the client
  already closed).
- On WebSocket close/error: abort and close all sockets.
- Never block the whole connection on one stream's backpressure; keep per-stream
  queues independent.
- Payload logging is off. Keep counters (streams opened, bytes, failures) for
  observability without hostnames.
- Binary WebSocket frames: Workers/workerd delivers server-side binary messages
  as `Blob` by default (WHATWG `binaryType = 'blob'`), not `ArrayBuffer`. The
  Worker sets `binaryType = 'arraybuffer'` when supported and still normalizes
  `Blob`/`ArrayBuffer`/any `ArrayBufferView` to `Uint8Array` through
  `wisp-worker/src/socket-message.ts`; conversions are awaited inside the
  serialized message chain so `CONNECT`/`DATA` frames keep arrival order.
  Dropping `Blob` frames leaves the opening `CONTINUE` delivered while every
  TCP stream hangs (synthetic DNS + optimistic TCP in the guest).

## 7. Client integration

- Theia runtime uses `wispBackend("wss://wisp.flaxia.app/")`; keep the URL in the
  Theia config (`COMPUTERS_*` equivalents) with a dev/test override.
- Theia resolves the Wisp ticket at boot with bounded retries (3 attempts):
  408, 429, 5xx, network failures and unreadable or ticket-less responses are
  retried; `Retry-After` is honoured (clamped to 2 s), otherwise backoff is
  exponential (250 ms doubling, capped at 2 s). If a ticket still cannot be
  obtained, the runtime logs and surfaces a user notice
  (`Wisp ticket unavailable…`) and boots with the bare server URLs instead of
  silently leaving the guest with DNS but no TCP.
- `policyBackend` on the client remains as an extra local guard.
- CSP: `connect-src` already allows `wss:`; verify no CSP change is needed and
  keep `tests/csp-hashes.test.ts` passing.
- While migrating, the old public `wss://wisp.unkernel.dev:6680/` remains a
  configurable fallback only for development; production default is the Flaxia
  proxy once verified.

## 8. Testing

- Unit tests (implemented): `tests/wisp-protocol.test.ts`,
  `tests/wisp-policy.test.ts`, `tests/wisp-session.test.ts`,
  `tests/wisp-origin.test.ts`, `tests/wisp-socket-message.test.ts`,
  `tests/wisp-ticket.test.ts`, `tests/wisp-llm.test.ts`,
  `tests/wisp-deploy-config.test.ts` — run with `npm run test:wisp` (no
  `cloudflare:sockets` in the test import graph). Coverage: packet codec,
  credit accounting, FIFO ordering, close-reason mapping, destination policy
  (private/metadata/port/IP literals), origin allowlist (including native app
  custom schemes), binary frame extraction (Blob/ArrayBuffer/views), BYOM URL
  validation, ticket signing/verification, ticket route issuance, forwarder
  upstream/header/CORS rules.
- Worker integration: WebSocket upgrade auth (missing/invalid/expired/valid),
  origin rejection, CONNECT to a local test TCP server (via test harness),
  DATA echo, CONTINUE replenishment, UDP refusal, stream/connection limits.
- End-to-end (implemented): `tests/wisp-e2e.mjs` (`npm run test:wisp:e2e`)
  spawns a real local Worker under `wrangler dev --local` (workerd), mints a
  real ticket with the shared secret, checks 401/403 auth rejections, then
  opens a Wisp WebSocket with the allowed Origin, consumes the opening
  `CONTINUE(stream 0, credit 64)`, sends `CONNECT`/`DATA` for
  `example.com:80` and asserts an `HTTP/1.1 200` DATA response over the real
  Worker TCP socket (requires outbound internet on the CI runner). Runs in the
  `.github/workflows/ci.yml` `wisp-e2e` job together with `npm run test:wisp`;
  it reproduces the Blob-frame regression that unit tests miss.
- Future: unkernel `wispBackend` client against the worker (or a test adapter)
  — `withWisp()`-style tests, plus an Alpine guest test (`apk`/curl via Wisp)
  in a browser test environment.
- Forwarder tests (section 10): upstream allowlist rejects unknown providers,
  ticket/origin checks, header injection (`x-opencode-session` /
  `CommandCode-Session-Id`), user-key passthrough without logging, SSE streaming
  passthrough, and destination-policy/SSRF blocks for BYOM.
- Run existing repo tests (`npm test`, CSP/deploy-config guards) after
  integration.

## 9. Operations

- Deploy: `wisp-worker/` with its own wrangler config (`npm run deploy:wisp`),
  deployed automatically by the `deploy-wisp` job in
  `.github/workflows/deploy.yml` on main and `workflow_dispatch`.
- Secrets/vars: ticket verification secret (or D1/service binding), origin
  allowlist, policy overrides, rate-limit constants.
- Observability: Workers logs/metrics; alert on connect failure rate and limits.
- Rollout: verify against Theia; switch Theia's default Wisp URL; keep the
  public unkernel.dev endpoint only as a documented dev fallback; remove once
  stable.

## 10. Experimental model forwarder (LLM API proxy)

The same `wisp-worker` exposes an **experimental** HTTPS forwarder for Theia's
BYOK model adapters: OpenCode Go, CommandCode, OpenRouter, and BYOM. This is the
"model traffic goes through Wisp" path for the browser-based agent harness; it is
gated behind the experimental flag and is separate from the Wisp TCP proxy.

- Endpoint shape: `https://wisp.flaxia.app/llm/<provider>/...` (provider path
  segments map to the provider's API family), GET/POST passthrough (including
  the `/models` list fetches used by the Theia composer model picker) with CORS
  preflight (`OPTIONS`). Unknown provider paths return 404. CORS is limited to
  Flaxia origins from `WISP_ALLOWED_ORIGINS` (including the native app origins in
  section 4; exact `Access-Control-Allow-Origin`,
  `Access-Control-Allow-Credentials: true` for exact allowed origins,
  `Vary: Origin`, `Access-Control-Allow-Headers` including `Authorization`, `Content-Type`,
  `Accept`, `X-Flaxia-Ticket`, `X-Flaxia-Session`, `X-Flaxia-Upstream-Base`
  and the provider headers).
- Auth: the same session Flaxia ticket as the Wisp upgrade, sent as the
  **`X-Flaxia-Ticket`** header (shares the 43200 s / 12 h session lifetime;
  user-bound + origin allowlist + egress policy; see section 4), plus the `Origin`
  allowlist (including the native app origins listed in section 4). Missing
  secret → 503 `{ error: 'wisp_ticket_unconfigured' }`;
  missing/invalid/expired ticket → 401 `{ error: 'wisp_unauthorized' }`;
  disallowed/missing origin → 403 `{ error: 'origin_forbidden' }`. The `userId`
  from the ticket is available for rate limits. No anonymous use.
- Session ID: every model and `/models` catalog request from the client carries a
  non-empty **`X-Flaxia-Session`** header (stable per Theia thread, e.g.
  `theia-agent:<threadId>`; a stable per-tab fallback otherwise). The worker
  never forwards `X-Flaxia-*` headers upstream and never logs session IDs; it
  maps them (or a per-user fallback derived from the verified ticket) into the
  provider-specific session header.
- Key handling: the client sends the vault-decrypted provider key per request
  (e.g. upstream `Authorization: Bearer <user key>`). The worker forwards it and
  never stores or logs keys, bodies, or responses; Flaxia-specific headers are
  stripped before forwarding; no response caching.
- Presets / allowlisted upstreams (first path segment after `/llm/`):
  - **`opencode-go`** → `https://opencode.ai/inference/go/...` (e.g.
    `/openai/v1/chat/completions`, `/anthropic/v1/messages`); always forwards
    `x-opencode-session` (precedence: explicit client `x-opencode-session` >
    `X-Flaxia-Session` > verified-ticket user fallback `flaxia-user-<userId>`)
    and sets `User-Agent: Flaxia-Theia/0.1`.
  - **`commandcode`** → `https://api.commandcode.ai/provider/v1/...`
    (`/chat/completions`, `/responses`, `/messages`); always forwards
    `CommandCode-Session-Id` (precedence: explicit client
    `CommandCode-Session-Id` > `X-Flaxia-Session` > verified-ticket user
    fallback `flaxia-user-<userId>`).
  - **`openrouter`** → `https://openrouter.ai/api/v1/...` (`/chat/completions`,
    `/responses`, `/models`); sets `HTTP-Referer` to the allowed request origin
    (fallback `https://flaxia.app`) and `X-OpenRouter-Title: Flaxia Theia`.
  - **`byom`** → arbitrary HTTPS OpenAI-compatible (and optionally
    Anthropic-compatible) base URL supplied in the **`X-Flaxia-Upstream-Base`**
    header; validated as HTTPS only, no credentials, no query/hash, no path
    traversal, public destination per section 5 policy after parsing/resolution,
    with the normalized base path preserved. The final target must stay on that
    origin and under the base path. Invalid/unsafe bases return 400/403.
    Guest-local endpoints are not routed through this path.
- Forwarding: requests forward `Authorization`, `Content-Type`, `Accept` and the
  provider-appropriate headers above; all `X-Flaxia-*` headers and `Cookie` are
  stripped before forwarding. The request body is capped at 2 MiB (declared
  `Content-Length` and streaming read) → 413 `request_too_large`. Upstream
  redirects are not followed (502 `upstream_redirect_blocked`); upstream fetch
  failures return 502 `{ error: 'upstream_failure' }` without secrets. Upstream
  429 responses pass through (including `Retry-After`). Streaming: pass
  SSE/streaming response bodies through unchanged without buffering; copy only
  safe response headers (`Content-Type`, `Retry-After`), add CORS headers and
  `Cache-Control: no-store`, and drop `Set-Cookie`/hop-by-hop headers; no
  response caching.
- Limits: 2 MiB request body cap, upstream redirect blocking, streaming
  passthrough and upstream 429 passthrough are enforced now. Per-user LLM
  request-rate and concurrency caps are follow-up alongside the Wisp
  per-account quotas; the ticket issuance endpoint is rate-limited per user
  today. Metrics count requests per provider/user without hostnames, keys, or
  bodies.
- Reference-informed refinements (future; see `docs/theia-references.md` §3 and
  §5): route-specific call-policy presets (cache/reasoning/usage/refusal/size
  limits), error classification with bounded backoff and fallback after three
  consecutive overloads (not on 429), token-usage accounting, and signed
  short-lived model passes so future background agents never hold provider
  keys. The MVP keeps per-request BYOK forwarding from the Vault-backed browser
  client.
- Rollout: provider presets and this forwarder are labeled experimental in
  Theia settings; the forwarder can later move into Pages or stay here depending
  on load.
