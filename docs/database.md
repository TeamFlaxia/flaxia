# Database Schema

## Overview

Flaxia uses Cloudflare D1 (SQLite-compatible) with migrations in `migrations/`.

## Core Tables

### `users`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | nanoid, PK |
| email | TEXT | Unique |
| username | TEXT | Unique, used in URLs |
| display_name | TEXT | |
| bio | TEXT | |
| avatar_key | TEXT | R2 key for avatar |
| password_hash | TEXT | Legacy only; always `''` on SRP accounts |
| srp_salt | TEXT | SRP salt; `NULL` = pre-SRP account |
| srp_verifier | TEXT | SRP verifier `v` (the server never computes `x`) |
| srp_group | TEXT | SRP group (`2048`) |
| srp_kdf | TEXT | `sha256-v1` or `pbkdf2-600k-v2` (migration 0090) |
| trust_score | REAL | 0.1–1.0; authors below 0.6 are excluded from For You |
| repetition_score | REAL | Share of recent posts in near-duplicate clusters |
| trust_updated_at | TEXT | Last trust recalculation |
| equipped_title_id | TEXT | FK → titles(id); title shown after the username |
| created_at | TEXT | ISO 8601 |

### `titles`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK, stable identifier used by award code |
| icon | TEXT | Image URL shown before the name (emoji glyphs are not rendered) |
| name | TEXT | English display name |
| name_ja | TEXT | Japanese display name |
| description | TEXT | English description |
| description_ja | TEXT | Japanese description |
| sort_order | INTEGER | Catalog ordering |
| created_at | TEXT | ISO 8601 |

### `user_titles`
| Column | Type | Notes |
|---|---|---|
| user_id | TEXT | FK → users(id), PK part |
| title_id | TEXT | FK → titles(id), PK part |
| awarded_at | TEXT | When the title was earned |

Titles are granted by achievement systems (for example Arcade clears) via
`awardTitle()` in `functions/lib/titles.ts`. New accounts receive
`flaxian_newcomer` when their profile is created (local registration or the
Flaxia Auth exchange), and existing accounts receive it on their next successful
login. `users.equipped_title_id` stores at most one title per user; it must be
owned in `user_titles` before it can be equipped.

### `sessions`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK |
| user_id | TEXT | FK → users(id) |
| token | TEXT | Session token (hashed) |
| expires_at | TEXT | |
| created_at | TEXT | |

### `posts`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | nanoid, PK |
| user_id | TEXT | FK → users(id) |
| text | TEXT | ≤ 200 chars for every stored post (no UI folding / on-demand Note fetch) |
| hashtags | TEXT | JSON array |
| payload_key | TEXT | R2 key for ZIP/SWF |
| payload_type | TEXT | 'zip', 'swf', 'image', 'audio' |
| gif_key | TEXT | R2 key for GIF preview |
| parent_id | TEXT | For replies, FK → posts(id) |
| fresh_count | INTEGER | Denormalized like count |
| reload_count | INTEGER | Denormalized reload (retweet) count |
| visibility | TEXT | `public` (default) / `unlisted` / `private` (Followers only) / `direct`; added by migration 0148 |
| created_at | TEXT | ISO 8601 |

Visibility applies to every stored post, local or remote. `public` /
`unlisted` are visible to everyone, `private` only to the author and local
followers (`follows`), and `direct` only to the author and local users listed
in the `mentions` JSON (`user_id`). For a remote Note (`actor_id IS NOT NULL`),
`visibilityFromInboundAudience()` in `functions/lib/activitypub/handlers.ts`
derives `public` / `unlisted` / `private` / `direct` from the `to`/`cc` audience
of the inbound Create/Note (read from both the activity and the object) and
stores the result instead of leaving the column at its default. Every read path
— timeline, search v2, thread and single-post — applies the
same visibility predicate (see `visibilityFilter` in
`functions/api/routes/posts/helpers.ts`); ActivityPub note/outbox endpoints
never expose non-public posts.

