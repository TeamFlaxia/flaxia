# API Reference

All API endpoints are served from `functions/api/[[route]].ts` via Hono framework.

> 開発者向けドキュメントは [docs/developer/](developer/) にまとめています。
> ゲーム作者は [Flaxia Game API](developer/game-api.md) と [Game SDK](developer/sdk.md) を、
> 連携アプリ開発者は [REST API](developer/rest-api.md) を参照してください。

---

## Authentication

SRP-6a end-to-end: the browser derives the verifier locally and the server
never sees a password (see `docs/e2ee.md`).

ログイン画面は `auth.flaxia.app` が配信します。Flaxia の `GET /api/auth/start` が
PKCE の verifier を Cookie に保存して Auth へ 302 し、`GET /api/auth/callback` が
`code` を grant に交換して `session` Cookie を発行します。詳細は
[auth-redirect.md](auth-redirect.md) を参照してください。

### Register
`POST /api/auth/register`
- Body: `{ username, display_name, srp: { salt, verifier, group, kdf } }`
- `email` is optional; accounts are username-first
- SRP verifier is **required** — a plaintext `password` field is rejected with 400
- Returns session cookie

### Login (SRP)
1. `POST /api/auth/login/start` — `{ username }` → `{ challenge_id, salt, B, srp }`
   - `email` is still accepted for pre-username clients
   - `srp: false` means a pre-SRP account; only then may the client fall back
2. `POST /api/auth/login/verify` — `{ challenge_id, A, M1 }` → session cookie
   - The client derives `M1` with the KDF id returned in step 1 (`srp_kdf`)

### Re-authentication proof
Used whenever an action needs proof that the *current password* is in hand
(password change, email change, vault enable/rotation). The password itself is
never sent.

1. `POST /api/auth/reauth/start` — no body (session cookie only) →
   `{ challenge_id, salt, B, srp_kdf }`
2. The client derives `A` and `M1` locally and sends `{ challenge_id, A, M1 }`
   as `current_srp` inside the sensitive request body. The endpoint that
   consumes it deletes the handshake, so a proof is single-use.

`POST /api/auth/reauth/verify` — `{ challenge_id, A, M1 }` → `{ valid }` is the
yes/no variant for callers that do not want to attach the proof to another
request. It never creates a session.

### Legacy login (deprecated)
`POST /api/auth/login` — `{ username, password }`
- Exists **only** for accounts created before SRP (`srp_salt IS NULL`)
- Deleted once `GET /api/admin/auth-migration` reports `cutoff_reached`

### Upgrade SRP
`POST /api/auth/upgrade-srp` — stores a verifier for a legacy account (called
automatically after a successful legacy login, or on password change)

### Logout
`POST /api/auth/logout`

### Me
`GET /api/me`
- Returns current user info, including `badge_type` and the equipped title
  (`equipped_title_id`, `title_name`, `title_name_ja`, `title_description`,
  `title_description_ja`, `title_icon`) resolved from the title catalog

## Security regression tests

Tests for attacking clients live in `tests/attack-*.test.ts`
and run with `npm run test:attack` (CI job `security-attack` in
`.github/workflows/ci.yml`); they assert the custom-stamp ownership rules,
reaction validation, and existing Flaxia+ entitlements stay server-enforced.

---

## Personal Vault (E2EE)

Wrapped key material only — the server cannot decrypt anything here
(`docs/e2ee.md`).

### Get envelope
`GET /api/vault/keys`
- Returns `{ enabled: false }`, or `{ salt, recovery_salt, kdf_params,
  wrapped_vk, recovery_blob, vk_version, devices }`

### Enable
`POST /api/vault/keys`
- Body: `{ current_srp, salt, recovery_salt, kdf_params, wrapped_vk, recovery_blob }`
  plus optional `device_id` + `device_label` (16–40 base64url chars / 1–40 chars)
- `device_id` registers the *enabling* device as an active device row in the
  same atomic batch — the client picks the id so its local record and the
  server row are the same record (without it there would be nothing to revoke
  later). Malformed device fields → 400 **before** anything is written.
