# Flaxia

[![CI](https://github.com/TeamFlaxia/flaxia/actions/workflows/ci.yml/badge.svg)](https://github.com/TeamFlaxia/flaxia/actions/workflows/ci.yml)
[![Deploy](https://github.com/TeamFlaxia/flaxia/actions/workflows/deploy.yml/badge.svg)](https://github.com/TeamFlaxia/flaxia/actions/workflows/deploy.yml)
[![Release](https://github.com/TeamFlaxia/flaxia/actions/workflows/release.yml/badge.svg)](https://github.com/TeamFlaxia/flaxia/actions/workflows/release.yml)

SNS where posts are living, interactive applications.

ZIP (HTML5 ゲーム), SWF (Flash), 画像, 音声を投稿に添付でき、サンドボックス環境で安全に実行できます。

## 開発者向けドキュメント

ゲーム作者・連携アプリ開発者向けのドキュメントは [docs/developer/](docs/developer/) にまとめています。

- [Flaxia Game API](docs/developer/game-api.md) — サンドボックスゲームの契約
- [Flaxia Game SDK](docs/developer/sdk.md) — `@flaxia/game-sdk`
- [REST API](docs/developer/rest-api.md) — 全エンドポイント
- [ゲームの公開](docs/developer/publishing.md) — ZIP 仕様と公開フロー

## Development

### Deployment
```bash
npm run build && npm run deploy
```

### Debuging
```bash
wrangler pages deployment tail
```

### Worker Deployment
```bash
npx wrangler deploy functions/queue-worker.ts --config wrangler.worker.toml --name flaxia-ap-delivery
```

The queue worker still runs: it consumes the ActivityPub delivery queue, its
dead-letter queue and the daily DLQ retention cron, plus dataset export and
cleanup jobs. Outbound federation (delivery, inbox and the signed reply/boost
actions) is unchanged. The inbound discovery pool, ranked Federated feed and
remote profile views were removed; see `docs/activitypub.md` and
`docs/deployment.md`.

## Architecture

- **Runtime**: Cloudflare Pages + Workers
- **API**: Hono framework
- **Database**: Cloudflare D1 (SQLite)
- **Storage**: Cloudflare R2

Before_implementing.md を実装前に読むことをおすすめします。