You are a senior engineer associate with Flaxia.

# Flaxia

SNS where posts are living, interactive applications. "Twitter with Flash inside" — spiritual successor to Adobe Flash.

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Cloudflare Pages + Workers (edge-first, no Node.js server) |
| API | Hono (`hono/cloudflare-pages`), mounted from `functions/api/[[route]].ts` |
| Frontend | SvelteKit 5 with SSR (`@sveltejs/adapter-cloudflare`) |
| Database | Cloudflare D1 (SQLite) |
| Storage | Cloudflare R2 |
| KV | Cloudflare KV (game cache) |
| Auth | Custom session-based (cookie + D1 sessions) |
| Payments | Stripe (subscriptions; Flaxia+ only) |
| Queues | Cloudflare Queues (ActivityPub delivery) |
| Languages | TypeScript strict mode (ES2022) |

Package manager: the repo targets Node.js 22. Use `npm` for the documented
scripts (`package.json` has a `packageManager: pnpm` field, but all scripts and
CI run with npm).

## Architecture (Two-Origin Model)

| Origin | Purpose |
|---|---|
| `flaxia.app` (main Pages) | SNS UI, API, timeline, database |
| `sandbox.flaxia.app` (sandbox) | Executes untrusted post content in isolated iframes |

### Key Rules
- `allow-same-origin` is **permanently banned** on all iframes
- All cross-origin communication via typed postMessage bridge (`src/lib/bridge.ts`)
- ZIP/SWF/HTML5 games run inside sandboxed iframes using blob URLs

## Project Structure

```
/
├── functions/                 # Server modules (bundled into the adapter's _worker.js)
│   ├── api/[[route]].ts       # Thin Hono router that mounts route modules
│   ├── api/routes/*.ts        # Feature routers (posts, media, stamps, ...)
│   ├── api/billing/[[route]].ts  # Stripe subscription checkout/webhook/portal
│   ├── api/market/checkout.ts    # Flax-market checkout (backend only)
│   └── lib/                   # Server-side helpers (auth, billing, crowd, ...)
├── src/                       # SvelteKit app
│   ├── routes/                # Pages (+page.svelte) and endpoints (+server.ts)
│   ├── hooks.server.ts        # Security headers, locale bootstrap, AP redirects
│   ├── components/            # Legacy DOM factories used by the Svelte cards
│   ├── lib/render/            # App re-export boundary for flaxia-render
│   ├── lib/layout/            # Reserved layout boxes (.fx-box)
│   ├── lib/                   # Utilities (i18n, bridge, zip, settings, ...)
│   └── types/                 # TypeScript type definitions
├── public/                    # Static assets + locales/{en,ja}.json
├── _headers / _redirects      # Pages static headers/redirects (project root)
├── packages/                  # In-app SDK bundles built with Vite (no npm publish)
│   ├── flaxia-render/          # flaxia-render — fine-grained UI renderer
│   ├── game-sdk/              # @flaxia/game-sdk — Flaxia Game API wrapper (canonical)
│   ├── multiplayer/           # @flaxia/multiplayer — deprecated alias of game-sdk
│   └── capture/               # @flaxia/capture — capture bridge injected into games
├── sandbox/                   # Sandbox origin (fresh-bridge.js)
├── migrations/                # D1 migrations (SQL, applied in order)
├── tests/                     # Node native test suites (*.test.ts)
├── AGENTS.md                  # This file (OpenCode reads this)
├── CLAUDE.MD                  # Claude Code guidance (separate, update manually)
└── docs/                      # Developer documentation (see docs/billing.md)
    └── developer/             # External developer docs (Game API, SDK, REST API, publishing)
```

> **Cloudflare Pages + adapter-cloudflare.** The adapter compiles the app into a
> single `_worker.js`; Cloudflare Pages ignores the root `functions/` directory
> when that file exists. `functions/` therefore holds server modules that are
> *imported* by `src/routes/**/+server.ts` and `src/hooks.server.ts`, not
> file-routed Pages Functions. New HTTP endpoints go in `src/routes/**/+server.ts`;
> new server helpers can live in `functions/lib/` or `src/lib/server/`.


## Code Conventions
- TypeScript strict mode — no `any` escape hatches
- Functions only (no class components)
- File naming: `kebab-case` for files, `PascalCase` for exported components/types
- Prepared statements always for D1 queries
- Shared modules for sandbox rendering, R2 uploads, billing — no duplication
- New API routes go in `functions/api/routes/*.ts` and are mounted in `functions/api/[[route]].ts`
- New SNS UI code uses `flaxia-render` (source `packages/flaxia-render/`, app boundary `src/lib/render/index.ts`) and `src/lib/layout/`; `innerHTML` is not a rendering primitive for dynamic content (see `docs/rendering.md`)
- UI colours come from the Flaxia design language (`@flaxia/design-language`, spec in the `flaxia-design-language` repo); do not add raw colour literals. `npm run check:design` enforces it (see `design/README.md`). The package bundles three agent skills under `node_modules/@flaxia/design-language/skills/` — `flaxia-design`, `flaxia-design-review`, `flaxia-design-fix` — discovered via `opencode.jsonc` (`skills.paths`).