- 201 `{ enabled: true, vk_version, device_id }`; 409 if a vault already
  exists; 400 on malformed key material or KDF parameters outside the integer
  100 000–10 000 000 iteration window
  - Shape checks run **before** the proof, so a rejected body consumes no
    single-use handshake and writes nothing

### Rotate envelope
`PUT /api/vault/keys`
- Body: same as enable plus `vk_version` (the value currently stored) and
  `theia_session_keys` (complete inventory of `{ id, item_key_wrapped,
  item_key_wrapped_before }` for every `theia_sessions` row; empty only when
  the account has none); missing, fractional, or non-numeric `vk_version` → 400
- 409 on a stale `vk_version` or a missing/incomplete/stale Theia session
  inventory; bumps the stored version and rewraps/advances every Theia session
  row atomically on success
- The SRP proof is checked before the version conflict and is single-use:
  replaying an already-consumed proof → 401

### Password change with a vault
`PATCH /api/users/me/password` must include `vault_kek: { salt, kdf_params,
wrapped_vk, vk_version }`, re-wrapped under the new password in the same request.
Omitting it fails with **409 `vault_rewrap_required`**.
The version must match the envelope read by the client. A stale version fails
with **409 `vault_key_version_conflict`**, leaving both the verifier and vault
unchanged. Missing or malformed versions fail with 400.

### Pair a device (QR)
The joiner (new device) holds an ephemeral X25519 keypair; the approver is an
already-unlocked device. The server only relays public keys and one opaque
handoff blob — never the shared secret (see `docs/e2ee.md`).

1. `POST /api/vault/devices` — `{ label, peer_pub, ttl_seconds? }`
   → `{ id, expires_at }` (409 `vault_not_enabled`, 400 on bad shapes)
   - The joiner renders `flaxia-vault://pair/<id>#<peer_pub>` as its QR code
   - `ttl_seconds` is clamped to 1–600; default 600
2. `GET /api/vault/devices/<id>` — joiner polls:
   `{ state: 'pending' | 'active' | 'expired', ... }`; only `active` returns
   `{ approved_pub, wrapped_vk }`
3. `POST /api/vault/devices/<id>/approve` — `{ approved_pub, wrapped_vk }`
   - 409 `pairing_already_used`, 410 `pairing_expired`, 404 unknown id
   - Scanning the QR **is** the second factor, so no SRP proof is required
4. `GET /api/vault/devices` — management list (ids/labels/states, no blobs)
5. `DELETE /api/vault/devices/<id>` — revoke (404 if already gone)

---

## Posts

### Create Post
`POST /api/posts`
- Multipart: `text` (≤200 chars), optional `files` (image/audio/zip/swf)
- Returns: `{ post: Post }`

### Get Timeline
`GET /api/posts?cursor=<created_at>&limit=20`
- Returns posts from followed users
- Cursor-based pagination

### Get Posts by Tag
`GET /api/tags/:tag/posts?limit=20&cursor=<created_at>`

- Public endpoint (optional session). Matches local published top-level posts
  whose `hashtags` or `ai_tags` JSON array contains the tag, case-insensitively.
- `:tag` is URL-decoded, a single leading `#` is stripped, and surrounding
  whitespace is trimmed. It must be 1–20 characters of letters, digits, `_`,
  Japanese kana/kanji, or `ー` (otherwise `400 { error }`).
- `limit` is an integer from 1 to 50 (default 20; otherwise `400`).
- `cursor` is the `nextCursor` returned by the previous page and orders by
  `created_at DESC, id DESC` with strict `<` on `created_at`.
- Applies per-viewer visibility and block filters, and excludes hidden,
  unpublished, reply, remote, and exact-duplicate posts.
- Returns: `{ tag, posts, nextCursor }`, where `nextCursor` is the last post's
  `created_at` when the page is full, or `null`.

### Get Post Thread
`GET /api/posts/:id`

### Delete Post
`DELETE /api/posts/:id`

### Like (Fresh)
`POST /api/posts/:id/fresh`

