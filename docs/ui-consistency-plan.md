# UI一貫性監査と修正プラン

- 調査日: 2026-12-26（`flaxia` HEAD `18846dff` 時点の作業ツリー）
- 対象: SNS本体UI（SvelteKit 5）。Flaxia Computers（XPスキン）とArcadeは意図的サブブランドとして本文の統一対象外（§6例外登録表）
- 結論: **色は既に統制済みで、不整合の本体は色ではない。** 共有プリミティブ不在、3世代CSSの重なり、コンポーネント毎の ad-hoc な状態／モーション／ドロップダウン実装、そして「広告されているのに存在しない ⌘K」が実害である。React製ライブラリは直接導入せず、仕様・API・レビュー観点をSvelteネイティブに移植する。
- 注: 2026-12-26 のカードフリー化により、カード面は radius 0・`box-shadow: none`・hairline 区切りのみとする規則を `npm run check:cards`（`scripts/check-card-free.mjs`）で強制している（`docs/rendering.md` の Card-free surfaces）。

---

## 1. 参照リポジトリの選定結果

提示された8件（重複除く）を「Flaxia（SvelteKit 5 / Cloudflare / Tauri・Capacitor併存）にそのまま入るか」で判定した。

| リポジトリ | 中身 | 判定 | 理由と採用範囲 |
|---|---|---|---|
| [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | エージェント向けデザインスキル＋決定的検出器（63ルール、CLI/SARIF対応）、`critique`/`audit`コマンド。Apache-2.0、SvelteKitのlive mode対応 | **採用（パイロット導入）** | 既存の `check:design`・`visual-parity` と重ならない（コントラスト、見出し階層、タイニーテキスト、詰まったpadding等）。ただし検出器の自動ダウンロード、テレメトリ、production CSPを弱めるlive modeはガード必須（§4 Phase 1） |
| [LeoStehlik/no-slop-ui](https://github.com/LeoStehlik/no-slop-ui) | フレームワーク非依存のレビュー用スキル。PASS/REVISE/ESCALATEチェックリスト。MIT | **採用（チェックリストとして）** | 「glass禁止・グラデ禁止・巨大radius禁止・spring hover禁止・ボタン6–10px・ソリッド面＋細境界線」等の既定値が、Flaxiaのlegacyスキン（post-card radius 0＋hairline、カード面はすべて radius 0＋hairline、--radius-button 6px）とほぼ一致する。PRレビュー観点としてそのまま使える最も安い採用 |
| [emilkowalski/skills](https://github.com/emilkowalski/skills) | `review-animations` / `improve-animations` / `break-ui` / `fix-layout-shift` / `remove-animations` 等のスキル集。MIT、68k star | **採用（選択したスキルをプロジェクト参照として）** | 実行コードではなくプロンプトなのでランタイム依存にならない。Flaxiaの実態（トークン不在の生duration/ease、CLS予算の運用）と噛み合うものだけを固定参照する（§4 Phase 1/3） |
| [prathameshagrawal/design-anti-slop](https://github.com/prathameshagrawal/design-anti-slop) | Visual(V1–V9)/Structural(S1–S9)/Conceptual(C1–C7)の25パターン分類と3層監査。MIT、4コミット | **パターン採用（導入はしない）** | 分類法として優れるが、対象がLP/ダッシュボード生成寄りでS層（hero、bento等）はFlaxiaのアプリUIにほぼ無関係。小規模リポジトリを丸ごと入れるより、C7「missing functional states」等の観点を自前チェックリストに取り込む |
| [flohoeller/affectui](https://github.com/flohoeller/affectui) | React 19 / shadcn registry の単一ファイル `.tsx` コンポーネント75種以上。MIT | **参照のみ（コード移植はしない）** | コードはReact前提でSvelteに入らない。ただしコンポーネント棚卸し（EmptyState、Skeleton、FormField、SegmentedControl、ReactionBar、Dialog、Menu、Tooltip、Kbd等）と「clean/classic」2系統の考え方は、Flaxiaに欠けているプリミティブの仕様書として価値がある（§4 Phase 2の目次にする） |
| [emilkowalski/sonner](https://github.com/emilkowalski/sonner) | React製トースト | **導入しない（API着想のみ）** | Flaxiaには既に同等以上の自前トーストがある（§2 P3）。移植する価値があるのは「action/undo付きトースト、variant、promise」等のAPI表面だけ |
| [dip/cmdk](https://github.com/dip/cmdk) | React製コマンドメニュー（フィルタ／スコア、グループ、ネストページ、Empty/Loading、キーボードループ） | **導入しない（インタラクション仕様のみ）** | Radix Dialog依存のReact部品。ただし部品分割（Command/Input/List/Item/Group/Empty）とフィルタ仕様は、Flaxiaで消えたコマンドパレットを再実装する際の設計書になる（§4 Phase 4） |
| [react-dropzone/react-dropzone](https://github.com/react-dropzone/react-dropzone) | React用ドラッグ＆ドロップフック（accepted/rejected＋理由、dragActive/dragReject、removeFile/clearFiles、paste、検証） | **導入しない（仕様のみ）** | Reactフック。ただし状態モデルと検証仕様はそのままSvelte製Dropzoneの仕様にできる。なお同READMEの「TauriではOS側ドロップが横取りされる」注意は、Tauri/Capacitor併存のFlaxiaに直結する（§4 Phase 5） |

**採用しないことの原則**: React / Radix / Tailwind のランタイムを安易に追加しない。Flaxiaはエッジ配信＋モバイルネイティブシェルを持ち、`packages/flaxia-render` に見られる通りバンドルと起動時挙動に敏感である。

---

## 2. 問題点（証拠付き）

調査範囲: `src/` 配下164 Svelte / 426 TS / 20 CSS。数値は作業ツリーに対する grep 集計（生成物 `*.generated.ts` は文脈に応じて除外）。

### P0 — 広告されているのに存在しない ⌘K（信頼性の問題）

- 右カラム検索欄に `<kbd>` で「⌘K / Ctrl K」が常時表示される（`src/lib/svelte/RightPanel.svelte`、`src/lib/shortcut-label.ts`）。
- ショートカットシート（`src/lib/shortcut-sheet.ts`）は ⌘K / N / T / Alt+1-3 を「still live」と列挙する。
- 実態: **⌘K / N / T のハンドラは存在しない**（metaKey+key の検索はPostComposer等のCmd+Enterのみ）。生きているのはTimeline表示時の Alt+1/2/3 のみ（`src/lib/svelte/Timeline.svelte` の `onKeydown`、しかもTimelineマウント時のみ）。
- `src/lib/shortcut-sheet.ts` 自身がコメントで「The command palette is gone」と認めているが、シートも検索欄kbdもそのまま残っている。CSS側コメント（`legacy/theme.css` 等）もコマンドパレット存在を前提に書かれている。
- → ユーザーに嘘をつくUIが一貫性以前の問題。Phase 4で実装するまでの間、広告を止める「正直さの修正」を先行させる。

### P0 — 通知チャネルが4系統に割れている（native alert 残存）

- 自前トースト `src/lib/toast.ts` は良質: 最大4件スタック、hoverで残り時間を保持してポーズ、errorは `role=alert`/assertive、その他polite、`prefers-reduced-motion` 対応、FLIPによるスタック繰り上がり。
- しかし並行実装が残る:
  - `window.alert` / `alert` **14件**（`SettingsAccountSection.svelte` 5件、`AdminUsersTab.svelte` 3件、`AdminAdsTab.svelte` 2件、`SettingsPasswordSection.svelte`、`SettingsBillingSection.svelte` 等）と `confirm` **4件**（`ComputersPage.svelte` の `window.confirm('Reboot Flaxia Computers?')` のような直書き英語フォールバック含む）。
  - `src/lib/sandbox-bridge.ts` のスコア表示は、`innerHTML`＋インラインスタイル＋`zIndex=1000` の独自トースト。
  - Computers画面の `xp-toast` / `xp-boot-toast` は独自CSSアニメーション（これはサブブランド側なので例外扱いにする）。
- 優れた `createConfirmDialog`（`src/lib/confirm-dialog.ts`、alertdialog・フォーカストラップ・復元・scroll lock完備）が存在し12ファイルで使われているのに、同じ設定画面群で `alert()` が混在する。見た目と言葉の両方が割れる。

### P1 — 共有プリミティブが存在しない（最大の構造要因）

- Svelte側に Button / Input / Select / Switch / Dialog / Menu / Popover / Tooltip / EmptyState / Skeleton / Spinner の共有部品が無い。あるのはCSSクラスと画面毎の再実装。
- ボタン亜種が画面系統ごとに独立定義されている: `fx-btn --primary/--secondary`（主にconfirm-dialog用）、`mail-button --primary/--secondary/--ghost`、`vault-button`、`profile-button`、`ads-btn`、`composer-file-button`、`arcade-action-btn`、`alerts-btn`、`xp-button` 等。padding・radius・hover・disabled・focusが系統ごとに違う。
- モーダルも3方式が併存する: ①命令形 `createModalOverlay`（`src/lib/modal-overlay.ts`、`src/lib/modals/`）②`createConfirmDialog` ③Svelteコンポーネント毎の自前backdrop／focus／Escape（`<style>` ブロックを持つ49ファイルのうちモーダル類が多数）。フォーカス復帰やEscapeの細部が方式ごとに微妙に違う。
- ドロップダウン配置ロジックが複製されている: `positionDropdown` 相当が `PostComposer.svelte` と `ReplyComposer.svelte`（各々メンション候補の手計算配置）、`PostActions.svelte`、`LeftNav.svelte` に独立実装され、衝突回避（flip/clamp/近傍配置）の方針が揃っていない。

### P1 — CSSが3世代＋未完成の第4系統で重なっている

- `src/styles/index.css` の読み込み順が物語る: `redesign/*`（foundation/shell/timeline/composer/overlays/pages/rail/motion、合計約258KB）→ `main.css`（約128KB）→ `legacy/theme.css` + `legacy/overrides.css` → `render/primitives.css`。`@layer` 禁止（critical CSSとの事故史、`docs/visual-parity.md`）の制約下で、カスケード順と特異度が実質的な仕様になっている。
- 第4系統としてTailwind v4トークンミラー `src/app.css`（`@theme`）と `@tailwindcss/vite` プラグイン（`vite.config.ts`）があるが、**`app.css` をimportしている画面は無い**（参照はテスト `tests/tailwind-tokens.test.ts`、`tests/design-language.test.ts` と `design.config.json` のみ）。コメントは「F5–F8で画面を移行予定」と未完の移行を宣言したまま止まっている。動いていないミラーを「トークンの正典」と信じて書くと事故る。
- コンポーネント側の散逸: Svelte内 `<style>` **49ファイル**、インライン `style=` **208件**（生成物34件を除いても約174件。`CounterNoticeModal.svelte` 25件、`ReplyComposer.svelte` 13件、`PostComposer.svelte` 12件等）。動的値（トレンドバーの幅%等）は正当だが、静的スタイルのインライン化が混ざっている。

### P1 — トークンはあるが、画面側が使っていない（radius / shadow / motion）

- 色は統制済み: `npm run check:design` 通過（547使用・290ユニーク中、承認91・ベースライン62、生リテラルは「減るだけ」のラチェット運用）。
- 一方で半径・影・モーションは緩い:
  - `border-radius` の生値が703件。内訳上位は `50%`(101)、`8px`(80)、`4px`(55)、`var(--radius-md)`(46)、`6px`(45)、`var(--radius-sm)`(37)、`9999px`(34)、`0.5rem`(30)、`12px`(30)…。トークン同値の生px/remが多数複製されている。
  - トークン参照はグローバルCSSでは健全（`--duration` 271件、`--ease` 327件、`--radius` 125件）だが、Svelte `<style>` では `--radius` 16件、`--shadow` 4件、`--duration` 7件、`--ease` 8件と極端に少ない（背景・文字・境界の66/175/73件と対照的）。
  - 生の期間表記が混在: `0.2s`×63、`0.3s`×19、`0.15s`×15、`120ms`×8、`100ms`×7…（同じ100ms系を秒とミリ秒で書き分けている）。生 `cubic-bezier` 10件、`ease-out` キーワード13件がトークンを迂回する。TS側WAAPI（トーストの `easing:'ease-out'` 等）もCSSトークンと値が一致しない別経路である。
  - `font-size` のpx直書き508件。フォントfamilyも `--font-sans` 112件に対し `monospace` 生書き等が残る。

### P2 — 状態表現（loading / empty / error）が画面毎に違う

- skeleton を使う画面はBookmarks/Mail/Thread/Timeline等の一部のみ。他は「読み込み中」テキスト（例: RightPanelの `trending-loading`）、spinnerクラス、`nav-loading` の上部バー等が画面毎に選ばれる。
- empty は `page-empty` 系CSSが10画面程度で使われるが共有部品が無く、errorは画面内テキスト／トースト／`alert()` が混在する（P0参照）。design-anti-slop のC7「missing functional states」、no-slop-ui の「埋もれた主要アクション／欠けた状態」チェックにそのまま当たる。
- アクセシビリティのばらつき: `<div onclick>` 46件/35ファイル、`role="button"` は5件のみでキーボード対応もEnterのみ／Enter+Spaceが箇所により違う（`NotificationsPage.svelte` はEnterのみ、`MailPage.svelte` は両方）。フォーカスリングも foundation の `:focus-visible`（2px実線）、`.fx-ring`（accent色）、legacy側の定義が併存する。

### P2 — アップロード／ドラッグ＆ドロップが2画面だけ自前で、残りは素のfile input

- ドラッグ＆ドロップがあるのは `PostComposer.svelte` と `ReplyComposer.svelte` のみで、実装が複製されている（違いもある: 前者は複数ファイル、後者は `files[0]` のみ）。
- 残り8画面（GameUpload、EditProfile、MailCompose、AddStamp、AdminAds、BugReport等）は `<input type=file>` のみで、ドラッグ状態・貼り付け・却下理由の提示・除去操作が統一されていない。検証ロジックは `file-extensions` / `zip-validation` 等に既存の資産があるのに、UI側の受け止め方が画面毎である。
- Tauri/CapacitorシェルではOSドロップの扱いがブラウザと違う可能性があり（react-dropzoneのTauri注意喚起）、クリック選択フォールバックが常時見える設計が必須。

### P3 — レンダリング・パラダイムが3つ併存し、ドキュメントの正典が割れている

- SvelteKitのSvelte 5ページ、`packages/flaxia-render`（きめ細かいDOMレンダラ、タイムラインカード向け）＋`legacy()`境界、命令形DOMファクトリ（`src/lib/modals/` 等）が併存する。各パラダイム自体は理由があるが「新規UIはどれで書いてよいか」の境界が画面間で揺れている。
- 正典ドキュメントが複数に割れている: `AGENTS.md`（現行準拠）、`CLAUDE.MD`（手動同期）、`Before_implementing.md`（Vanilla TS SPA前提の旧記述を含む）、`design/README.md` が指す外部 `flaxia-design-language`。エージェントも人間も、古い正典を読んで古い書き方を再生産する。

### 既に良いもの（壊さないこと）

- `npm run check:design` による色のラチェット（ベースラインは減るだけ）。
- `docs/visual-parity.md` と `tests/visual-parity.mjs` / `tests/app-shell.browser.mjs` による見た目の数値固定（3カラム240/600/350、post-card padding 16px・radius 0・hairline等）。skin変更時は「ゲート」ではなく「レビュー用ハーネス」として使う運用も明記済み。カード面はすべて radius 0・影なし・hairline で統一済みで、`npm run check:cards` が再加入を止める。
- `docs/rendering.md` のレイアウト契約（`.fx-box`、`MediaBox`/`Skeleton` の予約枠、CLS予算）。
- `createConfirmDialog` と `toast.ts` のアクセシビリティ品質（フォーカス管理、live region、reduced-motion）。
- foundation のモーション基盤（`fx-fade-*` 等）と `prefers-reduced-motion` のグローバルリセット。

---

## 3. 修正方針

1. **skinは変えない。** legacyの見た目（緑のブランド色＋青リンク、フラットな投稿カード）は `visual-parity` で固定された意図的設計であり、anti-slop系の禁止リストで上書きしない。ただしカード面は 2026-12-26 のカードフリー化で radius 0・`box-shadow: none`・hairline 区切りに統一済みであり、`npm run check:cards` が radius/shadow/全辺borderの再来を止める（`docs/rendering.md` の Card-free surfaces）。統一するのは「部品・トークン・状態・キーボード」であり、色面の再設計ではない。
2. **React製部品を持ち込まず、Svelteネイティブプリミティブを作る。** affectui の棚卸しを目次、cmdk と react-dropzone をインタラクション／状態仕様として参照する。
3. **トークンのラチェットを色以外にも広げる。** 色で実績のある「ベースラインは減るだけ」方式を、radius／shadow／duration／ease／生フォントスタック／静的インラインスタイルにも適用する。
4. **広告と実体を一致させる。** ショートカットは単一レジストリから描画し、「シートに載っているもの＝ハンドラがあるもの」をテストで担保する。
5. **画面を1枚ずつ、見た目差分をレビューしながら移行する。** バングリプレースはしない。各画面PRで parity スクリーンショット（1400px／390px）と reduced-motion 確認を必須とする。

---

## 4. 修正予定プラン（フェーズ制）

### Phase 0 — 決定と凍結（ドキュメントのみの小PR）

- 本プランの承認と未決事項の決定:
  1. **Tailwindをどうするか。** 現状 `app.css` は未importのミラーで `@tailwindcss/vite` も実質無効。選択肢は「(A) 画面移行を本当にやり切る」「(B) プラグイン＋`app.css` を撤去し、vanilla CSS＋トークンを正典に寄せ戻す」。**推奨は(B)**（影響が小さく、偽の正典を消せる）。(A)を選ぶ場合は移行対象画面と完了条件を先に固定する。
  2. impeccable のパイロット範囲（Phase 1）と、skillsの固定参照方法（参照コミットを本プランに記録）。
- 例外登録表（§6）を正典化し、監査ノイズを最初に消す。
- 凍結ルール: 新規コードで生の radius／shadow／duration／ease／font-family を書かない。違反はレビューで止める（自動化はPhase 1）。

### Phase 1 — 検出の自動化（パイロット）

- 内部ラチェット: `scripts/check-ui-tokens.mjs`（仮名）と `tests/ui-consistency.test.ts`（仮名）で、許容ベースライン（`design/ui-baseline.json`、色ベースラインと同形式で「増減不可・減るだけ」）を超えた生トークン／`alert`／`confirm`／新規の `<div onclick>` を失敗させる。既存の `tests/design-language.test.ts` / `tests/tailwind-tokens.test.ts` と同じ「ソースを読むテスト」パターンに寄せる。
- impeccable パイロット（1画面のみ、例: 設定画面）:
  - `npx impeccable detect src/` をCIでSARIF出力し、**新規指摘のみ失敗**にする（CodeQL併記）。
  - テレメトリ無効化（`IMPECCABLE_OFFLINE=1` / `telemetry: false`）、固定バージョン、プロジェクトスコープのみ。live modeは開発サーバー専用とし、production CSPを弱めない。
  - `critique` / `audit` を設定画面に対して実行し、結果を本プランのP0/P1と突き合わせて「重複／新規」を記録する。`PRODUCT.md` / `DESIGN.md` を新規正典として増やさず、既存 `AGENTS.md`・`docs/rendering.md`・外部design-languageへの写像表を作る。

### Phase 2 — 共有プリミティブ（Svelteネイティブ）＋通知の統一

配置先は既存規約に合わせ `src/lib/svelte/ui/`（仮名）を新設し、ロジックはDOM非依存に切り出して `tests/*.test.ts` でテスト可能にする。

- **P0部品**: `Button`（primary/secondary/ghost/destructive、size、loading）、`IconButton`、`Field`（label＋hint＋error）、`Input` / `Textarea` / `Select` / `Switch` / `Checkbox`、`Kbd`、`Skeleton`（実寸、`.fx-box` 準拠）、`Spinner`、状態系の `EmptyState` / `ErrorState`（再試行つき）。
- **Dialog基盤**: `modal-overlay` / `modal-state` の振る舞い（フォーカストラップ、Escape、復帰、scroll lock）をSvelte部品として包み、画面毎の自前backdrop実装を置換する。`createConfirmDialog` はこの基盤の上に寄せる（命令形APIは互換維持）。
- **Menu/Popover基盤**: アンカー配置（flip/shift/近傍クランプ）、外側クリック・Escape、矢印キー、aria属性を単一実装にする。移行順: メンション候補（Post/Replyの複製解消）→ `PostActions` → `LeftNav` メニュー → 検索サジェスト（`SearchPage.svelte`）。
- **トースト拡張（SonnerのAPI着想のみ）**: `showToast(message, { variant, action: {label, onClick}, duration, id })` を後方互換で拡張（既存の `isError: boolean` を非推奨化）。hoverに加えfocusでもポーズ、`id` による更新・重複抑制。actionは主に Undo 用途。
- **alert/confirm の撲滅**: 設定・管理画面の `alert()` をトースト／確認ダイアログへ移行（`SettingsAccountSection`、`AdminUsersTab`、`AdminAdsTab`、`SettingsPasswordSection`、`SettingsBillingSection`）。Computers画面の `window.confirm` も確認ダイアログへ（見た目はXPスキン側に寄せてよいが、nativeダイアログは使わない）。最終形として「許可リスト以外で `alert/confirm` 禁止」のガードテストをPhase 1のラチェットに載せる。
- `sandbox-bridge.ts` のスコア表示は、iframe位置に追従する挙動を保ったままトースト層の `anchor` オプションに寄せ、独自 `innerHTML` を除去する。

### Phase 3 — トークンとモーションの統一

- 生の radius／shadow／duration／ease をトークン参照に寄せる（画面系統ごとに小PR、`ui-baseline` を都度縮小）。秒／ミリ秒の表記ゆれもトークン参照で一掃する。
- モーション規律（emilkowalski/skills と no-slop-ui の合成）:
  - 入場は `--ease-out` 系、退場は短い `--ease-in`、hoverは色・不透明度のみ（transformの跳ね・spring・scale禁止）。
  - WAAPI（TS側アニメーション）はCSSトークンを写像した単一の定数モジュールから値を読み、`tailwind-tokens.test.ts` 式のパリティテストでCSSとの一致を担保する。
  - JS側アニメーションにも reduced-motion の確認ヘルパーを必須化する（`toast.ts` の既存実装を切り出して共用）。
  - `break-ui` の観点を各画面の受入条件にする: 長いユーザー名（600pxカラム）、巨大カウント、空リスト、長ラベル（日英）、モバイル幅で16px未満の入力フォント（iOSズーム）等。
- 静的インラインスタイルをクラスへ寄せる（動的値のみ `--var` 経由のインラインを許可する規約を `docs/rendering.md` に追記）。

### Phase 4 — コマンドパレットとショートカットの正直化

- **先行する正直さの修正（小PR）**: 実装までシートと検索欄kbdから ⌘K / N / T の広告を取り除く（パレット実装後に戻す）。Alt+1/2/3 はTransitionマウント時のみ有効である旨をシートに明記する。
- **ショートカットレジストリ**: `src/lib/shortcuts.ts` に `{ id, keys, labelKey, scope(global/page), handler }` を単一情報源として定義し、シート描画・kbdヒント・パレットがすべてこれを読む。「シートにあるのにハンドラが無い」をテストで禁止する。
- **パレット実装（cmdkの仕様をSvelteで）**: `CommandPalette.svelte` — ⌘K/Ctrl-Kで開く（Dialog基盤利用）、グループ（移動／アクション／検索結果）、フィルタ＋スコア（キーワード別名対応）、ネストページ（Backspaceで戻る、例: テーマ切替サブメニュー）、Empty/Loading状態、キーボード循環、aria combobox/listbox、リスト高さアニメーション（トークン化）。検索は `SearchPage.svelte` が既に使うAPI（users/posts/arcade/web＋サジェスト）を再利用する。
- 合わせて N（新規投稿フォーカス）/ T（テーマ切替）の実ハンドラをレジストリ経由で実装し、広告と実体を一致させて完了とする。

### Phase 5 — Dropzone／アップロードの統一（react-dropzone仕様のSvelte移植）

- ロジック部 `src/lib/upload/dropzone.ts`（DOM非依存、単体テスト対象）と表示部 `src/lib/svelte/ui/Dropzone.svelte` に分割する。
- 仕様項目（react-dropzoneからの移植）: `accept`（MIMEマップ）、`maxSize` / `maxFiles` / `validator` によるファイル毎の却下理由（大きすぎる／形式違い／上限超過）、`dragActive` / `dragReject` / `isFocused` 状態、キーボード操作可能な実 `<input type=file>` 併用（label二重起動の回避）、paste受け付け（コンポーザー用にopt-in）、`removeFile`（同一性マッチ）/ `clearFiles`、ファイル選択ダイアログのキャンセル検出は「現行ブラウザで安定しない」前提で UI を阻害しない。
- 公開APIは `onDropAccepted` / `onDropRejected` に倒し、却下はトースト＋一覧表示のどちらかに統一する。検証自体は既存の `file-extensions` / `zip-validation` を再利用し、新規検証を書かない。
- 移行順: PostComposer / ReplyComposer（複製解消、Replyの単一ファイルは `multiple={false}` で保存）→ GameUpload → EditProfile（アバター）→ MailCompose → AddStamp / AdminAds / BugReport。
- Tauri/Capacitorではクリック選択を常時表示する（OSドロップ横取り対策）。ネイティブシェルでの実機確認を完了条件に含める。

### Phase 6 — 画面毎の移行（痛みの大きい順）

各画面PRの共通受入条件: プリミティブ採用、トークン寄せ、loading/empty/error の `EmptyState` 等への寄せ、390px幅と1400px幅のスクリーンショット、`visual-parity` 差分レビュー、reduced-motion確認、表示上の挙動変更（文言・遷移）は分離して明記。

1. 設定画面群（alert集中＋ボタン亜種集中のため最優先）
2. 管理画面タブ群（AdminAds / AdminUsers / AnalyticsPage はインラインスタイル・pxフォントの上位）
3. コンポーザー／返信（Dropzone、メンション、inline style上位）
4. 検索／右パネル／ショートカット（Phase 4連動）
5. モーダル類の残り（FollowerList、Report、Share、Stamp系）
6. タイムライン／投稿カード（parity固定値があるため最後、`.fx-box` 予約枠の確認とセット）
7. メール（ルート分割CSSが既にあるため独立して寄せる）
8. 静的ページ（Legal / About / Docs）は低優先で最後

### Phase 7 — 運用への固定

- CI: `check:design`（色）＋`check:cards`（カード面フラット化）＋新規 `check:ui` ラチェット（トークン・`alert`禁止・ベースライン縮小のみ）＋impeccable SARIF（新規のみ失敗）＋shell画面の `visual-parity` / `app-shell.browser`。
- PRテンプレートに no-slop-ui 形式の判定（PASS / REVISE / ESCALATE）とスクリーンショット添付を必須化する。
- 正典の一本化: `AGENTS.md` のUI節から、本プラン→プリミティブカタログ（`docs/ui.md` を完了時に新設）→例外登録表へ一本に辿れるようにする。`Before_implementing.md` の旧UI記述はアーカイブ扱いを明記し、`CLAUDE.MD` は同期方針を明記する（内容の二重管理をやめる）。
- 定期監査: 四半期ごとに Phase 1 の検出を再実行し、`ui-baseline` の残量と `color-baseline` の残量を進捗として記録する。

---

## 5. 検証コマンド（フェーズ共通）

```bash
npm run check:design        # 色ラチェット（既存）
npm run typecheck           # 型
npm run lint                # Biome
npm run test:render         # レンダラ／レイアウト
# 画面系ブラウザテスト（該当PRで）
npm run test:app:browser
node tests/visual-parity.mjs --dist dist --out /tmp/parity/head --label head
# impeccable パイロット後（Phase 1で固定する想定）
npx impeccable detect src/ --sarif
```

---

## 6. 例外登録表（統一対象外として明示するもの）

| 対象 | 理由 | 扱い |
|---|---|---|
| Flaxia Computers（`src/lib/computers/xp.css`、`src/lib/svelte/computers/`、`ComputersPage.svelte` のXP部品） | Windows XP風サブブランドとして意図的に独立した世界 | トークン監査から除外。ただし native `alert/confirm` は使わない（Phase 2） |
| Arcade（`src/lib/svelte/arcade/`） | ゲーム画面として独立した演出を持つ | 統一はボタン等の最小限に留め、演出は対象外 |
| 投稿テキスト色（Flaxia+カラー＋rainbow、`--post-color-*` / `--post-rainbow`） | 製品機能として定義済み、コントラスト検証済み | design-language側の定義を正典とし、監査対象外の登録色にする |
| 生成物（`*.generated.ts`、pdfjs/sdk同梱） | 手書きでない | 全監査から除外 |
| `index.html` のcritical CSS | 初期表示の制約下にある | 変更時は `visual-parity` の事故史（@layer問題）を参照し、差分レビュー必須 |

---

## 7. 最初の1週間でやること（クイックウィン）

1. Phase 0の決定（Tailwindの行方、例外登録表）を1PRで確定する。
2. ショートカットシートと検索欄kbdから、まだ無い ⌘K / N / T の広告を外す小PR（Phase 4の先行分）。
3. `SettingsEmojiSection` 等の `window.confirm` と、設定画面群の `alert()` を既存の確認ダイアログ／トーストに寄せる小PR。
4. `ui-baseline` ラチェットの土台（収集スクリプト＋テストの骨格）を入れ、違反の「新規」を止められる状態にする。

上記4点は見た目を変えずに不整合の再生産を止めるもので、Phase 2以降の部品移行の前提になる。

---

## 8. 自前実装の棚卸しと前例ファイルの対応表

2026-12-26に8リポジトリを `/tmp/opencode/ui-precedents/` へ浅くクローンし、スキル／ルールの実ファイルと部品実装を読んだ上で、Flaxia側の自前実装と1対1で対応づけた。以下、引用はクローン内の相対パスである（コミット対象外の一時資料）。判定は「そのまま残す／拡張して残す／共通部品へ寄せる（自前実装を減らす）／削除」の4つ。

| # | Flaxiaの自前実装 | 前例ファイル | 前例の基準から見た問題の発見 | 判定 |
|---|---|---|---|---|
| 1 | トースト `src/lib/toast.ts`（131行）＋ `sandbox-bridge.ts` のスコアトースト（`innerHTML`＋インラインスタイル）＋ native `alert()` 14件 | `sonner/src/types.ts`、`sonner/src/state.ts`、`skills/skills/ask-sonner/API.md` | SonnerのAPI表面（`toast.success/error/info/warning/loading`、`toast.promise`、同一`id`での更新、`action`/`cancel`、`dismiss(id)`、closeButton、focus時ポーズ）に対し、Flaxiaは `showToast(message, isError?)` の2引数のみ。**Undo付き確認が作れない**ため、破壊的操作が `confirm` ダイアログか不可逆実行に寄る。`sandbox-bridge` は別実装で位置も見た目も違う | **拡張して残す**。`toast.ts` を基盤に `variant` / `id`更新 / `action` / `promise` 相当を後方互換で追加し、`sandbox-bridge` のスコア表示は「アンカー付きトースト」に統合して独自トーストを削除する。`alert()` は全廃（§2 P0） |
| 2 | モーダル基盤の3重化: 命令形 `modal-overlay.ts`（240行）＋`modal-state.ts`（49行）＋`modals/*`（約470行）と、Svelte側 `role="dialog"` の自前実装17画面。スクロールロックは `body{position:fixed; top:-scrollY; width:100%}` | `affectui/components/dialog-clean.tsx`（781行）、`skills/skills/fix-layout-shift/CATALOG.md` の Overlays 項 | affectuiのDialogは native `<dialog>` の top layer、Escape時に開いたリストだけ先に閉じる処理、トリガーへのフォーカス復帰を備える。Flaxiaは方式ごとにEscape／フォーカス復帰／scroll lockが再実装され、`modal-state` の固定配置はスクロールバー消失時の横ずれ（`scrollbar-gutter: stable` が全CSSに無い）を起こす型である | **共通部品へ寄せる**。Svelte `Dialog` を新設し、命令形スタックは互換アダプタとして段々剥がす。native `<dialog>` のtop layer採用可否をPhase 2の最初に検証する（z-indexの生値151件の多くがモーダル戦争の痕跡）。scroll lock時に `scrollbar-gutter: stable` を併用する |
| 3 | メンション候補の複製: `PostComposer.svelte`（965行）と `ReplyComposer.svelte`（542行）に各々 debounce 200ms／トークンガード／`tick()`後配置／キーボード処理を実装。データ形状も非対称（Post側はremoteの表示名のみ・タグ応答の配列／オブジェクト両対応、Reply側は `kind` 判別ユニオン＋アバター）。`.mention-dropdown` のCSS定義が `main.css:5411` と `redesign/composer.css:335` と `:479` の3箇所で競合 | `cmdk/cmdk/src/index.tsx`（Command/Input/List/Item/Empty/Loading の部品分割）、`affectui/components/dropdown-menu-clean.tsx`（Arrowキー、aria-haspopup/expanded/controls、`transform-origin` の side/align 別定義） | 片方だけの修正がもう片方に反映されない構造（直近のメンション位置修正PR #612も片側修正）。出典の違い（cmdkはDOM順を正とする方式）まで持ち込む必要はないが、「候補一覧 = 検索可能なリスト部品」として一本化すべき典型例 | **共通部品へ寄せる（自前の複製を1つに）**。`MentionCombobox`（＋共有の suggest ロジックを `src/lib/composer/` へ）を新設し、両コンポーザーから自前の配置関数とタイマ処理を削除する。CSSは定義を1箇所に寄せる |
| 4 | ドロップダウン配置の手計算が各所に散在: `positionDropdown` 系（Composer×2、PostActions）、`StampPicker.svelte`、検索サジェスト（`SearchPage.svelte`、372行に独自の開閉状態）。いずれも `offsetParent` と `getBoundingClientRect` の手計算で、flip／clampの有無がバラバラ | `affectui/components/dropdown-menu-clean.tsx`、`skills/ui-cheatsheet.md`（「Popover grows from the wrong spot → transform-origin at the trigger」）、`skills/skills/review-animations/STANDARDS.md`（origin-aware popovers、モーダルのみ中心原点が正） | `.mention-dropdown` は `fx-scale-in`（scale 0.94・中心原点）でアニメーションする定義と `transform-origin: top left` の定義が競合し、画面／!important順で原点が変わる。出典基準ではポップオーバー系はトリガー原点、モーダルのみ中心 | **共通部品へ寄せる**。Menu/Popover基盤（§4 Phase 2）に配置・原点・キーボード・ariaを集約し、手計算を全撤去する |
| 5 | ドラッグ＆ドロップの複製: `PostComposer.onDrop` は全ファイル＋貼り付け対応、`ReplyComposer.onDrop` は `files[0]` のみ。どちらも `dragleave` の素朴なON/OFF（子要素への移動でチラつく型）、画面外ドロップの防止なし、却下理由の型なし、選択ダイアログのキャンセル検出なし | `react-dropzone/src/index.tsx`（`useDropzone`: accept/maxSize/minFiles/maxFiles/validator、`onDropAccepted`/`onDropRejected`、`preventDropOnDocument`、ドラッグ対象のカウンタ管理、非同期検証の `AbortController` によるsupersede、`removeFile`/`clearFiles`） | react-dropzoneの実装は「ドラッグ中にファイル名が読めないためMIMEで判定する」「古い非同期検証結果が遅れて状態を上書きしない」まで含む。Flaxiaの2実装はどちらも持たず、特に画面外ドロップでブラウザがファイルを開いてしまう事故（react-dropzoneが `preventDropOnDocument` で塞ぐ問題、issue #1362言及）への対策が無い | **共通部品へ寄せる**。論理はDOM非依存の `dropzone.ts`（AbortControllerのsupersede方式は `flaxia-render` の `resource()` と同じ流儀）＋表示は `Dropzone.svelte`。詳細は§4 Phase 5 |
| 6 | ショートカット表示の自前DOM構築: `shortcut-sheet.ts` が `createElement` で行を組み立て、`shortcut-label.ts` がラベルだけを持つ。広告と実体の不一致は§2 P0のとおり | `cmdk/cmdk/src/index.tsx` の `Command.Dialog`（⌘Kで開く作法）、`skills/skills/review-animations/STANDARDS.md`（頻度表: キーボード起動は100回/日超＝**アニメーション禁止**。Raycastに開閉アニメーションが無いことが正解と明記） | パレットをアニメーション付きで実装すると、基準の最も明確な禁止事項に触れる。現状の「シートはあるが発火しない」状態も、レジストリ単一情報源があれば構造的に起きない | **作り替える**。単一レジストリ（§4 Phase 4）＋パレットは開閉アニメーション無し（フェードすら付けない）で実装し、その理由をコメントに残す |
| 7 | ライトボックスの自前ジェスチャ: `media/ImageLightbox.svelte`（448行）がタッチイベントでピンチ／ドラッグを自前実装（ポインターキャプチャ無し、境界のダンピング無し、速度による払い出し無し） | `skills/skills/gestures/SKILL.md`、`review-animations/STANDARDS.md` の Gestures 項（1:1追従、ポインターキャプチャ、速度で判定するmomentum dismissal、境界のダンピング、マルチタッチ保護） | マルチタッチ保護（2本目以降の無視）は実装済みだが、残りは未達。「動く」ことと「指に吸着する」ことの差が、タブレット／モバイルでの操作感の差になる | **監査して部分修正**（全面置換はしない）。基準チェック後にPointer Eventsへの統一と速度払い出しの追加を小PRで。対象画面が単一なので影響は限定的 |
| 8 | アバター頭文字の3実装: `LeftNav.svelte:60` の `charAt(0)`（サロゲートペア＝絵文字表示名で文字化け）、`bottom-nav-model.ts` と `mail/ui.ts` の `Array.from`（コードポイント単位＝ZWZ絵文字シーケンスで割れる） | `skills/skills/break-ui/CATALOG.md` の People 項（`🦊 Fox` と ZWJ シーケンスの行） | 同じ処理が3箇所にあり、うち1箇所に既知の壊れ方がある。出典カタログのケースをそのままテストデータにできる | **共通ヘルパーへ寄せる**。グラフェム単位の抽出（`Intl.Segmenter`）に統一し、break-uiカタログの値を単体テストにする |
| 9 | 数値・日付の手書き整形: `format.ts` の `formatCount`（k/M手書き）、`notifications/format.ts` の相対時刻（7日で絶対日付へ切替＝出典基準通りだが手書き閾値）、`mail/ui.ts` の `formatMailDate`。`tabular-nums` はAnalytics等の一部のみ | `ui-cheatsheet.md`（数字の揺れ→`tabular-nums`、複数形→`Intl.PluralRules`）、`break-ui/CATALOG.md` の Numbers/Time 項（`Intl.RelativeTimeFormat`/`DateTimeFormat` を優先、0/1/100万の扱い） | 投稿アクションやトレンドのカウンタは桁数が変わるたびに幅が揺れる（出典の「Numbers jitter」）。なお `ja.json` の `time.just_now` が英語のまま未翻訳という実バグも発見した | **監査して寄せる**。表示書式（小文字k）は見た目の固定値があるため変えず、カウンタへ `tabular-nums` を適用する範囲と、日付整形の `Intl` 統一可否を画面ごとに判定する。`just_now` の未翻訳は即修正分 |
| 10 | モーション用ユーティリティの死蔵と不整合: `.fx-stagger` / `.fx-lift` / `.fx-press` / `.fx-pop` 等が `foundation.css` に定義されるが、Svelte/TS側の利用箇所は0件。一方でページ遷移ごとに全画面へ `fx-fade-in 160ms` を当てる定義がある | `review-animations/STANDARDS.md`（頻度ゲート、ボタン押下は `scale(0.97)`＋`ease-out` 160ms、springはドラッグ／遊び要素のみ）、`remove-animations/SKILL.md` の Gate（キーボード起動と高頻度は削除、ルート遷移も「アプリ内遷移」として高頻度側） | 死んだユーティリティが「使ってよい正典」に見える上に、実在するページ遷移フェードは基準のゲートでは削除側に倒れる。`.fx-press` は scale 0.955＋`--ease-spring`（跳ねるイージング）で、出典の押下フィードバック基準（`ease-out`）と真逆 | **削除するか、部品基盤の一部として正しく再導入するか**を決める。推奨は、Button基盤（Phase 2）に押下フィードバックを基準通り組み込み、死蔵ユーティリティは削除。ページ遷移フェードはPhase 3で「初回のみ／毎遷移」を実測して判断する |

### 棚卸しから見えた「自前実装を減らせる」順序（投資対効果順）

1. **Combobox系の集約（#3 #4）** — 複製箇所が最も多く、片側だけのバグ修正が既に起きている。
2. **通知のAPI拡張（#1）** — 既存トーストが良質なため、拡張だけで `alert` 撲滅とUndo対応が両立する。
3. **Dialog基盤への集約（#2）** — 画面数が最多（17）だが、基盤ができれば移行は機械的になる。
4. **Dropzone統合（#5）** — 作業量は相対的に大きいが、検証の再利用先（`file-extensions`/`zip-validation`）が既にある。
5. **細部の統一（#7 #8 #9 #10）** — 単体で小さいが、テストデータを出典カタログからそのまま持ってこられるため安い。

## 9. impeccable検出器の実測結果（2026-12-26）

クローン内の検出器バイナリ（skill版 0.1.56）で `src/` をソース走査した結果、指摘は **21件**（exit 2）で、内訳は次のとおりだった。ソース走査ではパターン系ルールのみが働き、コントラスト・タイニーテキスト・見出し階層などの描画系ルールは開発サーバーへのURL走査が必要なため、Phase 1のパイロットでは両モードを実行する。

| ルール | 件数 | 実例と判定 |
|---|---|---|
| `bounce-easing` | 11 | トークン `--ease-spring: cubic-bezier(0.2, 1.2, 0.3, 1)`（`legacy/theme.css:113`、`main.css:109`）が跳ね値を持つことが根本原因。利用先は `redesign/motion.css` の like-burst／bookmark-hop／reaction-pop（「稀な・ご褒美的な」反応アニメーションであり出典基準でも許容側）、`foundation.css` の `.fx-scale-in`／`.fx-pop`／`.fx-pop-in`／`.fx-wiggle` と `.fx-press`／`.fx-lift` の transition、`mail.css` の `fx-pop-in`。**反応系だけ残し、押下・入場・hover系を `ease-out` に寄せる**のが着地点（no-slop-ui の「spring hover禁止」、emil の頻度ゲートと整合） |
| `broken-image` | 4 | `ImagePreview.svelte`、`PostComposer.svelte`、`ImageLightbox.svelte`、`StageThumbnail.svelte` の `<img>`。いずれも `src` をマークアップに持たず `bind:this` 経由で命令的に設定する書き方であり、走査時点では「壊れた画像」に見える。誤検出の可能性が高いが、**予約枠（fx-box）で寸法を保証しているか**は別途確認する価値がある（出典の layout-shift カタログの画像項） |
| `side-tab` | 3 | `main.css:1264` の `border-left: 4px solid var(--accent)`（引用カード等の意図的装飾）ほか。未読行の左端ストライプ（mail）は意味のある指標なので、削除ではなく「意図的」として例外登録する候補 |
| `border-accent-on-rounded` | 1 | `main.css:5000`。要確認 |
| `overused-font` | 2 | どちらもComputers側（`xp.css` のArial、`nitro.ts` の Geist Mono）で、§6の例外登録表で既に除外対象。**検出器をそのままCIゲートにすると例外画面で恒常的に失敗するため、ignore設定（理由付き）で除外する設計が要る**ことを実測で確認した |

所見: impeccable のソース走査は「slopの見た目の癖」検出に寄っており、Flaxiaの本当の課題（部品不在、状態の欠落、死んだショートカット広告）は拾わない。逆に言えば、**置き場所は lint の補完（新規指摘のみ失敗）であって、統一作業そのものの代わりにはならない**。統一の進捗は§8の棚卸し表と `ui-baseline` の残量で測る。

## 10. 前例ファイルから発見した追加の問題（§2に無かったもの）

出典ファイルごとに、Flaxiaへ当てはめたときに新たに見つかった具体事項を挙げる。

### モーション規格（`skills/skills/review-animations/STANDARDS.md`、`impeccable` の `bounce-easing`）

- `--ease-spring` の跳ねは「反応（like/bookmark）」用途に限定し、押下（`.fx-press`）・入場（`.fx-pop-in`）・hover（`.fx-lift`）からは外す。`.fx-lift` のhoverは `@media (hover: hover)` のみで `pointer: fine` を伴わない（出典は両条件を必須とする。タッチ可能なhover対応画面で貼り付くhover状態の原因）。
- イージングの既定を「入場・退場＝ease-out、画面内移動＝ease-in-out、hover＝ease、定常＝linear」に寄せる現行トークン（`--ease-out` 等）は出典の強いカーブ値（`cubic-bezier(0.23,1,0.32,1)` 等）と比べて弱い。数値を鵜呑みにせず、出典の「組み込みイージングは弱すぎる」という指摘だけを受け止め、候補値を比較検証に載せる。
- 300ms超のUIアニメーション（例外はモーダル／ドロワー／トースト）を洗い出す監査をPhase 3に含める（現行CSSに `420ms` の wiggle、`900ms` の rise、`1.8s` の無限ループ等がある）。

### レイアウトシフト（`skills/skills/fix-layout-shift/CATALOG.md`）

- `scrollbar-gutter: stable` が全CSSに無い。モーダルのスクロールロック（`modal-state.ts` の `position:fixed`）と併せて、ダイアログを開くたびにページ全体が横にずれる条件が揃っている。
- 数値カウンタへの `tabular-nums` 未適用箇所（投稿アクション、トレンド、プロフィール統計）と、ボタンラベルの差し替え（保存→保存中）で幅が変わる箇所は、出典の「widest-label」技法を Button 基盤の仕様に入れることでまとめて解消する。
- エラー文言を入力欄の下に後から差し込むとSubmitボタンが押し下げられる問題は、Field基盤でエラー行の高さを予約する設計に含める。
- `100vh` と `100dvh` の混在: `main.css:224-225` のようにペアで書く箇所と、`rail.css:177`、`shell.css:84`、`app.html:172`（stickyの `height: 100vh` のみ）のように裸の `100vh` が残る箇所がある。モバイルでURLバーの分だけ溢れる／隠れる。出典基準ではアプリシェルは `dvh`、安定させたい高さは `svh`。
- 既に基準通りな例（回帰防止として明記）: Timelineの新着投稿はキュー＋ピル表示で「読んでいる位置の上への挿入」をしていない（出典の Scroll position 項が推奨する形そのもの）。RightPanelの人気ゲームカードを「出るまでレイアウトに入れない」判断もコメント付きで意図的であり、CLSとのトレードオフとして記録だけ残す。

### モバイルの手触り（`skills/skills/mobile-native/SKILL.md`）

- 入力フォントサイズが16px未満のセレクタを8件発見（`.auth-input` 14px、`settings-input` 13px、検索系13px、メール系13–14px、Maps検索14px）。iOS Safariでフォーカス時にズームする条件そのもので、出典は「ズーム禁止メタタグではなくフォントサイズを直す」ことをハードルールとする（現状 `user-scalable=no` は使われていない点は良い）。
- `-webkit-tap-highlight-color: transparent` は `timeline.css:360` の1セレクタのみ。グローバルに置き、代わりに各タップ要素へ `:active` のフィードバックを持つことが出典の要求。Button基盤に両方を持たせる。
- 既に良い例: `viewport-fit=cover`＋`theme-color` の動的更新、セーフエリア（下部ナビ高さの計算）、`overscroll-behavior: contain` のオーバーレイ個別適用。不足は `html` への全体適用と、pull-to-refresh（Timeline自前実装）との役割分担の明記。

### 壊れ方（`break-ui/CATALOG.md`）を画面受入条件に写す

- 投稿カード／プロフィール: 長い複合姓、絵文字始まりの表示名、RTL名（`dir="auto"` 未使用箇所の確認）、引用符を含む名前。
- メール一覧: 数十文字のメールアドレス（折返し可能な文字列が無いため `overflow-wrap: anywhere` が要る）、ドメイン付きアドレス、同一名の複数人。
- コンポーザー／ゲームアップロード: カメラファイル名（`IMG_2025….HEIC`）、「FINAL (revised) v12」のような括弧入りファイル名、2000文字の貼り付け。
- 件数表示: 0件（空状態の有無）、ちょうどページサイズ／＋1件（「40 of 40」と空の2ページ目）、100万超のカウント。
- 状態: APIエラーの生メッセージ表示（`ReplyComposer` は `error.message` を直接トーストする箇所がある）、アバター404時のフォールバック（#8）、権限が無い行での操作の残り方。

### スキルファイル自体の取り込み方

- `no-slop-ui/references/banned-patterns.md` と `examples/review-checklist.md` は、例外登録（§6）を差し引けばそのままPRテンプレートに使える完成度。取り込む際は「eyebrow label禁止」等のうち `.fx-label`（セクション見出しの小ラベル）として既に運用されているものは製品側の判断として残す等、Flaxia側の決定を注記する。
- `emilkowalski/skills` の各 `SKILL.md` はプロンプトでありランタイム依存にはならない。参照する場合は版を固定し、`skills-lock.json` のような固定記録を持つ（impeccable側の方式に倣う）。`pick-ui-library/SKILL.md` の教訓（「手書きトーストにはSonnerがある」という同定）は §8 の#1のように「ライブラリを入れる」ではなく「自前実装を棚卸ししてAPIを揃える」形でFlaxiaへ翻訳する。
- `design-anti-slop` の `patterns/conceptual.md` C7（状態の列挙: default/hover/focus/active/disabled/loading/error/empty/success）は、Phase 2のプリミティブの受入条件として部品ごとに表にする。C1–C6はFlaxiaのLP面（`/about`、`/download`、トップの訴求文）への監査にだけ使う。
