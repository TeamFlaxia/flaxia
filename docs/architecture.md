# Architecture

## Overview

Flaxia uses a **two-origin model** to securely execute untrusted user content.

```
┌─────────────────────────────────────┐
│          flaxia.app                  │  Cloudflare Pages
│  ┌─────────────────────────────────┐│
│  │  SvelteKit SSR                   ││
│  │  ├── routes/* (+page.svelte)     ││
│  │  ├── src/lib/svelte/*            ││
│  │  └── legacy DOM behind .ts       ││
│  │      adapters (Arcade, PostText) ││
│  └──────────┬──────────────────────┘│
│             │ HTTP                  │
│  ┌──────────▼──────────────────────┐│
│  │  Hono API (+server.ts bridge)   ││
│  │  ├── POST /api/posts            ││
│  │  ├── GET /api/posts             ││
│  │  ├── Auth (sessions)            ││
│  │  ├── ActivityPub endpoints      ││
│  │  └── Admin endpoints            ││
│  └─────────────────────────────────┘│
└──────────────┬──────────────────────┘
               │ postMessage bridge
               │ (typed, origin-validated)
┌──────────────▼──────────────────────┐
│       sandbox.flaxia.app             │  Cloudflare Worker
│  ┌─────────────────────────────────┐│
│  │  Sandbox Worker (Hono)          ││
│  │  ├── Serves ZIP content via R2 ││
│  │  └── CSP enforcement           ││
│  └─────────────────────────────────┘│
│  ┌─────────────────────────────────┐│
│  │  Sandbox Iframe                 ││
│  │  ├── allow-scripts             ││
│  │  ├── allow-pointer-lock        ││
│  │  ├── NO allow-same-origin       ││
│  │  └── Blob URL content          ││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

## Two-Origin Model

| Origin | URL | Purpose | Tech |
|---|---|---|---|
| Main | `flaxia.app` | SNS UI, API, DB, storage | Cloudflare Pages + Hono |
| Sandbox | `sandbox.flaxia.app` | Execute untrusted content | Cloudflare Worker + Hono |

### Why two origins?
- **Security**: Untrusted user content (ZIP/SWF) never shares an origin with user sessions/cookies
- **Isolation**: `allow-same-origin` is permanently banned — no exception
- **CSP**: Sandbox origin enforces strict CSP via HTTP headers, not `<meta>` tags

## Cloudflare Bindings

| Binding | Type | Resource | Usage |
|---|---|---|---|
| `DB` | D1 database | `flaxia` | All persistent SNS data |
| `BUCKET` | R2 bucket | `flaxia-content` | Post payloads, images, audio, avatars |
| `CACHE` | KV namespace | `CACHE` | Game/asset cache |
| `AP_DELIVERY_QUEUE` | Queue | `activitypub-delivery` | ActivityPub inbox delivery |
| `AUTH_SERVICE` | Service binding | `flaxia-auth` (`FlaxiaBridge`) | Credential authority: sessions, SRP, Vault delegation (`https://auth.flaxia.app`) |
| `MAIL_SERVICE` | Service binding | `flaxia-mail` | Mailbox API; the Worker has no public `workers.dev` route |
| `NOTIFICATION_STREAM` | Durable Object | `notif-stream` | Notification fanout |
| `MULTIPLAYER_ROOM`, `MATCHMAKER` | Durable Object | `multiplayer-worker` | Multiplayer rooms and matchmaking |

## External service boundaries

The two-origin model above stays the security boundary for untrusted content.
In addition, three services are reached through explicit boundaries rather than
sharing this repository's data:

```
flaxia.app (Pages)
  ├── AUTH_SERVICE ──► flaxia-auth  (FlaxiaBridge, D1 flaxia-auth-prod)
  ├── MAIL_SERVICE ──► flaxia-mail  (D1 flaxia-mail, R2 flaxia-mail-content)
  └── HTTPS ─────────► crowd.flaxia.app (flaxia-crowd orchestrator)
                         └── @flaxia/node + @flaxia/sdk (friedflaxia wasm vendored)
```

- **Auth** is the production credential authority since 2026-10-30
  (`AUTH_AUTHORITY_MODE=flaxia-auth`). Flaxia calls it through the
  `AUTH_SERVICE` binding; it is not reached by a public route from this app.