### Reload (retweet)
`POST /api/posts/:id/reload`
- Toggles a reload for the current user
- Returns `{ reloaded: boolean, reload_count: number }`
- Federates an ActivityPub `Announce` (and `Undo` on un-reload)
- `POST /api/posts/:id/share` remains as a deprecated alias

### Bookmark
`POST /api/posts/:id/bookmark`
`DELETE /api/posts/:id/bookmark`

### Custom stamp ownership in text
`:name:` tokens in post, reply, quote, edit, and scheduled-edit text must refer
to custom stamps owned by the author. A token that matches only another user's
`custom_stamps` row is rejected with **422** `{ error: "Custom stamps must be
owned by the author" }`; tokens with no matching custom stamp row stay plain
text. The server checks this on `POST /api/posts`, `POST /api/posts/commit`
(JSON and multipart), `POST /api/posts/:id/replies/commit`,
`PUT /api/posts/:id`, and `PATCH /api/posts/:id/schedule`.

### Reactions
`POST /api/posts/:id/reactions`
- Body: `{ emoji }` — Unicode emoji or a Misskey-style `:shortcode:` (≤32 chars)
- Arbitrary text (not an emoji or colon shortcode) returns **400**
  `{ error: "Invalid emoji" }`
- If a `:name:` matches a `custom_stamps` row, the reacting user must own a
  stamp with that name; otherwise **403** `{ error: "Custom stamp is not
  yours" }`. Unknown shortcodes with no `custom_stamps` row (`:blobcat:`) stay
  accepted for federation compatibility
- Enriched reaction entries include `stamp_url` only when every reaction for
  that emoji is backed by the same custom stamp image owned by its reacting
  user; unauthorized legacy reactions and name collisions never resolve a
  stamp URL globally

### Recommended Feed
`GET /api/posts/recommended?limit=20&cursor=...`
- Server-side ranking (following / trending / recent)

`GET /api/posts/recommended?client_rank=1&include_vectors=1&limit=100`
- Adds `vectors` (int8 public post embeddings), `vector_meta`, and
  `base_scores`; the server computes these from follows, recency, popularity,
  language affinity, and the caller's own history, and the unlocked browser
  blends them with cosine similarity against its Vault recommendation profile
- `next_cursor` is compatible with the non-client endpoint

### Recommendation Profile Sources
`GET /api/recommendations/profile-sources`
- Requires a session; rate limited
- Returns the caller's fresh / bookmark / reply / share / dwell / view sources
  with public post embeddings (a view is an impression of a published post)
- Never returns or accepts a plaintext preference vector

---

## Upload

### Prepare Upload
`POST /api/posts/prepare`
- Single legacy file: body `{ filename }` → `{ postId, gifUploadUrl?, gifKey?, zipUploadUrl?, zipKey?, swfUploadUrl?, swfKey? }`
- Multi-media attachments (image/audio/video/PDF; up to 4, or 32 for Flaxia+): body `{ files: [{ filename, contentType? }] }`
  → `{ postId, uploads: [{ key, uploadUrl, kind }] }`
- Optional poll image: add `pollImage: { filename, contentType? }` to any prepare body.
  It must resolve to an image kind and consumes one attachment slot (`gif/{postId}/{position}.{ext}`),
  counted together with `files[]` against the plan limit. Prepare returns
  `{ pollImageKey, pollImageUploadUrl }` alongside the usual fields. `files: []`
  with only `pollImage`, or no legacy `filename`, is accepted and returns
  `{ postId, uploads: [], pollImageKey, pollImageUploadUrl }`.
- Game files (zip/swf/html/js/wasm) are rejected in the `files` list (400)
- `kind` is `image` | `audio` | `video` | `document`; the R2 key prefix is
  `gif`/`audio`/`video`/`docs` respectively and is the authoritative source of
  the kind at read time. A `.pdf` upload is detected by its `%PDF-` magic bytes,
  not by its extension or the declared `Content-Type`.

