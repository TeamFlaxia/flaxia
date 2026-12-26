# Flaxia design assets (local)

デザイン言語の正典と検査の実装は `flaxia-design-language` リポジトリにある
（パッケージ `@flaxia/design-language`、`vendor/` の tgz で固定）。

このディレクトリには、このレポ固有のものだけを置く:

- `color-baseline.json` — 既存の生カラーリテラルの ratchet 台帳
- 設定はリポジトリ直下の `design.config.json`（テーマ CSS・scan 範囲・ミラー）

```bash
npm run check:design      # 検査
npm run check:cards       # カード面の禁止規則（radius/shadow/border）
npx flaxia-design update  # baseline の再生成（レビュー済みの変更のみ）
```

カード面の禁止規則は `scripts/check-card-free.mjs` が検査する
（`docs/rendering.md` の Card-free surfaces 参照）。

新しい色は各レポで勝手に足さず、`flaxia-design-language` の
`design-language.json` に意味を定義してから使う。
