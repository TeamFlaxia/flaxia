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

## Architecture

- **Runtime**: Cloudflare Pages + Workers
- **API**: Hono framework
- **Database**: Cloudflare D1 (SQLite)
- **Storage**: Cloudflare R2

Before_implementing.md を実装前に読むことをおすすめします。

## Credits

Flaxia は次のオープンソースプロジェクトの上に成り立っています。

- [SvelteKit](https://svelte.dev/) / [Svelte](https://svelte.dev/) — UI フレームワーク
- [Tailwind CSS](https://tailwindcss.com/) — スタイリング
- [Vite](https://vite.dev/) — ビルドツール
- [Hono](https://hono.dev/) — API フレームワーク
- [Cloudflare Workers / Pages / D1 / R2](https://workers.cloudflare.com/) — 実行環境、ホスティング、データベース、ストレージ
- [unkernel](https://github.com/TeamFlaxia/unkernel) — ブラウザ内 Linux（WebAssembly）
- [wland](https://github.com/pithings/wland) — ゲストのウィンドウをページへ届ける Wayland コンポジタ
- [wterm](https://wterm.dev/) — ターミナル
- [PDF.js](https://mozilla.github.io/pdf.js/) — PDF 表示
- [MapLibre GL JS](https://maplibre.org/) — 地図
- [KaTeX](https://katex.org/) — 数式
- [markdown-it](https://github.com/markdown-it/markdown-it) / [DOMPurify](https://github.com/cure53/DOMPurify) — Markdown と HTML サニタイズ
- [FFmpeg.wasm](https://ffmpegwasm.netlify.app/) / [PostalMime](https://github.com/postalsys/postal-mime) — メディア処理とメール解析
- [JSZip](https://stuk.github.io/jszip/) / [fflate](https://github.com/101arrowz/fflate) — ZIP 処理
- [Capacitor](https://capacitorjs.com/) / [Tauri](https://tauri.app/) — ネイティブシェル
- [Lucide](https://lucide.dev/) / [emoji-picker-element](https://github.com/nolanlawson/emoji-picker-element) / [qrcode](https://github.com/soldair/node-qrcode) — アイコン、絵文字ピッカー、QR コード
- [noble / scure](https://github.com/paulmillr/noble-hashes)（Paul Miller）— 暗号プリミティブ
- [Stripe](https://stripe.com/) / [web-push](https://github.com/web-push-libs/web-push) — 決済とプッシュ通知
