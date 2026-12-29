# Deployment

## Admin bootstrap (#134)

Admin rights live on `users.role`, not on usernames. After migrating, assign the first admin directly in D1:

```bash
npm run migrate:prod
wrangler d1 execute flaxia --remote --command "UPDATE users SET role='admin' WHERE username='<name>'"
```

`ADMIN_USERNAMES` in `wrangler.toml` stays empty in the repo; it is only a bootstrap fallback (local `dev:*` scripts set a test value). Never commit a real username there.

## Overview

Flaxia consists of several independently deployed components. The auth and mail
Workers live in their own repositories; the rest are deploy units inside this
repo:

| Component | Config | Deployment Command |
|---|---|---|
| Main Pages (SvelteKit SSR + API) | `wrangler.toml` | `npm run deploy` |
| Auth Worker (`flaxia-auth`, separate repo) | `../flaxia-auth/wrangler.jsonc` | run from the `TeamFlaxia/flaxia-auth` repo |
| Mail Worker (`flaxia-mail`, separate repo; no `workers.dev` route) | `../flaxia-mail/worker/wrangler.toml` | deploy from the `TeamFlaxia/flaxia-mail` repo |
| Queue Worker (ActivityPub delivery, `flaxia-ap-delivery`) | `wrangler.worker.toml`, `functions/queue-worker.ts` | GitHub Actions `deploy-queue` |
| Sandbox Worker (`flaxia-sandbox`) | `wrangler.sandbox.toml` | `npm run deploy:sandbox` |
| DO Worker (`notif-stream`) | `do-worker/wrangler.toml` | `npm run deploy:do` |
| Multiplayer Worker (`multiplayer-worker`) | `multiplayer-worker/wrangler.toml` | `npm run deploy:multiplayer` |
| Wisp Worker (`flaxia-wisp`, `wisp.flaxia.app`) | `wisp-worker/wrangler.toml` | GitHub Actions `deploy-wisp` (`npm run deploy:wisp`) |
| Status Worker (`status.flaxia.app`) | `status-worker/wrangler.toml.example`（設定は未作成） | 現在デプロイ不可（下記参照） |

Repo / データ所有 / secret / デプロイ順の全体像は
`docs/architecture/service-map.md` を参照。

## Package distribution

**No Flaxia package is published to the npm registry.** Packages stay public (no
`private` flag) so anyone can read them, but a `prepublishOnly` script refuses to
publish. Distribution is two things only:

1. A committed tarball inside the consumer (`vendor/*.tgz`, referenced as a
   `file:` dependency in `package.json`).
2. A GitHub Release asset (the same tarball) on the producer's repo.

| Package | Consumer reference | Release asset |
|---|---|---|
| `@flaxia/node` 0.11.7 | `flaxia/vendor/flaxia-node-0.11.7.tgz` | `https://github.com/TeamFlaxia/flaxia-crowd/releases/download/node-v0.11.7/flaxia-node-0.11.7.tgz` |
| `@flaxia/sdk` 0.9.1 | `flaxia/vendor/flaxia-sdk-0.9.1.tgz` | `https://github.com/TeamFlaxia/flaxia-crowd/releases/download/sdk-v0.9.1/flaxia-sdk-0.9.1.tgz` |
| `@flaxia/mail-contract` 0.1.1 | `flaxia/vendor/flaxia-mail-contract-0.1.1.tgz` | `https://github.com/TeamFlaxia/flaxia-mail/releases/download/contract-v0.1.1/flaxia-mail-contract-0.1.1.tgz` |

Upgrading a package means bumping the tarball in `vendor/`, updating the `file:`
path, and re-running the install; there is no semver range to resolve. For
`@flaxia/node`, also bump `CROWD_NODE_VERSION` in `shared/crowd-node.ts` and the
entry-path test, then re-run `npm run build` so `/crowd/v<version>-0/` and the
generated CSP hashes are refreshed (see `docs/web-index.md`).

The **Game SDK is not distributed at all**: it is served from the sandbox origin
as `/sdk/game.js` (IIFE, global `FlaxiaGame`) and is part of the sandbox deploy.

### Crowd browser assets