### Upload File
`PUT /api/upload/:key`
- Binary upload directly to R2 (requires auth; must own the pending/published post referenced by the key)
- A file whose magic bytes say PDF is accepted only for a `docs/{postId}/{n}.pdf` key (400 otherwise)
- The file-scan pipeline runs synchronously before the object is stored. On a
  block the object never reaches R2 and no `file_scans` row is written; the
  same codes appear on every upload sink (stamps, avatars, headers,
  thumbnails, ad payloads):
  - `400 unrecognized_type` — sniffed type not in the image/audio/video/document allowlist
  - `400 type_mismatch` — sniffed bytes disagree with the declared
    `Content-Type`, the key extension, or the attachment slot
  - `400 file_blocked` — sha256 / structure hash / text hash / pHash matches
    `file_blocklist` (response includes `reason`)

### Commit Post
`POST /api/posts/commit`
- Body: `{ postId, text, gifKey?, zipKey?, swfKey?, attachments?: [{ key, kind }], scheduledAt?, poll?: { question, options, multipleChoice?: false, endsAt, imageKey? } }`
- `scheduledAt` (JSON or multipart field) must be a strict ISO 8601 datetime with timezone,
  in the future and at most one year ahead (invalid → 422). It is stored normalized to UTC
  with `status = 'scheduled'`; delayed publish side effects run when the due publisher fires.
  Immediate posts stay `status = 'published'` with `scheduled_at = NULL`.
- `poll` is single-choice only: `poll.multipleChoice: true` is rejected with 422. When `poll` is
  present, `poll.endsAt` is required: a strict ISO 8601 datetime with timezone, in the future
  and at most one year ahead (invalid/missing → 422), stored normalized to UTC. Question ≤200
  chars; 2–10 options, each 1–100 chars.
- `poll.imageKey` must be an image attachment slot owned by this post and must not duplicate
  an entry in `attachments` or share its attachment position slot (e.g. `.../1.jpg` and
  `.../1.png` conflict). The poll image counts as one attachment toward your plan's attachment
  limit and total media budget (invalid → 422 / 413). It is stored as `polls.image_key` and
  returned as `poll.imageKey` on every enriched post read; deleting the post removes it.
- `attachments` is the full list (max 4, or 32 for Flaxia+, 25MB each / 50MB total free;
  128MB each / 256MB total for Flaxia+); combining it with legacy game keys returns 422
- Hashtags are derived server-side from the post text and capped at 5 (422 `Maximum 5
  hashtags allowed`); client-supplied hashtags cannot exceed or disagree with that cap.

### Polls
`GET /api/polls/:postId` (visibility-filtered, public)
- Returns `{ poll, options, userVote, expired }`.
- `options[].votes_count` is omitted unless the viewer has voted or the poll has ended; the
  same rule applies to poll options embedded in enriched post responses (timeline, post
  detail, profiles). Counts become visible to a voter in the vote response and after expiry.

`POST /api/polls/:pollId/vote` (auth)
- Body `{ optionId }`; one vote per user (choosing another option replaces the previous vote).
  Ended polls → 400, duplicate vote for the same option → 409, rate-limited per user.

### Scheduled Posts
`GET /api/posts/scheduled` (auth)
- Returns `{ posts }` — the caller's `status = 'scheduled'` posts ordered by `scheduled_at`
  ascending, enriched (attachments, polls, quotes, reactions, fresh/bookmark state) and
  carrying `scheduled_at`

`POST /api/posts/:id/publish-now` (auth, owner)
- Immediately publishes one scheduled post via the same side-effect path as the due publisher
- Returns `{ post }`; 404 for missing, 403 for non-owner, 400 when the post is not scheduled

`PATCH /api/posts/:id/schedule` (auth, owner)
- Body: `{ text?, scheduledAt? }` (JSON object; at least one field required)
- `text` follows the normal edit rules: trimmed 1–200 characters, max 5 hashtags, and the
  Flaxia+ color entitlement check applies when the text changes (422 `Text must be between 1
  and 200 characters`, 422 `Maximum 5 hashtags allowed`, 403 `flaxia_plus_required`)
