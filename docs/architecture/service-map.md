# Service map

- Status: current topology + the approved mail split + cross-cutting secret ownership
- Updated: 2026-11-30
- Related: `TODO.md` (全体プラン / 分割判断基準),
  `docs/architecture/platform-neutrality.md`, `docs/deployment.md`,
  `docs/architecture.md`

Flaxia is one product built from several independently deployed services. The
SNS core (`posts` / `users` / `admin` / feed / ActivityPub) intentionally stays
inside this repository as a monolith; auth, mail, and Crowd are already separate
deploy units with their own repositories. This document records which service
owns which data so a future split (or a rollback) has a fixed reference.

## Repositories

| Repo | Deploy unit / origin | Data ownership (D1 / R2 / KV / DO / queues) | Secrets of note | Deploy trigger | Owner / status |
|---|---|---|---|---|---|
| `flaxia` (this repo) | Pages app `flaxia` → `https://flaxia.app` | D1 `flaxia`, R2 `flaxia-content`, KV `CACHE`, Vectorize `flaxia-posts-768`, queue `activitypub-delivery`, DO namespaces bound from `notif-stream` / `multiplayer-worker` | `MAIL_INTERNAL_SECRET`, `CROWD_API_KEY`, `CROWD_WEBHOOK_SIGNING_SECRET`, `GITHUB_APP_*`, `STRIPE_*`, `VAPID_*` | GitHub Actions `deploy-pages` in `.github/workflows/deploy.yml` after CI on `main` | SNS core; intentionally a monolith |
| `TeamFlaxia/flaxia-auth` | Worker `flaxia-auth` → `https://auth.flaxia.app`; trusted surface `FlaxiaBridge` (bound as `AUTH_SERVICE`) | D1 `flaxia-auth-prod` | Auth/OAuth signing material and the auth-side secrets documented in that repo | `flaxia-auth` CI `deploy` job on `main` | Production credential authority since 2026-10-30 (`AUTH_AUTHORITY_MODE=flaxia-auth`) |
| `TeamFlaxia/flaxia-mail` (new) | Worker `flaxia-mail` + `@flaxia/mail-contract` (vendored tarball `flaxia/vendor/flaxia-mail-contract-0.1.1.tgz`; never uploaded to the npm registry); no `workers.dev` route (Service Binding + Email Routing only) | D1 `flaxia-mail`, R2 `flaxia-mail-content`, queues `flaxia-mail-queue` / `flaxia-mail-dlq` | `MAIL_INTERNAL_SECRET`, `MAIL_THREAD_SECRET` | `flaxia-mail` CI `deploy-worker` job on `main`; contract releases are git-tagged `contract-vX.Y.Z` | Split approved; the Worker has moved out of this repo. Apex cutover 2026-11-07 |
| `TeamFlaxia/flaxia-crowd` | Orchestrator → `https://crowd.flaxia.app` | Crowd-owned orchestration state (not Flaxia D1); `packages/node-native` is a Rust resident node (registration / heartbeat / reconnect, Linux `image-process`) | `CROWD_API_KEY` (the **same value** is also configured on the Theia Pages project — see below); webhook signing secret (set on both sides) | `release.yml` builds `node-vX.Y.Z` / `sdk-vX.Y.Z` GitHub Releases (never uploaded to the npm registry); orchestrator deploy is not part of this repo's workflow | Active; Flaxia **and Theia** vendor `@flaxia/node` 0.11.7 and serve their browser bundles same-origin at `/crowd/v0.11.7-0/`. Crowd owns the `theia-inference` executor and the `flaxia-subscribe-v1` handshake |
| `TeamFlaxia/friedflaxia` | No separate deploy unit; vendored as wasm into `flaxia-crowd` at a pinned commit | — | — | Built/pinned by `flaxia-crowd` | Active |
| `flaxia-studio` | Separate app repo; static browser IDE, no deploy unit in this workspace | No Flaxia-owned data | Its CI (`ci.yml`, push/PR) uses no secrets and has no deploy job; deployment and app secrets are owned by the studio repo | Own repo; **no deploy workflow here** (manual/separate) | Out of scope for edits (another AI); strict CSP + opaque game frames stay on the studio side |
| `theia` | Separate private repo; Pages project `theia` (alpha preview alias; production branch `main` deployed manually per `theia/docs/release.md`) | No Flaxia-owned data; internal-test alpha only (no auth / rate limiting / production observability) | **`CROWD_API_KEY` is a Pages secret on the `theia` project and shares its value with Flaxia/Crowd**; also `CROWD_ORCHESTRATOR_URL`, `THEIA_INFERENCE_MODE`, `THEIA_ALLOWED_ORIGIN`, `THEIA_CROWD_ALLOWED_HOSTS` are Pages secrets, never stored in `wrangler.toml` or the repo | `theia-v*` tag runs `release.yml` (prerelease tarball) and `deploy-pages.yml` (verified tag → `alpha` Pages branch); both check `tag == theia-v + package.json.version` | Active internal-test alpha; consumes Crowd's `theia-inference` workload and subscribes with `flaxia-subscribe-v1` |
| `flaxia-developer-portal` | Separate repo; deploy unit `flaxia-developer` Pages → `https://flaxia-developer.pages.dev`, not in this repo's deploy graph | No D1/R2/KV of its own; docs are copied from pinned git submodules into `dist/docs/` | Only Cloudflare deploy credentials `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` as GitHub secrets; **no Flaxia or Crowd app secrets** | `deploy.yml` on `main` push (checkout with submodules → `scripts/build.mjs` → `wrangler pages deploy dist --project-name flaxia-developer`) | Active; `flaxia` / `flaxia-crowd` / `flaxia-auth` are commit-pinned submodules (`.gitmodules`, `docs.config.mjs`) |