The Crowd node bundle the browser loads is copied from
`node_modules/@flaxia/node/dist` into the Pages build output at
`/crowd/v0.11.7-0/`. It is therefore **same-origin** (`flaxia.app`), versioned by
path, and served with an immutable cache header; it ships with the ordinary Pages
deploy. There is no unpkg asset proxy — only `/api/crowd/webhook` and
`/api/crowd/scan-file` remain as Crowd routes. CSP still allows `unpkg.com` for
Ruffle (the third-party Flash player) and nothing of ours.

### Browser node orchestrator URL

The bundle is same-origin, but the node it runs can register/signal with any
Crowd orchestrator. Set the **build-time** variable
`VITE_CROWD_ORCHESTRATOR_URL` (see `.env.example`):

```bash
VITE_CROWD_ORCHESTRATOR_URL=https://crowd.example.com npm run build
```

It is baked into the bundle by `vite.config.ts` and passed to
`initFlaxiaNode({ orchestratorUrl })`. With no value (the default), nodes use
`https://crowd.flaxia.app`. The value must be HTTPS, carry no userinfo, query or
hash, and use only port 443; any other value is rejected with a console warning
and the public default is used. A path prefix is kept, while a trailing
`/crowd` is dropped because the node appends `/crowd/*` routes itself.

On GitHub Actions, set the repository **Variable** (not Secret)
`VITE_CROWD_ORCHESTRATOR_URL`; `deploy.yml` passes it to the build step. An
unset/empty variable keeps the default. Changing it requires a rebuild and
redeploy — it is not read at runtime. This affects only the visitor-side node;
the server-side task submission URL is the separate Wrangler var
`CROWD_ORCHESTRATOR_URL` in `wrangler.toml`.

## Flaxia Mail (`docs/mail.md`)

**Mail は独立デプロイ。** Worker・D1・R2・queue は `TeamFlaxia/flaxia-mail` リポジトリが
所有し、共有契約は `@flaxia/mail-contract`（mail address / WebCrypto・HMAC / ECIES）。
Flaxia 側ではこの契約を npm からではなく `vendor/flaxia-mail-contract-0.1.1.tgz`
（`file:` 依存）として参照する。Flaxia 側に残るのは `functions/api/routes/mail.ts` の proxy、
`src/lib/mail/*` と `src/routes/mail/*` の UI、`MAIL_SERVICE` binding、および
`MAIL_INTERNAL_SECRET` の設定だけ。`MAIL_THREAD_SECRET` は Worker 側で管理する。
`mail-worker/` と `npm run deploy:mail` は分割完了に伴いこのリポジトリから削除済み。

デプロイ順は **mail → pages**。Pages は `MAIL_SERVICE` を service 名で解決するため、
Flaxia の mail API 側に変更が入るときは先に `flaxia-mail` をデプロイする
（`.github/workflows/deploy.yml` の `deploy-queue` も mail internal API の変更前に
mail をデプロイするようコメントしている）。

Mail は apex `flaxia.app` の `@flaxia.app` メールボックス。既存の human Email Routing 転送は削除され、ユーザーメールは Mail Worker（`flaxia-mail`）へ向き、未知の宛先は 550 で拒否される（D6）。`postmaster@flaxia.app` と `abuse@flaxia.app` の2件だけは Email Routing で `teamflaxia@proton.me` へ転送される例外（`docs/mail.md` §11.1.3）。

```bash
# flaxia-mail リポジトリ（worker/ が Worker の root。deploy は CI と同じ手順）
npx wrangler d1 create flaxia-mail                   # 初回のみ
npx wrangler r2 bucket create flaxia-mail-content    # 初回のみ
npx wrangler queues create flaxia-mail-queue         # 初回のみ
npx wrangler queues create flaxia-mail-dlq           # 初回のみ

cd worker
npx wrangler d1 migrations apply flaxia-mail --remote  # deploy より先に適用
npx wrangler deploy
npx wrangler secret put MAIL_INTERNAL_SECRET
npx wrangler secret put MAIL_THREAD_SECRET
```

```bash
# Flaxia リポジトリ（Pages と scheduled queue worker）
npx wrangler pages secret put MAIL_INTERNAL_SECRET --project-name flaxia
npx wrangler secret put MAIL_INTERNAL_SECRET --config wrangler.worker.toml
```

