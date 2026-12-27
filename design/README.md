# Flaxia design assets (local)

デザイン言語の正典と検査の実装は `flaxia-design-language` リポジトリにある
（パッケージ `@flaxia/design-language` v2.0.0、`vendor/flaxia-design-language-2.0.0.tgz` で固定）。

このディレクトリには、このレポ固有のものだけを置く:

- `color-baseline.json` — 既存の生カラーリテラルの ratchet 台帳
- 設定はリポジトリ直下の `design.config.json`（テーマ CSS・scan 範囲・ミラー）

```bash
npm run check:design                                  # 検査
npx flaxia-design check --strict                      # stale な baseline も失敗にする
npx flaxia-design update                              # baseline の縮小・再生成（レビュー済みの変更のみ）
npx flaxia-design update --force                      # scan 範囲が広がったときだけ reviewed で追加
```

## scan 範囲

`design.config.json` の `scan` は v2 の拡張子対応抽出（`.css` / `.html` /
`.svelte` / `.ts`）を使う:

- `src/styles/**/*.css`, `src/app.css`
- `index.html`, `src/app.html`（クリティカルインライン CSS）
- `src/routes/**/*.svelte`, `src/lib/svelte/*.svelte`,
  `src/lib/svelte/{arcade,media,ui}/*.svelte`（`src/lib/svelte/computers/**`
  はレトロ OS スキンなので除外）
- `src/lib/svelte/**/*.ts`, `src/lib/mail/**/*.ts`, `src/lib/profile/**/*.ts`,
  `src/components/**/*.ts`, および UI 色を持つ `src/lib/*.ts`（個別列挙:
  `file-preview`, `data-saver`, `flash-player-document`, `link-preview`,
  `zip-executor`, `zip-ui-utils`）

仕様の `enforcement.outOfScope` に合わせて `src/lib/computers/**` と
`src/lib/svelte/computers/**` は scan しない（`xp.css` を含むレトロ OS の
視覚言語）。トップレベルにある `src/lib/svelte/ComputersPage.svelte` と
`ComputersBootScreen.svelte` は正のパターンでは除外できないため、
baseline にレトロ OS の色として記録されている。

除外している生成物・既知の抽出誤検出:

- `src/lib/pdfjs.generated.ts` — 生成物（`color()` などを含む）
- `src/lib/pdf-viewer-page.ts` — TS 文字列中の HTML 数値参照（`&#8249;` 等）を
  4〜5 桁 HEX として拾う抽出器の誤検出があるため scan から外している

## エージェントスキル

パッケージには 3 つのスキルが同梱されている:

- `flaxia-design` — Flaxia の UI を設計・実装するときのデザイン言語
- `flaxia-design-review` — 画面・フロー・PR をデザイン言語でレビュー
- `flaxia-design-fix` — `check:design` の出力から色トークン違反を修正

置き場所は `node_modules/@flaxia/design-language/skills/`。リポジトリ直下の
`opencode.jsonc` の `skills.paths` がこのディレクトリを指している。

新しい色は各レポで勝手に足さず、`flaxia-design-language` の
`design-language.json` に意味を定義してから使う。