### `post_attachments`
Multiple image/audio/video/PDF files per post (max 4, or 32 for Flaxia+). Game payloads
(zip/swf/html) keep using the legacy single-key columns on `posts`.

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | autoincrement, PK |
| post_id | TEXT | FK → posts(id), ON DELETE CASCADE |
| r2_key | TEXT | `gif\|audio\|video\|docs/{postId}/{position}{ext}` |
| kind | TEXT | 'image', 'audio', 'video', 'document' (CHECK) |
| position | INTEGER | 1..4 display order |
| created_at | INTEGER | unixepoch |

`kind` is derived from the `r2_key` prefix, not stored independently: `gif` → `image`,
`audio` → `audio`, `video` → `video`, `docs` → `document` (PDF). Served by
`/api/images|audio|video|documents/*` respectively. The CHECK constraint was widened to
include `document` by migration `0096_attachment_documents.sql`, which rebuilds the table
(SQLite cannot `ALTER` a CHECK constraint).

Index: `idx_post_attachments_post (post_id, position)`

### `search_documents` / `search_fts`
Search index for `/api/search/v2` (migration `0142_search_v2.sql`).

| Column | Type | Notes |
|---|---|---|
| rowid | INTEGER | PK; also the FTS5 content rowid |
| document_type | TEXT | 'post' or 'user' (CHECK) |
| ref_id | TEXT | posts.id / users.id |
| author_id | TEXT | Owner of the document |
| author | TEXT | Username |
| title | TEXT | Display name (users); empty for posts |
| body | TEXT | Post text + game description, or user bio |
| tags | TEXT | JSON hashtag array (posts) |
| is_game | INTEGER | 1 when the post has a payload/swf key |
| created_at | TEXT | ISO 8601 |
| updated_at | TEXT | ISO 8601, refreshed by triggers |

`search_fts` is an FTS5 external-content table (`content='search_documents'`,
`content_rowid='rowid'`) using the `trigram` tokenizer so CJK substrings work.
Triggers on `posts` and `users` keep both tables in sync; they only fire when an
indexed column actually changes so counter bumps (impressions, fresh, reload,
bookmark) do not rewrite the FTS row.

### `freshs` (Likes)
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| user_id | TEXT | FK → users(id) |
| PRIMARY KEY | (post_id, user_id) | |

### `follows`
| Column | Type | Notes |
|---|---|---|
| follower_id | TEXT | FK → users(id) |
| followee_id | TEXT | FK → users(id) |
| PRIMARY KEY | (follower_id, followee_id) | |

### `shares`
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| user_id | TEXT | FK → users(id) |
| PRIMARY KEY | (post_id, user_id) | |

### `bookmarks`
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| user_id | TEXT | FK → users(id) |
| PRIMARY KEY | (post_id, user_id) | |

### `notifications`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK |
| user_id | TEXT | Recipient |
| actor_id | TEXT | Who performed action |
| type | TEXT | 'fresh', 'follow', 'reply', 'share' |
| post_id | TEXT | Related post (nullable) |
| read | INTEGER | 0/1 |
| created_at | TEXT | |

### `mentions`
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| user_id | TEXT | FK → users(id) |
| PRIMARY KEY | (post_id, user_id) | |

## ActivityPub Tables

### `ap_actor_keys`
| Column | Type | Notes |
|---|---|---|
| user_id | TEXT | FK → users(id), PK |
| private_key | TEXT | RSA private key |
| public_key | TEXT | RSA public key |

### `ap_followers`
| Column | Type | Notes |
|---|---|---|
| user_id | TEXT | Local user |
| actor_url | TEXT | Remote actor URL |
| inbox_url | TEXT | Remote inbox |
| status | TEXT | 'pending', 'accepted' |
| created_at | TEXT | |

### `ap_liked`
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| actor_url | TEXT | Remote actor URL |
| PRIMARY KEY | (post_id, actor_url) | |

### `ap_shares`
| Column | Type | Notes |
|---|---|---|
| post_id | TEXT | FK → posts(id) |
| actor_url | TEXT | Remote actor URL |
| PRIMARY KEY | (post_id, actor_url) | |

### Legacy federated discovery tables