`database_id` は `flaxia-mail` リポジトリの `worker/wrangler.toml` にコミット済み。
DB を作り直した場合だけ、その値を更新してコミットする。P2 (MIME parse / 暗号化保存 /
threading / 一覧・スレッド UI) は実装済みで、2026-11-07 の apex cutover 以降
`MAIL_INBOUND_ENABLED=1` で受信している。受信を止めたい障害時だけ `"0"` にして再デプロイする。

DNS/MX/SPF/DKIM/DMARC の手順は `docs/mail.md` §11.1 を参照。メール関連レコードは DNS-only（proxy しない）。apex cutover は 2026-11-07 に実行済みで、catch-all は Mail Worker に向いている。再構築・障害時の手順は `docs/mail.md` §11.1 を正とする。

### postmaster/abuse 転送（Cloudflare ダッシュボード作業）

コード変更は不要。Cloudflare Email Routing で以下を設定します：

1. **宛先（Destination）を登録・検証** — `teamflaxia@proton.me` を Destination Address として追加。Cloudflare から届く確認メールを proton.me 側で承認する。未検証の宛先への転送ルールは作成できない。
2. **ルーティングルール（Custom address）** — `postmaster@flaxia.app` → `teamflaxia@proton.me`、`abuse@flaxia.app` → `teamflaxia@proton.me` の2件を作成。どちらのルールも catch-all（Mail Worker 行き）の上位に置く。
3. **検証** — 外部アドレスから `postmaster@flaxia.app` / `abuse@flaxia.app` 宛にテスト送信し、proton.me 側に届くことを確認する。届かなければ Email Routing の「Domain status」が `Active` になっているか、宛先が `Verified` かを確認する。
4. **注意** — この2アドレスのメールは Flaxia Mail の暗号化境界の外（proton.me 上で平文として格納される）。プライバシーポリシー等では「Flaxia Mail の暗号化はこの2アドレスには適用されない」と案内すること。

## Main Pages Deployment

`npm run build` uses `@sveltejs/adapter-cloudflare`: it writes `_worker.js` and
the static assets to `.svelte-kit/cloudflare`, which is also
`pages_build_output_dir` in `wrangler.toml`. `npm run build:native` is a
different build (static SPA into `dist/`) for Capacitor and Tauri only — never
deploy that directory to Pages.

```bash
# vite.config.ts bakes both origins into the bundle at BUILD time. The deploy
# workflow sets SANDBOX_ORIGIN only; production builds therefore leave
# CONTENT_ORIGIN empty. Set CONTENT_ORIGIN on the build command explicitly if a
# build needs it — changing it at deploy time cannot affect a built bundle.
SANDBOX_ORIGIN=https://sandbox.flaxia.app npm run build
npm run deploy

# `npm run deploy` runs:
#   wrangler pages deploy .svelte-kit/cloudflare
```

The Pages build output is in `.svelte-kit/cloudflare/`.

## Android closed testing (Google Play)

The Release workflow (`.github/workflows/release.yml`) uploads the signed AAB
from a `v*` tag to Google Play's closed-testing track after it publishes the
GitHub release assets. The upload is skipped when the service account secret is
not configured, so releases keep working without Play access.

Setup:

1. In Google Cloud, enable the **Google Play Android Developer API** for the
   project, create a service account, and download a JSON key.
2. In Play Console → **Users and permissions**, invite the service account
   email and give it release permissions for `app.flaxia.app` (including
   creating releases on closed tracks).
3. Make sure the app has a closed-testing track (the default track name is
   `alpha`; custom closed tracks use their own name).
4. Add the JSON key as the repository secret
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
5. Optionally set the repository variable `GOOGLE_PLAY_TRACK` to the track name
   (defaults to `alpha`).

The AAB must be signed with the upload key whose certificate is registered in
Play Console (the same `ANDROID_KEYSTORE*` secrets used for the GitHub release).
The Play `versionCode` comes from the release tag
(`scripts/android-version-code.mjs`), so a tag can be uploaded only once: if a
release must be rebuilt after the Play upload, bump the version and create a
new tag instead of re-running the same one.

## Crowd integration secrets