## Important Constraints
- Post text: ≤ 200 characters for every stored post
- Payload size: ≤ 10MB (post), ≤ 200MB (ads)
- Global and Following timelines: reverse chronological (`GET /api/posts`). For You: ranked recommendations (`GET /api/posts/recommended`); see `docs/architecture.md`.
- Federation is **outbound-only at the UI level**: ActivityPub delivery/inbox and the signed reply/boost actions stay, but the inbound Federated timeline/Federated tab and remote profile views are removed. Inbound `Create` Notes are kept only as hidden mirrors; inbound Like/Announce still update counters. See `docs/activitypub.md`.
- `allow-same-origin` banned on all iframes
- CSP enforced via HTTP headers (not `<meta>`)
- 3-column layout (nav 200–350px, default 240px via `--flaxia-nav-width`/`--nav-width` tokens / 600px feed / 350px right rail)

## Billing (Stripe)
- Only **Flaxia+** is sold. `flaxia_plus_plus` / `flaxia_sharp` exist in the DB but are not offered.
- Key files: `functions/lib/billing.ts`, `functions/api/billing/[[route]].ts`, `src/components/SettingsPage.ts`.
- Secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_FLXIA_PLUS` (see `docs/billing.md`).
- Never hard-code or log secrets. Webhook events are made idempotent via the `stripe_events` table.

## E2EE (Personal Vault)

Personal data at rest — drafts, private notes, personal settings — is encrypted
in the browser. Posts and media stay plaintext on purpose (ActivityPub,
SSR/SEO, vector search, push need them).

**`docs/e2ee.md` is the spec: code that contradicts it is a bug.**

- Key hierarchy: `password →PBKDF2-SHA256(600k)→ KEK`, `recovery phrase → REK`,
  and a per-device non-extractable key all wrap **VK**; VK wraps one
  `item_key` per item; `item_key` AES-256-GCM-encrypts the payload.
- The server stores only wrapped blobs (`vault_keys`, `device_keys`,
  `vault_items` — migrations `0091`/`0092`) and must never derive, unwrap, or see a
  key, password, or recovery phrase. Enforced by `tests/security-guards.test.ts`.
- Multi-device uses **QR approval**: the joiner publishes an ephemeral X25519
  public key, an unlocked device approves it with VK wrapped under
  X25519+HKDF (`src/lib/vault/pairing.ts`), and both ephemeral secrets are
  discarded afterwards. A session alone can never read VK.
- Enabling/rotating the vault requires an SRP account plus a `current_srp`
  proof; `PUT` is version-checked via `vk_version`.
- A password change must re-wrap VK in the same request (`vault_kek`) or it is
  rejected with 409 `vault_rewrap_required` — an envelope wrapped around the
  old password would be unreachable.
- All new auth code is SRP-6a; the KDF id lives in `users.srp_kdf`
  (`sha256-v1` → `pbkdf2-600k-v2`, migration `0090`) and is an **allowlist**.
- Legacy `POST /api/auth/login` exists only for pre-SRP accounts. Delete it
  when `GET /api/admin/auth-migration` reports `cutoff_reached`.
- `src/lib/srp.ts` and `functions/lib/srp.ts` must stay **byte-identical**
  (`tests/srp-copy.test.ts`).

---

## Commands

```bash
npm run dev           # Flaxia + local Auth (../flaxia-auth); login works
npm run dev:guest     # UI-only dev without Auth (login disabled)
npm run build         # vite build (also builds SDK/capture)
npm run typecheck     # tsc --noEmit
npm run lint          # biome check .
npm run migrate:local # apply D1 migrations locally
npm test              # all test suites (needs dev:test server; see below)
npm run test:render   # renderer/layout unit tests only
npm run test:render:browser  # optional Playwright check (Chromium/Firefox)
npm run build:render  # build flaxia-render (packages/flaxia-render/dist)
npm run test:billing  # billing tests only
```

Tests run against a local server started separately:

```bash
npm run dev:test      # port 8788, ENVIRONMENT=test
npm run test:billing  # in another shell
```

## Detailed Specifications
See `docs/` for architecture, setup, deployment, API, database, and billing documentation. Encryption, key hierarchy, and the plaintext-password retirement are specified in `docs/e2ee.md`. The client renderer, template rules, ownership model, and reserved layout boxes are specified in `docs/rendering.md`. Flaxia Mail (real `@flaxia.app` mail, E2EE boundaries, schema, API, and rollout) is specified in `docs/mail.md`; mail is live, the Worker lives in the `flaxia-mail` repo, and the shared `@flaxia/mail-contract` is vendored as `vendor/flaxia-mail-contract-0.1.1.tgz` (never uploaded to npm). Nothing Flaxia ships is published to npm: distribution is committed `vendor/*.tgz` plus GitHub Release tarball assets, and the Game SDK is served in-sandbox at `/sdk/game.js`. The service/repo topology is in `docs/architecture/service-map.md`.