`ap_pool_metrics`, `ap_pool_language`, `ap_actor_rank` and
`ap_discovery_locks` backed the removed inbound popularity pool and ranked
Federated feed. Migration `0158_clear_federated_pool_data.sql` deleted their
data (`DELETE`, replay safe). The **tables are intentionally left in place** so
older deployments and replayed migrations can still run their DDL; no current
code reads or writes them. Inbox-delivered remote posts in `posts` are not
touched. See `docs/activitypub.md`.

## Ads Tables

### `ads`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | nanoid, PK |
| title | TEXT | Admin label |
| body_text | TEXT | ≤ 200 chars |
| payload_key | TEXT | R2 key |
| payload_type | TEXT | 'zip', 'swf', 'gif', 'image' |
| click_url | TEXT | Destination URL |
| active | INTEGER | 0/1 |
| impressions | INTEGER | Counter |
| clicks | INTEGER | Counter |
| created_at | TEXT | |

### `ad_interactions`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK |
| ad_id | TEXT | FK → ads(id) |
| duration_ms | INTEGER | |
| created_at | TEXT | |

### `ad_config`
| Column | Type | Notes |
|---|---|---|
| key | TEXT | PK (e.g., 'every_n') |
| value | TEXT | |

### `subscriptions`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK |
| user_id | TEXT | FK → users(id) |
| stripe_subscription_id | TEXT | UNIQUE |
| stripe_customer_id | TEXT | |
| plan_id | TEXT | `flaxia_plus`, `flaxia_plus_plus`, `flaxia_sharp` |
| status | TEXT | `active`, `canceled`, `past_due`, `incomplete`, `incomplete_expired`, `trialing`, `unpaid`, `paused` |
| cancel_at_period_end | INTEGER | 1 = 期間終了時に解約（migration 0088） |
| current_period_start | TEXT | ISO 8601 |
| current_period_end | TEXT | ISO 8601 |
| created_at | TEXT | ISO 8601 |
| updated_at | TEXT | ISO 8601 |

### `transactions`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK |
| user_id | TEXT | FK → users(id) |
| post_id | TEXT | FK → posts(id) (marketplace only) |
| stripe_session_id | TEXT | UNIQUE |
| stripe_payment_intent_id | TEXT | |
| stripe_invoice_id | TEXT | UNIQUE（継続課金の請求、migration 0088） |
| type | TEXT | `subscription` or `marketplace` |
| plan_id | TEXT | (subscription only) |
| amount | INTEGER | Amount in JPY |
| currency | TEXT | Default: `jpy` |
| status | TEXT | `pending`, `completed`, `failed`, `refunded` |
| metadata | TEXT | JSON (optional) |
| created_at | TEXT | ISO 8601 |

### `stripe_events`
Webhook の `event.id` を記録し、Stripe の再送を冪等に処理する（migration 0088）。

| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK (Stripe event id) |
| type | TEXT | Event type |
| created_at | TEXT | ISO 8601 |

`users.stripe_customer_id` は Stripe Customer を保持し、checkout ごとの
Customer 二重作成を防ぐ（migration 0088）。

## Personal Vault (E2EE)

Encrypted personal storage (drafts, notes, settings) — threat model and key
hierarchy in `docs/e2ee.md`. Every value below is opaque ciphertext produced
in the browser; migrations `0091` (tables) and `0092` (device pairing).

The device that enables the vault is inserted into `device_keys` in the same
batch (active, empty pairing fields, id chosen by the client) so even the
first device has a row that can be revoked.

### `vault_keys`
| Column | Type | Notes |
|---|---|---|
| user_id | TEXT | PK → users(id) |
| salt | TEXT | 16 B, salts the password-derived KEK |
| recovery_salt | TEXT | 16 B, independent of `salt` |
| kdf_params | TEXT | JSON `{"alg":"PBKDF2-SHA256","iterations":600000}` |
| wrapped_vk | TEXT | `base64(iv).base64(ct)`, KEK-wrapped VK |
| recovery_blob | TEXT | `base64(iv).base64(ct)`, REK-wrapped VK |
| vk_version | INTEGER | incremented on rotation |