- `scheduledAt` uses the same strict ISO 8601 + timezone + future/≤1 year validation as commit
  (422 otherwise). An explicit `null` clears nothing and is rejected with 422
- Preserves the post id, status (`scheduled`), visibility, polls, and attachments; only the
  edited fields change. Changing text also updates hashtags/mentions and sets `edited_at`;
  rescheduling alone leaves `edited_at` unchanged
- Returns `{ post }` (enriched, with `scheduled_at` and `edited_at`); 404 for missing posts or
  non-owners (no existence leak), 409 when the post is no longer scheduled (e.g. published or
  deleted), 422 for invalid id/body/fields
- The publisher rechecks `scheduled_at <= cutoff` in the claim UPDATE, so an edit that
  reschedules a post into the future cannot be published by a stale due-list selection

`DELETE /api/posts/:id` accepts scheduled posts owned by the caller, just like published posts.

Scheduled post attachments are not public before publication. `GET /api/images/<r2_key>` (and
the other media proxies) still serve them to the post owner (or an admin) when the request
carries a valid session cookie, with `Cache-Control: private, no-store`; anonymous and other
users get 404. Native/cross-origin `<img>` tags do not send the SameSite session cookie, so
client code that previews a scheduled attachment outside the first-party origin must use a
credentialed `fetch` and render the response as a blob URL.

### Add Attachment To Published Post
`POST /api/posts/:id/prepare-media`
- Body: `{ filename, contentType?, reservedKeys? }` — allocates the next free
  slot (max 4, or 32 for Flaxia+). `reservedKeys` is the caller's full planned list for the save:
  attachments it keeps plus keys already prepared in this session. Without it
  each call in the same edit session would be handed the same slot.
- Slots are taken from the position embedded in the R2 key, so a slot freed by
  a removal is reusable immediately.
- Returns: `{ uploadUrl, key, kind, position }`

### Edit Post
`PUT /api/posts/:id`
- Body: `{ text?, gif_key?, payload_key?, swf_key?, thumbnail_key?, attachments? }`
- `attachments` is a full replacement (`[]` clears all); 422 when it is not an
  array or when combined with legacy media keys
- Every edit reconciles NSFW screening: removed images drop their stored
  verdict, and new images are submitted for screening
- Returns `{ post }` including the enriched `attachments` list
- `quoted_post` on any post read is enriched with its own `attachments` list

---

## Users

### Get Profile
`GET /api/users/:username`

### Follow
`POST /api/follows/:userId`
`DELETE /api/follows/:userId`

### Followers / Following
`GET /api/users/:username/followers`
`GET /api/users/:username/following`

### Suggestions
`GET /api/users/suggest?q=`
`GET /api/users/suggestions`
- Returns user objects for typeahead / recommendations

### Badge & title fields
User objects returned by the profile, suggestions, followers/following,
blocked list, search (`type=users` and the `users` array of post search), and
notification `actor`/`actors` include:

| Field | Type | Description |
|---|---|---|
| `badge_type` | `string \| null` | Avatar badge; currently `flaxia_plus` or `null` |
| `equipped_title_id` | `string \| null` | Equipped achievement/title id, or `null` |
| `title_name` / `title_name_ja` | `string \| null` | Title display name (en / ja) |
| `title_description` / `title_description_ja` | `string \| null` | Title description (en / ja) |
| `title_icon` | `string \| null` | Title icon image URL; non-image legacy values render as name only |

### Update Profile
`PATCH /api/users/me`

Profile updates accept `equipped_title_id` (multipart or JSON). The title must
already be owned by the user; send an empty value or `null` to remove it.