- **Mail** is a separate deploy unit. The Pages side keeps
  `functions/api/routes/mail.ts` (proxy + HMAC), the SPA UI, and the
  `MAIL_SERVICE` binding. The Worker, its D1/R2/queues, and the mail contract
  (`@flaxia/mail-contract`) live outside this repo.
- **Crowd** is an HTTP boundary: Flaxia submits tasks to
  `https://crowd.flaxia.app` and verifies the signed webhooks it receives back.
  The pinned browser node bundle (`@flaxia/node` 0.11.7, a vendored tarball) is
  copied into the static output at `/crowd/v0.11.7-0/` by
  `scripts/postbuild.mjs` and served same-origin. Flaxia does not read or write
  Crowd's orchestration state.

The full repository/service/secret inventory is in
[`architecture/service-map.md`](architecture/service-map.md).

## postMessage Bridge

All cross-origin communication between main and sandbox uses a typed bridge (`src/lib/bridge.ts`).

### Parent → Sandbox
- `REQUEST_FULLSCREEN`
- `REQUEST_FRESH`
- `POST_SCORE`

### Sandbox → Parent
- `FULLSCREEN_GRANTED`
- `FULLSCREEN_DENIED`
- `FRESH_GRANTED`
- `FRESH_DENIED`
- `SCORE_SUBMITTED`
- `RUFFLE_READY`
- `RUFFLE_ERROR`

### Validation
- Origin check: `if (e.origin !== SANDBOX_ORIGIN) return`
- Type check: `score` must be `Number(score)` — reject if `NaN`

## Database (D1 / SQLite)

The schema evolves through the SQL migrations in [`migrations/`](../migrations/).
See that directory for the current migration history rather than relying on a
fixed file count. Major areas include:

- `posts` — Post content, text, payload keys, hashtags
- `users` — User profiles, sessions
- `follows` — Follower relationships
- `freshs` — Likes (called "Fresh")
- `shares`, `bookmarks`
- `notifications`
- `reports`, `ng_words`, `hidden_posts`
- `ads`, `ad_interactions`, `ad_config`
- `mentions`, `polls`, `post_thumbnails`
- ActivityPub: `actor_keys`, `ap_actors`, `ap_followers`, `ap_following`,
  `ap_blocks`, `ap_activities`

## ActivityPub Federation

- Discovery: `/.well-known/webfinger`, `/.well-known/nodeinfo`, `/host-meta`
- Actor endpoints and collections under `/api/actors/:username`
- Inbox/Delivery via Cloudflare Queues
- HTTP Signatures (src: `functions/lib/activitypub/signature.ts`)
- Supports: Follow, Accept, Reject, Like (Fresh), Announce (Share), Undo,
  Note (Create), Delete, Update, Block, Move
- Federation is outbound-facing: delivery/inbox and the signed `/api/federated/posts/:id/{reply,boost}`
  actions stay, but the Federated timeline/tab and remote profile views were
  removed. Inbound `Create` Notes are stored as hidden mirrors (not in any
  local feed); inbound Like/Announce still update counters. The old discovery
  pool (`ap-pool.ts`, `actor-rank.ts`, `AP_POOL_*`) is gone — see
  `docs/activitypub.md`.
- The specification of the implementation is `docs/activitypub.md`

## SvelteKit SSR

The app is a SvelteKit 5 server-rendered application
(`@sveltejs/adapter-cloudflare`). The adapter compiles the app into a single
`_worker.js` deployed to the same Cloudflare Pages project, so the Pages project,
custom domain and bindings stay unchanged.

- `ssr = true` (`src/routes/+layout.ts`): the first response contains real HTML
  (posts, profiles, game lists), so clients without JavaScript can read it.
- `src/hooks.server.ts` applies the security headers, bootstraps the SSR locale,
  and handles the parameterised ActivityPub redirects that `_redirects` cannot
  express.
- `src/routes/**/+page.ts` are universal loads: their helpers in
  `src/lib/ssr-data.ts` use SvelteKit's `fetch`, which calls the Hono app
  in-process during SSR and replays the serialized fetch response on hydration.
  They must return the real data on the web (no `browser` guard, which would
  replace the SSR payload during hydration); only `BUILD_TARGET === 'native'`
  short-circuits to empty data.