## Deploy units inside the `flaxia` repo

| Deploy unit | Config / entry | Origin | Data it touches directly | Deploy job |
|---|---|---|---|---|
| Pages app `flaxia` | `wrangler.toml`, `functions/api/[[route]].ts` | `flaxia.app` | D1 `flaxia`, R2 `flaxia-content`, KV `CACHE`, Vectorize `flaxia-posts-768` | `deploy-pages` |
| `flaxia-sandbox` | `wrangler.sandbox.toml`, `src/sandbox-worker.ts` | `sandbox.flaxia.app` | D1 `flaxia`, R2 `flaxia-content` | `deploy-sandbox` |
| `flaxia-ap-delivery` | `wrangler.worker.toml`, `functions/queue-worker.ts` | No public origin (queue consumer + cron) | D1 `flaxia` (incl. legacy empty `ap_pool_*` / `ap_actor_rank` tables, `post_attachments`, `ap_dlq`), R2 `flaxia-content` / `flaxia-exports`, KV `CACHE` / `EXPORT_KV`, queue `activitypub-delivery` (+ DLQ) | `deploy-queue` |
| `notif-stream` | `do-worker/wrangler.toml` | Durable Object worker only | Durable Object storage (notification streams) | `deploy-do` |
| `multiplayer-worker` | `multiplayer-worker/wrangler.toml` | Durable Object worker only | Durable Object storage (rooms, matchmaking) | `deploy-multiplayer` |

The Mail Worker is no longer a deploy unit in this repo. Flaxia keeps only the
Pages proxy, the SPA UI, and `MAIL_SERVICE`; the Worker, its migrations, and its
D1/R2/queues live in the `flaxia-mail` repo.

`flaxia-ap-delivery` also owns scheduled jobs in the same D1 database:
`0 4 * * *` runs dataset export plus cleanup (pending posts, pending account
and Mail deletions, profile media, trust scores, bug-report reservations),
`30 4 * * *` prunes expired `ap_dlq` rows and `0 * * * *` drains Common Crawl
ingestion and game-title backfill. The **delivery queue, its dead-letter queue
and the DLQ retention cron stay**; outbound ActivityPub delivery/inbox and the
signed reply/boost actions are unchanged.

The inbound discovery side is gone: the `17 3 * * *` actor-ranking cron and the
`5 * * * *` Outbox pool-sampling cron, their `ap-pool.ts` / `actor-rank.ts`
modules, `federated-discovery.ts`, the `AP_POOL_*` vars and the Federated tab /
remote profile UI were all removed. Migration `0158` cleared the pool tables;
they remain in D1 only for replay safety and are not read by the Pages app. See
`docs/activitypub.md` for the current contract and `docs/deployment.md` for
rollout.