The Crowd worker signs every webhook delivery with its dedicated
`WEBHOOK_SIGNING_SECRET` (`X-Flaxia-Signature` / `X-Flaxia-Timestamp` /
`X-Flaxia-Nonce`). Set the same value on the Pages project so callbacks verify:

```bash
npx wrangler pages secret put CROWD_API_KEY --project-name flaxia
npx wrangler pages secret put CROWD_WEBHOOK_SIGNING_SECRET --project-name flaxia
```

The legacy `?sig=` query contract is retired: without
`CROWD_WEBHOOK_SIGNING_SECRET`, every callback is rejected `401` (unsigned
callbacks are accepted only by an unconfigured localhost dev/test server).
`CROWD_WEBHOOK_SECRET` now only keys the short-lived scan-file tickets and
defaults to `CROWD_API_KEY`. The `crowd_webhook_nonces` table from migration
`0129_crowd_webhook_nonces.sql` stores the replay guard; apply migrations
before deploying.

## GitHub bug reports (#263)

Apply D1 migrations before deploying this feature; migration `0128_bug_report_submissions.sql` provides submission reservations and rate limits. The table stores only reservation metadata (a content fingerprint, issue URL, and expiry), never report text, diagnostics, or screenshots; the scheduled queue worker (`flaxia-ap-delivery`) removes expired rows daily.

The Settings → Other → Report a bug form creates public issues in
`TeamFlaxia/flaxia`. Configure a GitHub App installed on that repository with
**Issues: read and write** permission. Keep the App ID, installation ID, and
private key in Pages Secrets; local development can use `.dev.vars`:

```bash
npx wrangler pages secret put GITHUB_APP_ID --project-name flaxia
npx wrangler pages secret put GITHUB_APP_INSTALLATION_ID --project-name flaxia
npx wrangler pages secret put GITHUB_APP_PRIVATE_KEY --project-name flaxia
```

The private key may be the PEM downloaded from GitHub. The installation token
is created server-side for each submission and is never sent to the browser.
If credentials are missing, the form reports that submission is unavailable.
Redeploy the queue worker (`flaxia-ap-delivery`, below) to enable its daily
cleanup of expired
reservation rows.

## Queue Worker (`flaxia-ap-delivery`)

This worker consumes the ActivityPub delivery queue. GitHub Actions deploys it
as `flaxia-ap-delivery` in the `deploy-queue` job; deploying it under another
name leaves the queue bound to a stale worker and posts silently stop
federating.

```bash
npx wrangler deploy functions/queue-worker.ts \
  --config wrangler.worker.toml \
  --name flaxia-ap-delivery
```

The compatibility date lives only in `wrangler.worker.toml` (currently
`2026-06-02`) so production and local runs use the same runtime behaviour.

`wrangler.worker.toml` sets the same name, so a plain
`npx wrangler deploy --config wrangler.worker.toml` targets the consumer too.

### Scheduled jobs

The same worker keeps its delivery queue consumer and these scheduled crons
(`wrangler.worker.toml`):

| Cron | Job |
|---|---|
| `0 4 * * *` | Dataset export plus cleanup: stale pending posts, pending account/Mail deletions, unreferenced profile images, stale trust scores, expired bug-report reservations, and a bounded pending-embedding drain |
| `30 4 * * *` | ActivityPub **DLQ retention**: delete dead letters older than `AP_DLQ_RETENTION_DAYS` (14) from `ap_dlq` |
| `0 * * * *` | Common Crawl ingestion drain and game-title backfill |
| `*/5 * * * *` | Publish due scheduled posts (also drained lazily from `GET /api/posts`) |

Apply migrations (`npm run migrate:prod`) before deploying the worker; they are
replay safe. The ActivityPub **delivery queue, its dead-letter queue and the
DLQ retention cron are unchanged** — only the inbound discovery side was
removed.