### `device_keys`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | PK, shown in the joiner's QR |
| user_id | TEXT | FK → users(id) |
| label | TEXT | user-visible device name |
| state | TEXT | `pending` → `active` (check-constrained) |
| peer_pub | TEXT | joiner's ephemeral X25519 public key (base64) |
| approved_pub | TEXT | approver's ephemeral X25519 public key (base64) |
| wrapped_vk | TEXT | VK wrapped under the pairing secret; `''` while pending |
| created_at | TEXT | |
| expires_at | TEXT | pending only; QR dies after this (default +10 min) |
| last_seen_at | TEXT | set when a pairing is approved |

### `vault_items`
| Column | Type | Notes |
|---|---|---|
| id | TEXT | client-generated, part of PK, also the AAD |
| user_id | TEXT | part of PK |
| item_key_wrapped | TEXT | VK-wrapped per-item key |
| payload | TEXT | AES-256-GCM ciphertext of the body |
| kind | TEXT | `draft` / `note` / `settings` |
| vk_version | INTEGER | VK version at wrap time |

## File Security Tables

### `file_scans`
One row per uploaded R2 object — features extracted in the Worker plus the
asynchronous ClamAV verdict (migration 0097).

| Column | Type | Notes |
|---|---|---|
| r2_key | TEXT | PK — the R2 object key |
| sha256 | TEXT | Full-content digest (always present) |
| kind | TEXT | `image` / `zip` / `pdf` / `video` / `audio` / `other` |
| structure_hash | TEXT | ZIP entry-list hash (zip only) |
| text_hash | TEXT | Normalized text hash (PDF only) |
| phash | TEXT | 16-hex image hash, or comma-separated video keyframes |
| status | TEXT | `pending` → `submitted` → `clean` / `infected` / `failed` / `skipped` |
| detail | TEXT | ClamAV signature name, or the skip/failure reason |
| task_id | TEXT | Orchestrator container task id |
| created_at | TEXT | |
| scanned_at | TEXT | Set when a verdict lands |

Indexes: `idx_file_scans_sha256`, `idx_file_scans_status (status, created_at)`.

The sha-aware upsert means re-uploading identical bytes preserves a
`clean`/`infected` verdict (no duplicate orchestrator work); different bytes
reset the row to `pending`. All checks are exact-match lookups — there is no
pruning, rows live as long as the object.

### `file_blocklist`
The admin-curated deny list that upload and verdicts are matched against
(migration 0097).

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| kind | TEXT | `sha256` / `structure_hash` / `text_hash` / `phash` / `signature` |
| value | TEXT | Match target: 64-hex digest, 16-hex phash, or signature text |
| signature | TEXT | Display name reported when this entry matches |
| reason | TEXT | Free text (≤ 500 chars) |
| added_by | TEXT | Admin user id, or `system` for auto-blocked ClamAV hits |
| created_at | TEXT | |

`UNIQUE(kind, value)` — re-adding refreshes the row instead of duplicating.
`sha256` / `structure_hash` / `text_hash` / `signature` match by exact value;
`phash` matches by Hamming distance ≤ 8, computed in JS (SQLite has no
popcount and the table stays small).

## Other Tables

- `reports` — User reports with reason and status
- `ng_words` — Filtered words
- `hidden_posts` — Hidden/moderated posts
- `post_thumbnails` — Generated thumbnails for ZIP/SWF posts
- `polls` — Poll options and votes (`image_key`, migration 0162, references an optional
  image attachment slot owned by the poll's post)
- `posts.scheduled_at` (migration 0162) — Planned publication instant for `status = 'scheduled'`
  posts; indexed with `idx_posts_scheduled_due (status, scheduled_at)` for the due publisher
- `post_nsfw_scans` — NudeNet screening progress, one row per (post, media_key)
  (migration 0095); multi-image posts get a verdict per attached image.
  `content_sha` (migration 0100) binds each verdict to the exact bytes screened
  so an image swapped in under the same key is re-screened, and `task_id` ties
  a callback to the submission it answers so a stale verdict is ignored.