## Distribution

Nothing Flaxia ships is published to the npm registry. Packages stay public (no
`private` flag) and a `prepublishOnly` script refuses to publish. Two channels
remain, and both carry the same bytes:

- **Committed tarball** in the consumer repo, referenced as a `file:` dependency:
  `flaxia/vendor/flaxia-node-0.11.7.tgz`, `flaxia/vendor/flaxia-sdk-0.9.1.tgz`,
  `flaxia/vendor/flaxia-mail-contract-0.1.1.tgz`.
- **GitHub Release asset** from the producer repo: `node-vX.Y.Z` /
  `sdk-vX.Y.Z` (assets `flaxia-node-X.Y.Z.tgz` / `flaxia-sdk-X.Y.Z.tgz`) in
  `flaxia-crowd`, and `contract-vX.Y.Z` in `flaxia-mail`.

The Game SDK is not distributed as a package at all: it is served inside the
sandbox at `/sdk/game.js` (IIFE, global `FlaxiaGame`) as part of the sandbox
deploy. The Crowd browser node bundle is likewise in-app: the Pages build copies
`node_modules/@flaxia/node/dist` to `dist/crowd/v0.11.7-0/`, so it is same-origin,
path-versioned, and immutably cached. There is no unpkg asset proxy; only
`/api/crowd/webhook` and `/api/crowd/scan-file` remain as Crowd routes, and
`unpkg.com` in CSP is for Ruffle alone.

## Cross-cutting contracts and secret ownership

These span the repositories above; each row has exactly one producer/owner.

| Contract / secret | Owner | Consumers | Notes |
|---|---|---|---|
| `theia-inference` workload | Crowd: `packages/sdk` (`ROUTABLE_WORKLOADS`), `packages/node/src/workloads/theia.ts`, `packages/node/src/workloads/friedflaxia/theia.ts`; contract in `flaxia-crowd/docs/theia-integration.md` | Theia `src/lib/adapters/crowd/crowd-inference.ts` / `ensemble-inference.ts` (`THEIA_CROWD_WORKLOAD`), and Flaxia's `src/lib/crowd-node.ts` capability list | Crowd gives this workload a 30-minute pending cap (other workloads keep minutes) because it waits for a LoRA-equipped node |
| `flaxia-subscribe-v1` subscribe handshake | Crowd SDK `packages/sdk/src/handshake.ts` + worker `/crowd/subscribe` | Theia `src/lib/adapters/crowd/subscribe.ts` | WebSocket subprotocols are `flaxia-subscribe-v1` and `bearer.<subscribeToken>`; the token is never sent as a query parameter. Both sides pin the same protocol string. |
| `CROWD_API_KEY` | Crowd authenticates by a hash of this value stored in Crowd-owned D1 | Flaxia Pages (`functions/lib/crowd.ts`, `wrangler.toml`) **and Theia Pages** | Theia reuses the existing value rather than adding a new Crowd secret: `theia/.github/workflows/deploy-pages.yml` reads `${{ secrets.CROWD_API_KEY }}` and runs `npx wrangler pages secret put CROWD_API_KEY --project-name theia`. It lives only as a **Pages secret** (project-wide, so alpha and prod branches share it — `theia/docs/release.md`), never in `wrangler.toml` or the repo. |
| `@flaxia/node` 0.11.7 browser bundle | Crowd release `node-v0.11.7` + vendored `flaxia-node-0.11.7.tgz` | Flaxia and Theia | Both vendor `vendor/flaxia-node-0.11.7.tgz` as a `file:` dependency and copy `node_modules/@flaxia/node/dist` into `dist/crowd/v0.11.7-0/` for same-origin, path-versioned, immutable serving. Theia pins the version in `src/lib/crowd-node.ts` and `scripts/crowd-postbuild.mjs`. |
| `flaxia-crowd/packages/node-native` | Crowd (Rust crate `flaxia-node-native`) | Volunteer/operator nodes | Resident registration/WebSocket/heartbeat/reconnect client; Linux `image-process` runs in a restricted child process. Published in the developer portal as `crowd/packages/node-native.md`. |

