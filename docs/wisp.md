# Flaxia Wisp Proxy

- Status: design draft (2026-12-27)
- Service: `flaxia-wisp` (`wisp-worker/`), custom domain `wisp.flaxia.app`
- Endpoint: `wss://wisp.flaxia.app/` (trailing slash per Wisp spec)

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

- Before upgrading, the Worker requires a **short-lived Wisp ticket** issued by
  the main Flaxia app to the signed-in user (e.g.
  `POST /api/theia/wisp-ticket`, session-authenticated, returns an HMAC-signed
  ticket bound to `userId` + expiry, ~60 s). The Worker verifies it with a
  shared secret binding (or D1 lookup) and rejects invalid/expired/missing
  tickets with HTTP 401/403 `{ error: 'wisp_unauthorized' }`.
- Check the WebSocket `Origin` header against an allowlist: production Flaxia
  origins, configured preview/local development origins. Reject others before
  upgrade.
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

Connection failures map to Wisp close reasons on the stream:

- unreachable/DNS failure → `0x42`; connect timeout → `0x43`; refused →
  `0x44`; blocked by policy → `0x48`; throttled → `0x49`; transfer idle timeout →
  `0x47`; other network error → `0x03`.

Limits (tunable constants; documented in code):

- max streams per WebSocket connection (start ~64);
- max packet size accepted from client (guard > 64 KiB, close stream `0x41`);
- per-stream FIFO buffer cap and idle timeout; WebSocket idle timeout;
- per-account concurrent connections + connect rate limits (driver user id from
  ticket); reject excess with `0x49` / HTTP 429;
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

## 7. Client integration

- Theia runtime uses `wispBackend("wss://wisp.flaxia.app/")`; keep the URL in the
  Theia config (`COMPUTERS_*` equivalents) with a dev/test override.
- `policyBackend` on the client remains as an extra local guard.
- CSP: `connect-src` already allows `wss:`; verify no CSP change is needed and
  keep `tests/csp-hashes.test.ts` passing.
- While migrating, the old public `wss://wisp.unkernel.dev:6680/` remains a
  configurable fallback only for development; production default is the Flaxia
  proxy once verified.

## 8. Testing

- Unit tests: packet codec, credit accounting, FIFO ordering, close-reason
  mapping, destination policy (private/metadata/port/IPLiterals), ticket
  signing/verification.
- Worker integration: WebSocket upgrade auth (missing/invalid/expired/valid),
  origin rejection, CONNECT to a local test TCP server (via test harness),
  DATA echo, CONTINUE replenishment, UDP refusal, stream/connection limits.
- End-to-end: unkernel `wispBackend` client against the worker (or a test
  adapter) — `withWisp()`-style tests, plus an Alpine guest test (`apk`/curl via
  Wisp) in a browser test environment.
- Forwarder tests (section 10): upstream allowlist rejects unknown providers,
  ticket/origin checks, header injection (`x-opencode-session` /
  `CommandCode-Session-Id`), user-key passthrough without logging, SSE streaming
  passthrough, and destination-policy/SSRF blocks for BYOM.
- Run existing repo tests (`npm test`, CSP/deploy-config guards) after
  integration.

## 9. Operations

- Deploy: `wisp-worker/` with its own wrangler config; add `deploy:wisp` to
  `docs/deployment.md` and package scripts.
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
  segments map to the provider's API family), POST/GET passthrough. Unknown
  provider paths are rejected. CORS is limited to Flaxia origins.
- Auth: same short-lived Flaxia ticket as the Wisp upgrade (e.g.
  `X-Flaxia-Ticket` header), plus `Origin` allowlist; `userId` from the ticket
  is used for rate limits. No anonymous use.
- Key handling: the client sends the vault-decrypted provider key per request
  (e.g. upstream `Authorization: Bearer <user key>`). The worker forwards it and
  never stores or logs keys, bodies, or responses; Flaxia-specific headers are
  stripped before forwarding; no response caching.
- Presets / allowlisted upstreams:
  - **OpenCode Go** → `https://opencode.ai/inference/go/...` (e.g.
    `/openai/v1/chat/completions`, `/anthropic/v1/messages`); inject/forward the
    stable `x-opencode-session` per conversation and an identifying
    `User-Agent` (OpenCode Go expects coding-agent clients to identify
    themselves).
  - **CommandCode** → `https://api.commandcode.ai/provider/v1/...`
    (`/chat/completions`, `/responses`, `/messages`); preserve/set
    `CommandCode-Session-Id` per conversation.
  - **OpenRouter** → `https://openrouter.ai/api/v1/...` (`/chat/completions`,
    `/responses`); optional `HTTP-Referer` (Flaxia origin) and
    `X-OpenRouter-Title: Flaxia Theia`.
  - **BYOM** → arbitrary HTTPS OpenAI-compatible (and optionally
    Anthropic-compatible) base URL; the destination policy below applies after
    DNS resolution (block private/loopback/link-local/metadata/etc.) so the
    forwarder cannot be used for SSRF. Guest-local endpoints are not routed
    through this path.
- Streaming: pass SSE/streaming responses through without buffering the body;
  apply request/response timeouts and a max size for non-streaming bodies.
- Limits: per-account requests/minute and concurrency caps, request body size
  limit; excess → HTTP 429 surfaced in the agent UI. Metrics count requests per
  provider/user without hostnames, keys, or bodies.
- Rollout: provider presets and this forwarder are labeled experimental in
  Theia settings; the forwarder can later move into Pages or stay here depending
  on load.