The former `17 3 * * *` actor-ranking cron (`ap_actor_rank`) and
`5 * * * *` pool-discovery/prune cron (`ap_pool_metrics`, `ap_pool_language`)
no longer exist. `functions/lib/activitypub/ap-pool.ts`,
`functions/lib/activitypub/actor-rank.ts` and
`functions/api/routes/federated-discovery.ts` were deleted, along with the
`AP_POOL_SEED_DOMAINS`, `AP_POOL_SEED_ACTORS` and
`AP_POOL_PREFERRED_LANGUAGE` bindings. Migration
`0158_clear_federated_pool_data.sql` empties those tables; they remain on disk
only for migration replay safety (see `docs/activitypub.md`). Outbound
ActivityPub — delivery, inbox, WebFinger/actor documents and the signed
reply/boost actions — stays live.

## Sandbox Worker

```bash
npm run deploy:sandbox

# This runs:
# npm run build:game-loader && wrangler deploy src/sandbox-worker.ts --config wrangler.sandbox.toml
```

The sandbox worker serves ZIP/HTML5 content from R2 at the sandbox origin (`sandbox.flaxia.app`).

## Wisp Worker (`flaxia-wisp`)

Theia の Wisp v1 プロキシ（`wisp.flaxia.app`、WebSocket で TCP を多重化）と実験的
LLM API forwarder（`https://wisp.flaxia.app/llm/<provider>/...`）を提供する Worker です。
契約は `docs/wisp.md`、設定は `wisp-worker/wrangler.toml`、実装は `wisp-worker/src/` にあります。

```bash
npm run deploy:wisp
# This runs:
# wrangler deploy --config wisp-worker/wrangler.toml
```

main では CI 成功後の Deploy ワークフロー（`deploy-wisp` ジョブ）と
`workflow_dispatch` で自動デプロイされます。手動で実行する場合も上記コマンドで
デプロイできます。

`wisp-worker/wrangler.toml` の `routes` でカスタムドメイン `wisp.flaxia.app` を宣言しています。
初回デプロイ時に `wisp.flaxia.app` がこの Worker のカスタムドメインとして Cloudflare に割り当てられることを確認してください（`wisp.flaxia.app/*` を Pages にルーティングしないこと）。

チケット署名 secret は Pages と Wisp Worker で同じ値に設定します（`WISP_TICKET_SECRET`）。
未設定の間は `POST /api/theia/wisp-ticket` と Wisp Worker の認証が必要なリクエストが 503 を返します。

```bash
npx wrangler secret put WISP_TICKET_SECRET --config wisp-worker/wrangler.toml
npx wrangler pages secret put WISP_TICKET_SECRET --project-name flaxia
```

`wisp-worker/wrangler.toml` の `compatibility_date` は `2026-06-02` 固定です（デプロイ時に上書きしないこと）。
Pages 側の vars `WISP_URL` / `WISP_LLM_URL` は `wrangler.toml` で管理しています。

## Status Worker (`status.flaxia.app`)

`status.flaxia.app` は Flaxia の各コンポーネント（Web / API / 認証 / Crowd）を定期チェックする
ステータスサイトでしたが、コミット `0f0eadf`（"Remove status-worker and flaxia-status deployment"）で
ワーカー一式（`wrangler.toml` / `src/index.ts` / `public/` / `migrations/`）が削除されました。
現在リポジトリに残るのはテスト用の純粋関数 `status-worker/src/transition.ts` のみで、
`status.flaxia.app` はデプロイされていません。

削除に合わせて `package.json` の `deploy:status` / `dev:status` / `migrate:status` /
`migrate:status:local` も削除済みです（存在しない `status-worker/wrangler.toml` を参照して
必ず失敗するため）。再開する場合の設定雛形として
`status-worker/wrangler.toml.example`（削除前の name / compatibility_date / bindings を復元）を置いてあります。

**再構築手順:**

```bash
# 1. 雛形をコピー
cp status-worker/wrangler.toml.example status-worker/wrangler.toml

# 2. D1 データベースを作成し、database_id を status-worker/wrangler.toml に記述
npx wrangler d1 create flaxia-status

# 3. ワーカー実装・public/・migrations/ を復元（0f0eadf^ から取得できる。
#    transition.ts は現在の実装に置き換わっているため引数の整合が必要）
git show 0f0eadf^:status-worker/src/index.ts

# 4. シークレットを設定（認証シナリオと Crowd 検証に必要）
npx wrangler secret put CROWD_API_KEY        --config status-worker/wrangler.toml
npx wrangler secret put STATUS_TEST_EMAIL    --config status-worker/wrangler.toml
npx wrangler secret put STATUS_TEST_PASSWORD --config status-worker/wrangler.toml

# 5. worker・migrations・設定を復元した後にマイグレーションを適用してデプロイ
npx wrangler d1 migrations apply flaxia-status --local --config status-worker/wrangler.toml
npx wrangler d1 migrations apply flaxia-status --remote --config status-worker/wrangler.toml
npx wrangler deploy --config status-worker/wrangler.toml
```