The developer portal holds no Flaxia/Crowd app secret. Its submodules are pinned to
commits and `scripts/build.mjs` copies only the files listed in `docs.config.mjs`
into `dist/docs/`; rebuilding on `main` push refreshes the static docs site.
Studio's CI uses no secrets and has no deploy job, so its deployment and secret
operation remain owned by the studio repo.

## Dependency diagram

```
                         ┌─────────────────────────────┐
                         │  flaxia.app (Pages)         │
                         │  SPA + Hono API             │
                         └───┬───────┬───────┬─────────┘
                             │       │       │
             AUTH_SERVICE    │       │       │  HTTPS (webhook / scan-file only)
                             v       │       v
                  ┌──────────────┐   │   ┌──────────────────────┐
                  │ flaxia-auth  │   │   │ crowd.flaxia.app     │
                  │ D1: -prod    │   │   │ @flaxia/node @flaxia │
                  └──────────────┘   │   │ /sdk + friedflaxia   │
                                     │   └──────────────────────┘
                    MAIL_SERVICE     v
                  ┌──────────────────────────┐
                  │ flaxia-mail              │
                  │ D1 + R2 + queues + SMTP  │
                  └──────────────────────────┘

  shared inside the flaxia repo:

  D1 flaxia ─────────► Pages app
            ├────────► flaxia-ap-delivery
            └────────► flaxia-sandbox

  R2 flaxia-content ─► Pages app, flaxia-ap-delivery, flaxia-sandbox
  KV CACHE ──────────► Pages app, flaxia-ap-delivery, flaxia-sandbox
  AP_DELIVERY_QUEUE ─► flaxia-ap-delivery (consumes activitypub-delivery)
  NOTIFICATION_STREAM► notif-stream
  MULTIPLAYER_ROOM ──► multiplayer-worker
  MATCHMAKER ────────► multiplayer-worker
```

## Split criteria

A domain is ready to leave this repository when all three are true (same bar as
the `flaxia-auth` MVP, see `TODO.md` 「将来、分割が必要になったときの判断基準」):

| Criterion | Meaning |
|---|---|
| Table ownership | The domain's tables have a single owner; no other domain reads or writes its D1 directly. |
| One shared contract | The cross-boundary contract lives in exactly one place (`shared/` in this repo, or a versioned, vendored package such as `@flaxia/mail-contract`), so there is no cross-repo type drift. |
| Deploy order + secret ownership | The deployment order is written down (for example mail before Pages), and each secret has exactly one owner. |

Applying the criteria is what produced the approved mail split: `flaxia-mail`
owns the mailbox tables, `@flaxia/mail-contract` owns the address/HMAC/ECIES
contract, and Flaxia keeps only `functions/api/routes/mail.ts`, `src/lib/mail/*`,
and the `MAIL_SERVICE` binding.

## Current blockers

- **Shared main D1.** D1 `flaxia` is still opened directly by the Pages app,
  `flaxia-ap-delivery` (`functions/queue-worker.ts`), and `flaxia-sandbox`
  (`src/sandbox-worker.ts`). Any service that keeps a direct handle on the main
  database is not a clean split yet.
- **Ports ratchet.** Only `functions/lib/adapters/cloudflare` implements the
  ports, and `createCloudflareServices` is currently used by
  `functions/api/routes/media.ts` alone. Media upload
  (`functions/lib/media-upload.ts`) is fully port-based, but the remaining
  baseline is **93 files / 145 violations** in
  `tests/architecture-baseline.json`. Until the Db port covers more routes, a
  split would copy Cloudflare-specific data access across repositories.

  To regenerate these numbers from the source of truth (no hand-edited count):

  ```sh
  node -e "const b=require('./tests/architecture-baseline.json'); console.log(Object.keys(b).length+' files / '+Object.values(b).reduce((n,a)=>n+a.length,0)+' violations')"
  ```

  TODO: move this one-liner into `scripts/test-group.mjs` (or a small
  `scripts/baseline-count.mjs`) and have CI paste the result here, so the
  documented count cannot drift from the ratchet.