### Titles
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/titles` | Full title catalog |
| GET | `/api/titles/me` | Titles owned by the signed-in user |
| PUT | `/api/titles/me/equipped` | Equip an owned title, or `{ "titleId": null }` to clear |

New accounts are automatically granted `flaxian_newcomer` when their profile
is created, including through the Flaxia Auth exchange. Accounts created before
the title existed receive it on their next successful login. Title `icon` values
are image URLs; non-image legacy values are rendered as a name-only badge.

---

## Search

### Legacy (composers)
`GET /api/search?q=<query>&type=<posts|users|hashtags>`

### Federated search v2
`GET /api/search/v2?q=<query>&tab=<all|web|posts|users|games>&limit=<n>`

- `limit` defaults to 20 and is clamped to 50.
- Supports quoted phrases, `#hashtag`, `@user`, `from:<user>`, and `site:<domain>`.
- `all` returns posts, users (max 5), games (max 10), and web results (max 10).
- Web results federate Wikipedia, Hacker News, Stack Overflow, GitHub, and npm.
  They are disabled when `ENVIRONMENT=test`.
- Responses are cached in KV for 60s with a hashed, per-viewer key.

User results (both `type=users` and the `users` array returned with post
search) include the badge and title fields described in
[Badge & title fields](#badge--title-fields).

---

## Notifications

`GET /api/notifications`
- Each notification's `actor` / `actors` include the badge and title fields
  described in [Badge & title fields](#badge--title-fields)

---

## Arcade (Game Posts)

`GET /api/games?cursor=&limit=`

`GET /api/games?recommended=true&client_rank=1&include_vectors=1&limit=120&offset=0`
- Recommended mode adds `vectors`, `vector_meta`, and `base_scores` for
  client-side ranking. Without `client_rank`, ordering stays server-side.

---

## Advertisements

### Public
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/ads/active` | Active ads (randomized) |
| POST | `/api/ads/:id/impression` | Record impression |
| POST | `/api/ads/:id/click` | Record click |
| POST | `/api/ads/:id/interaction` | Record interaction duration |

### Admin
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/admin/ads` | List all ads with stats |
| POST | `/api/admin/ads` | Create ad (multipart) |
| PATCH | `/api/admin/ads/:id` | Update ad |
| DELETE | `/api/admin/ads/:id` | Delete ad |
| GET | `/api/admin/ads/config` | Get ad config |
| PATCH | `/api/admin/ads/config` | Update ad config |

---

## ActivityPub

### WebFinger
`GET /.well-known/webfinger?resource=acct:user@domain`

### NodeInfo
`GET /.well-known/nodeinfo`
`GET /api/nodeinfo/2.1`

### Actor
`GET /api/actors/:username`

### Inbox (ActivityPub)
`POST /api/inbox`
- Receives federated activities (Follow, Like, Announce, Undo, Create)
- An inbound `Create` Note is stored as a hidden mirror, not shown in any local
  feed; Like/Announce still update Fresh/reload counters

### Federated actions (still live)
`POST /api/federated/posts/:id/reply`
`POST /api/federated/posts/:id/boost`
`DELETE /api/federated/posts/:id/boost`
- Authenticated, signed ActivityPub actions on a mirrored public Note; the
  federated actions mounted under the app's `/api` route remain available
- `GET /api/federated/posts` (the ranked Federated feed) was removed, as were
  the Federated tab and remote profile pages. There is no federated read API.

### Outbox
`GET /api/actors/:username/outbox`

---

## Billing

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/billing/checkout` | Flaxia+ の Stripe Checkout セッション作成 |
| POST | `/api/billing/portal` | Stripe Customer Portal セッション作成 |
| GET | `/api/billing/plan` | Get current user's plan |
| GET | `/api/billing/transactions` | Get the user's payment history |
| POST | `/api/billing/webhook` | Stripe webhook receiver |

### Checkout
`POST /api/billing/checkout`
- Auth: Required (session cookie)
- Body: `{ planId: "flaxia_plus" }`
- Returns: `{ sessionId, url }` — redirect to Stripe Checkout
- Errors: `400` unsupported plan, `401` unauthorized, `409` already subscribed

### Portal
`POST /api/billing/portal`
- Auth: Required
- Returns: `{ url }` — Stripe Customer Portal (cancel / payment method / invoices)

### Get Plan
`GET /api/billing/plan`
- Auth: Optional
- Returns: `{ plan, planName, status, expiresAt, cancelAtPeriodEnd }`

### Get Transactions
`GET /api/billing/transactions`
- Auth: Required
- Returns: `{ transactions: [...] }` (latest 50)

---

## Marketplace

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/market/checkout` | Create Stripe Checkout session for content purchase |

### Market Checkout
`POST /api/market/checkout`
- Auth: Required (session cookie)
- Body: `{ postId: string, amount: number (100-50000), title?: string }`
- Returns: `{ sessionId, url }` — redirect to Stripe Checkout
- Note: Flaxia++ / Flaxia# subscribers get free access

---

## Admin

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/admin/alerts` | List moderation alerts |
| POST | `/api/admin/alerts/:id/resolve` | Resolve alert |
| GET | `/api/admin/hidden-posts` | List hidden posts |
| POST | `/api/admin/hidden-posts` | Hide a post |
| DELETE | `/api/admin/hidden-posts/:id` | Unhide post |
| GET | `/api/admin/users` | List all users |
| PATCH | `/api/admin/users/:id` | Update user status |
| GET | `/api/admin/file-blocklist` | List file blocklist entries |
| POST | `/api/admin/file-blocklist` | Add/refresh an entry `{ kind, value, signature?, reason? }` |
| DELETE | `/api/admin/file-blocklist/:id` | Remove an entry |

---

## Bug Reports

### Create Public Bug Report

`POST /api/bug-reports` (authenticated, `multipart/form-data`)

- Fields: `feature` (optional), `summary` (required, ≤100 chars), `details` (required, ≤5,000 chars), `reproduction` (optional, ≤2,000 chars), `language` (`ja` or `en`), `publicConfirmation=true`.
- Optional screenshot: one PNG/JPEG/WebP/GIF image, ≤5 MB, requires `screenshotConsent=true`. The image is uploaded to R2 and linked from the issue.
- Optional diagnostics: `diagnosticsConsent=true` plus a small JSON object with `appVersion`, `commit`, `os`, `browser`, and `occurredAt`.
- Creates a public GitHub Issue in `TeamFlaxia/flaxia` through the GitHub App and returns `{ issueNumber, issueUrl }`.
- Per-user limit: 3 reports per UTC day. Identical retries return the existing issue with `duplicate: true`; a report still processing returns 409.
- D1 stores only reservation metadata (a content fingerprint, issue URL, and expiry). Report text, diagnostics, and screenshots are never written to D1; expired rows are removed by the scheduled backend worker.
- Requires `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, and `GITHUB_APP_PRIVATE_KEY` (see `docs/deployment.md`). Returns 503 when the integration is not configured.

---

## Misc

### Sitemap
`GET /sitemap.xml`

### Avatar
`GET /api/avatar/:userId`

### Link Preview
`POST /api/link-preview`
- Body: `{ url }`
- Returns: `{ title, description, image, url }`

### Manual NSFW moderation (admin only)

- `POST /api/admin/posts/:id/nsfw` requires an authenticated administrator.
- Adds `nsfw` to the existing hashtags, preserving other tags and the hidden state.
- Idempotent: returns `{ success: true, changed: boolean }`.
- Returns 401 for guests, 403 for non-admins, 404 for missing posts, 503 without a database, and 500 on write failure.
- Available from the admin Alerts tab by post ID or an alert’s Mark as NSFW button; does not require reports or Crowd scanning.

### Flaxia AI Indexed

Post responses include `ai_indexed: boolean`: the current post text has a completed
embedding stored in `post_embeddings`. The check beside the menu has the tooltip
“Flaxia AI Indexed — Flaxia AIにインデックスされています”. This is an indexing
indicator, independent of NSFW screening and moderation. It applies to text-only
posts and posts with images, games, or other attachments; it does not claim that
image pixels or game contents have been indexed.

Migration `0111_embedding_source_sha.sql` records the SHA-256 of the embedded
text. Pending/failed jobs, old results for edited text, and historical embeddings
without a source hash do not display the check. Edits enqueue re-indexing. Signed
callbacks bind the result to the submitted text and ignore stale results.

The admin `POST /api/admin/backfill-embeddings` also re-indexes historical rows
without a source hash.