削除前の構成では、チェック間隔は `[triggers] crons`（毎分。認証は 2 分おき、Crowd 実タスクは 5 分おき）、
公開 API は `/api/status`（最新状態）と `/api/history?check=&days=`（稼働率グラフ用）でした。
ログイン検証用テストアカウント（`STATUS_TEST_USERNAME` と一致させる）は本番 DB に永続化されるため、
強固なパスワードを使い、誤ってコミットしないこと。

## Post-Deployment Steps

1. **Database Migrations** (production):
   The GitHub Actions deployment applies pending D1 migrations before deploying
   Pages. If that step fails, fix the reported migration issue and rerun the
   deployment; do not leave migrations pending.

   For manual recovery when needed:
   ```bash
   npm run migrate:prod
   ```

   本番適用後は pending が 0 であることを必ず確認する:
   ```bash
   npx wrangler d1 migrations list flaxia --remote   # "No migrations to apply!" が出れば OK
   ```

   pending を残したままデプロイすると、サーバーが前提とするスキーマと本番 DB が
   食い違う。例えば添付の `kind` に `'document'` を追加するマイグレーション
   (`0096`) が未適用のまま `POST /api/posts/commit` が `document` を書き込もうと
   すると `CHECK constraint failed: kind` で 500 になる。テストはローカル DB に
   マイグレーションを適用した状態で走るため、この種のずれは CI では検出できない。

2. **Verify**:
   - Main site: `https://flaxia.app`
   - Sandbox: `https://sandbox.flaxia.app`

## Monitoring

```bash
# Tail production logs
wrangler pages deployment tail

# Tail worker logs
wrangler tail --config wrangler.worker.toml
```

## Important Notes

- Both `flaxia-ap-delivery` (queue worker) and `flaxia` (Pages) must be deployed together for ActivityPub to work
- The sandbox origin is a separate Worker (`flaxia-sandbox`) with its own routes
- `wrangler.toml` binds `notif-stream` and `multiplayer-worker` by script name, and `AUTH_SERVICE` / `MAIL_SERVICE` by service name — deploy those services first
- Mail deploys before Pages (Pages only needs `MAIL_SERVICE` plus the HMAC secrets)
- Environment-specific config is handled via Wrangler secrets/vars, not `.env` files in production
- Wisp (`flaxia-wisp`) is an independent Worker; `WISP_TICKET_SECRET` must match between Pages and `wisp-worker/wrangler.toml`

## ActivityPub delivery dead-letter queue (#141)

The deployment workflow ensures the dead-letter queue exists in the same
Cloudflare account before deploying `flaxia-ap-delivery`. For manual deployment,
create it once before deploying with `wrangler.worker.toml`:

```bash
npx wrangler queues create activitypub-delivery-dlq
npx wrangler deploy --config wrangler.worker.toml
```

The `activitypub-delivery` consumer retries a failed delivery **at most three
times** and then moves the message to `activitypub-delivery-dlq` rather than
dropping it silently. The `scripts/ensure-activitypub-dlq.mjs` deploy step
lists the queue again after creating it and fails the deploy when the new
queue is not visible, so a consumer is never bound to a missing queue.

### Durable dead letters

Cloudflare Queues keeps a dead letter only for its retention window (**four
days by default**). Migration `0150_ap_dlq.sql` therefore adds a D1 table that
survives that window. The second `[[queues.consumers]]` in
`wrangler.worker.toml` consumes `activitypub-delivery-dlq`: the worker stores
each message in `ap_dlq` and acknowledges it. It has one bounded retry; a
persistence failure (including a not-yet-migrated database) is logged and the
message is acked instead of looping forever.

### Privacy and retention