- `src/lib/svelte/SsrOnly.svelte` / `SsrPostList.svelte` render the fallback
  content server-side and hand the page over to the interactive components after
  hydration.
- `npm run build` emits `.svelte-kit/cloudflare/` for Pages; `npm run build:native`
  emits the static SPA in `dist/` for Capacitor/Tauri (never deployed to Pages).
- Static headers/redirects live in the project-root `_headers` and `_redirects`
  (adapter-cloudflare requires them outside `public/`).
- CSP is generated by SvelteKit (`csp.mode = 'hash'` in `vite.config.ts`) and
  sent as an HTTP header; the inline bootstrap is allowlisted by hash.

`src/routes/**/+page.svelte` owns route-level layout and session gates;
`src/lib/svelte/` owns the UI. `src/components/*.ts` contain thin mount bridges
(`mount()`/`unmount()` plus lifecycle) and pure helpers; they build no page
markup. `LEGACY_ADAPTERS.md` is empty and is kept as a ratchet
(`tests/legacy-adapters.test.ts`).

Routes:
- `/home` — Global / Following / For You feed (`Timeline.svelte`)
- `/thread/[id]` — thread detail (`ThreadPage.svelte`)
- `/profile/[username]`, `/users/[username]` — profiles
- `/arcade`, `/arcade/[id]` — game browser/player (`ArcadeView` + `src/lib/svelte/arcade/`)
- `/search`, `/explore`, `/translate`, `/bookmarks`, `/notifications`
- `/settings`, `/mail/*`, `/admin/[tab]`
- `/docs/*`, `/download`, `/about`, `/privacy`, `/terms`, `/child-safety`

Navigation always uses `src/lib/navigation.ts` (`goto`), so SvelteKit keeps
`history.state` intact. Per-route titles live in `src/lib/page-title.ts`.

## Timeline and Recommendations

`src/lib/svelte/Timeline.svelte` selects the feed endpoint:

| Feed | Endpoint | Ordering |
|---|---|---|
| Global | `GET /api/posts` | Reverse chronological |
| Following | `GET /api/posts?following=true` | Reverse chronological, filtered to followed users |
| For You | `GET /api/posts/recommended` | Ranked recommendations |

Chronological feeds return `next_cursor` (the last post's `created_at`) so the
client can keep paging. `functions/api/routes/posts/feed.ts` implements them;
For You lives in `functions/api/routes/posts/recommendations.ts`. For You
combines following, trending, and recent candidates, then applies freshness,
engagement, trust, recently-seen and language-affinity terms; the pure scoring
functions are in `functions/lib/recommendation-scoring.ts`. For a signed-in
reader, a post by an author using the same language gets a small affinity
boost. Authors with a low trust score (repeated near-duplicate posts) are
excluded, and exact duplicates collapse to their newest copy.

The explicit preference vector lives in the browser. With
`client_rank=1&include_vectors=1`, the API also returns public candidate
embeddings plus a server-computed `base_score`; the unlocked client blends
cosine similarity with its Vault-held vector (`src/lib/recommendation/`). The
server never stores or receives that vector. A locked/absent Vault falls back
to the server order.

Arcade recommendations live in `functions/api/routes/games.ts`
(`GET /api/games?recommended=true`) and use the same client-side ranking. See
[`docs/recommendation-rl.md`](recommendation-rl.md).

## Layout

```
┌────────────────────┬──────────────────┬─────────────────┐
│  Left Nav          │   Main Feed      │   Right Panel   │
│  (240px default,   │   (600px)        │   (350px)       │
│   200–350px)       │                  │                 │
└────────────────────┴──────────────────┴─────────────────┘
```
- The shell is centred: `nav (200–350px, default 240px, resizable via
  --flaxia-nav-width / --nav-width) + centre (600px) + rail (350px)`.
- The right rail is hidden below 1200px and on surface pages
  (settings/mail/maps/arcade/translate/notifications).
- Mobile: Left Nav becomes a drawer, the bottom tab bar takes over, and the
  centre fills the viewport.