A quarantined `Create` can contain a followers-only or direct post. Before
persistence, the worker **redacts the stored copy** of any `Create` whose
`to`/`cc` (on the activity or its object) does not address
`https://www.w3.org/ns/activitystreams#Public`: it removes `content`,
`contentMap`, `to` and `cc` from the activity and its object, keeping the
activity `id`, `type`, `actor`, the object `id`/`type`, the queue envelope
(`type`, `inboxUrl`/`username`, `senderUsername`/`actorId`) and, when the
message carries one, the error reason. Automatic DLQ messages are stored with
`error: NULL` (see below), so the reason is best-effort rather than guaranteed.
Public activities keep their payload verbatim. The original queue
message is never changed, and redaction never affects acknowledgement or
retry behaviour.

D1 is not an indefinite archive. Migration `0152_ap_dlq_retention.sql` adds a
covering index on `(received_at, id)`, and the dedicated `30 4 * * *` cron in
`wrangler.worker.toml` deletes rows older than 14 days:

```sql
DELETE FROM ap_dlq WHERE received_at < ?; -- ISO-8601 cutoff: now - 14 days
```

The cutoff is computed per run from `AP_DLQ_RETENTION_DAYS` in
`functions/queue-worker.ts`; a failed prune is logged and does not block the
other scheduled jobs. To prune manually with a specific cutoff:

```bash
npx wrangler d1 execute flaxia --remote \
  --command "DELETE FROM ap_dlq WHERE received_at < '2026-01-15T00:00:00.000Z'"
```

Inspect what was quarantined with D1:

```bash
npx wrangler d1 execute flaxia --remote \
  --command "SELECT id, queue, error, received_at, substr(payload, 1, 200) AS payload_preview FROM ap_dlq ORDER BY received_at DESC LIMIT 50"
```

`error` is best-effort: `deadLetterFields()` in `functions/queue-worker.ts`
fills it only when the queue message is a `{payload, error}` envelope. Messages
quarantined by the automatic DLQ arrive as the original payload and are stored
with `error: NULL`. For the actual failure reason use the
`wrangler tail --config wrangler.worker.toml` logs as the primary source: the D1
row records *what* was quarantined, not necessarily *why*.

Set up alerts for non-zero DLQ depth in the Cloudflare Queues dashboard as
well: that catches the failures *before* they age out of the queue, while the
`ap_dlq` table is the record of what actually happened.

### Manual redrive

1. Find the row (`id`, `payload`; `error` may be NULL) and fix the root cause —
   a data constraint, a revoked key or a permanently rejecting peer. Start from
   the `wrangler tail --config wrangler.worker.toml` logs rather than `error`:
   the automatic DLQ does not carry a failure reason. Do not replay blindly: a
   poison activity would just fail again.
2. Re-publish the original queue message to `activitypub-delivery`. The
   `payload` column is the JSON body of the original message (`type`,
   `inboxUrl`/`username`, `activity`, `senderUsername`/`actorId`), so the
   redrive goes through the normal delivery path. A non-public `Create` was
   stored with its private body fields removed — reconstruct those from an
   authoritative source before replaying, never from the redacted row:

   ```bash
   npx wrangler d1 execute flaxia --remote \
     --command "SELECT payload FROM ap_dlq WHERE id = '<id>'"
   ```

   Publish that JSON as a message on `activitypub-delivery`, either with the
   "send message" action in the Cloudflare Queues dashboard or with a one-off
   Worker that uses the `AP_DELIVERY_QUEUE` binding from
   `wrangler.worker.toml` (`await env.AP_DELIVERY_QUEUE.send(JSON.parse(payload))`).
   Wrangler has no `queues produce` subcommand; do not invent one.

3. Confirm the delivery in the Worker logs (`wrangler tail --config
   wrangler.worker.toml`) and delete the row only after it succeeded:

   ```bash
   npx wrangler d1 execute flaxia --remote \
     --command "DELETE FROM ap_dlq WHERE id = '<id>'"
   ```

Rows are kept as an audit trail otherwise; prune old entries deliberately,
not as part of the redrive.

If deployment reports that the DLQ does not exist, do **not** remove the
`dead_letter_queue` setting or the DLQ consumer. Create the queue and redeploy.
