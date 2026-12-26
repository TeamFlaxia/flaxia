# Rendering

Flaxia's SNS UI uses a small rendering engine extracted as
[`flaxia-render`](../packages/flaxia-render/README.md). It is deliberately not a
general-purpose framework: it provides fine-grained updates, keyed lists and
explicit ownership so a feed can refresh without recreating the iframes, videos
and inputs inside its cards. Reordering moves existing elements; browsers may
reset an iframe's browsing context when its DOM position changes, so the safe
case is an in-place update that keeps the order.

The implementation lives in `packages/flaxia-render/`. Flaxia imports it through
`src/lib/render/index.ts`, a one-line re-export boundary; replacing that line
with `export * from 'flaxia-render'` is the only change needed when the package
is published.

The game runtime is unchanged. ZIP/SWF/HTML5 content still executes in the
sandbox origin under the rules in [`docs/sandbox.md`](sandbox.md); this engine
only decides where the reserved box is and keeps it mounted.

## Why it exists

The previous view layer cleared `#app` on every navigation and rebuilt the DOM
from scratch. It also replaced a post's stage element when the user toggled
playback, which destroyed the iframe and its blob URLs. The observable symptoms
were a blank content column, scroll jumps and games reloading.

The engine makes three guarantees:

1. The first render of a subtree is inserted in one `replaceChildren()` call.
2. An update touches only the parts whose signals changed.
3. A keyed item keeps its DOM node across reorder, insert and update. In-place
   updates (no reorder) keep an iframe's browsing context; a browser may reset it
   when the element is moved.

## Core API

```ts
import { each, html, mount, signal, when } from 'flaxia-render';

const open = signal(false);

const view = html`
  <article class="post-card">
    <h2>${() => post.title}</h2>
    ${when(open, () => html`<p>${() => post.body}</p>`)}
    ${each(
      () => replies(),
      (reply) => reply.id,
      (reply, index) => html`<p>${() => `${index()}: ${reply().text}`}</p>`,
    )}
  </article>
`;

const mounted = mount(container, () => view);
open.set(true);
mounted.dispose();
```

### Reactivity

| Export | Purpose |
|---|---|
| `signal(value)` | Read with `value()`, write with `value.set(next)` or `set(previous => next)`. `peek()` reads without tracking. |
| `computed(fn)` | Lazy, cached value. Recomputes when a dependency version changes. |
| `effect(fn)` | Runs immediately, then in a microtask after a write. The returned cleanup runs before the next run and on dispose. |
| `batch(fn)` | Coalesces writes into one flush. |
| `untrack(fn)` | Reads inside are not tracked. |
| `flushEffects()` | Test/synchronous hand-off helper. |

### Templates

`html` compiles once per call site and clones a `<template>`. These bindings are
supported; the interpolation must occupy the **entire** value:

```ts
html`<div class=${className} title="${title}">`
html`<input .value=${() => draft()}>`
html`<button ?disabled=${() => busy()} @click=${save}>`
html`<canvas ref=${(element) => { canvas = element; }}>`
```

- A function in a child or normal attribute position is an **accessor** and is
  subscribed with `effect()`. A function in an event position is the handler.
- Attribute names are lowercased by the HTML parser; write `data-foo`, not
  `data-Foo`.
- Spread (`...${props}`) and attribute-name interpolation are not supported.
- Child interpolation inside `script`, `style`, `textarea` and `title` is not
  supported; use a property binding such as `.value`.
- A `when()` branch or `boundary()` fallback must return a template, node or
  text, not another directive.
- Interpolated values are always written with DOM APIs (text nodes, attributes,
  properties). A post containing `<img onerror=...>` is rendered as text.

### Structural directives

`each(items, key, render)` passes the item as an **accessor**. Read it inside a
binding so an update changes only that text/attribute:

```ts
each(
  () => posts(),
  (post) => post.id,
  (post) => html`<article data-id=${post().id}>${() => post().text}</article>`,
)
```

Reusing a key preserves the rendered nodes; changing the item object updates the
accessor's readers. Mutating an item in place (same object identity) does not
notify; replace the object or update a signal.

`when(condition, onTrue, onFalse?)` swaps a branch only when the boolean flips.
Both branches run in their own owner, so effects created by a branch are disposed
when it is replaced.

### Ownership and lifecycle

Every mount, template instance, `when` branch and `each` item has an `Owner`.
`effect()`, event listeners, refs, timers and `resource()` register their cleanup
with the owner that is current while they are created. `dispose()` releases the
whole subtree.

- `mount(container, render)` returns `{ element, dispose }`.
- `onMount(fn)` runs after the current render is attached.
- `onCleanup(fn)` registers with the current owner.
- `legacy(node, dispose)` embeds an existing imperative component. This is the
  only migration boundary; keep it visible in review.

Do not detach a live view with `removeChild` and re-append it: an iframe loses its
browsing context. Keep the pane in the document and toggle `hidden` instead.

### Async data

```ts
const feed = resource((signal) => fetch('/api/posts', { signal }).then((r) => r.json()));
```

Only the newest request commits; `refetch()` aborts the previous one, and
`dispose()` aborts the active one. `boundary(render, fallback)` catches an error
thrown during the initial render so one card cannot blank a view.

## Layout contract

`src/lib/layout/box.ts` and `src/styles/render/primitives.css` define `.fx-box`:
a positioned element with `aspect-ratio`, `min-height`, `contain: layout paint`
and `overflow: clip`. Use `MediaBox`/`Skeleton` for every media, game, ad and
preview slot.

Rules:

- The box owns its outer size; the child fills it.
- A slot inserted after first paint must not change the height of its ancestors.
  Reserve ad and preview slots at initial render.
- Images use `width`/`height` attributes when available, plus the box ratio.
- Do not append ad placeholders while the user is scrolling through existing
  cards.
- `content-visibility: auto` only below the first viewport, and always with
  `contain-intrinsic-size`.
- Fonts: self-host with `unicode-range` and `font-display` chosen per surface;
  a late font swap is a layout shift.

## Card-free surfaces

Card-style surfaces are banned. A "card surface" is any class whose base token
ends in `card` (for example `.post-card`, `.quoted-post-card`, `.right-card`,
`.fx-report__card`, `.analytics-card`, `.skeleton-card`, `.mail-settings-card`,
`.arcade-tutorial-card`) plus the flattened surface roots listed in
`scripts/check-card-free.mjs` (`settings-section`, `download-hero`, `fx-box`,
`mail-message`, `legal-content`, ...). None of them may declare:

1. a positive `border-radius` (`0`, `0px`, `0%`, `none` and `var(--radius-none)`
   are allowed),
2. a `box-shadow` other than `none`,
3. a full four-sided `border` shorthand with a non-zero width.

Instead, card surfaces are flat rows and sections separated by a 1px bottom
hairline (`border-bottom: 1px solid var(--border)`). Quotes and insets use a
2px left hairline; choice and radio rows use a left accent border; surfaces sit
directly on the canvas (`transparent` or `var(--bg-primary)`) rather than
elevated panels. Modals, overlays, toasts, menus, tooltips, buttons, pills,
inputs, avatars and media previews may keep their chrome; they are not card
surfaces. `.fx-box` is a zero-radius media reservation primitive, not a card.
The `forced-colors` accessibility override is exempt.

Enforcement is `npm run check:cards` (`scripts/check-card-free.mjs`), covered by
`tests/card-free-ui.test.ts` and wired into CI's `lint` job.

## Diagnostics

Open the app with `?render-debug=1` (or set
`window.__FLXIA_RENDER_DEBUG__ = true` before the app boots). The page records:

- CLS with the moved node (`layout-shift` sources),
- long tasks,
- LCP,
- reserved boxes that changed height after mount.

Use `window.__flaxiaRender.report()` for the current report and
`.audit()` to re-check boxes. The diagnostics module is a no-op without the
flag.

## Migration status

Implemented:

- engine extracted to `packages/flaxia-render/` (`flaxia-render`), with its own
  build, tests and README; Flaxia consumes it through `src/lib/render/index.ts`;
- engine core, tests, keyed lists, async resources, error boundary;
- layout primitives and the `fx-box` contract;
- opt-in diagnostics;
- `PollWidget` migrated; voting updates the widget in place instead of replacing
  it;
- `BookmarksPage` uses a keyed `each()` for its post list. Existing `PostCard`
  instances are wrapped with `legacy()`; appending a page reuses the current
  cards, and removing/unmounting disposes them through the engine owner;
- `NotificationsPage` uses the same keyed `each()` + `legacy()` pattern for
  notification rows. Mark-all-read mutates the existing rows, and `destroy()`
  disposes the list mount;
- `BillingResultPage` and `DownloadPage` render through `mount()`/`html`.
  DownloadPage keeps its platform-card helpers as Node values, and both pages
  dispose their mount on `destroy()`;
- `LegalPage` composes its header, article and footer through `mount()`; the
  async markdown loader writes into the captured article element;
- `DocsPage` uses the same shell composition and keeps its markdown-it/DOMPurify
  article renderer behind the captured article element;
- `SkeletonCard` / `SkeletonPost` were removed with the Svelte
  `UserPostList` migration; the old loading-spinner helpers had no callers left;
- `SearchPage` keeps persistent user/post/arcade/web sections. Each section is a
  keyed list, so a new query or filter change updates items in place instead of
  clearing the content area; the horizontal and grid Arcade variants share the
  same arcade signal;
- `ExplorePage` keeps posts, Arcade games and user suggestions in three keyed
  hosts. Post cards are wrapped with `legacy()` and disposed on filter change or
  unmount, while tag pages reuse the same post list;
- Arcade's game feed is a single-active swipe viewport, not a grid. Its comments
  list is keyed (`each` + `legacy`) for both flat and tree reply modes, with one
  mount per comment panel and generation-checked fetches;
- Profile's posts/freshs/bookmarks tabs share
  `src/lib/svelte/UserPostList.svelte`. It owns the keyed list, cursor paging,
  the infinite-scroll sentinel and the per-row `UserPostCard.svelte` hosts;
  `src/components/UserPostList.ts` is only the legacy-compatible mount bridge;
- ThreadPage keeps its root card single, while the reply area is a keyed list for
  both flat and tree modes. New root replies append to the source list and
  re-render keyed entries; child replies stay in the source list for later tree
  rebuilds;
- MapsPage keeps its MapLibre canvas, but the WebGL fallback tile grid is keyed by
  z/x/y and the weather overlay is driven by loading/error/ready signals instead
  of `innerHTML`;
- MailPage keeps status states (login, locked, loading, error, empty) outside a
  keyed thread list. Folder/search changes reuse rows; read and star actions
  update the existing row instead of rebuilding the mailbox;
- MailThreadPage keeps its status, message list and reply composer in separate
  hosts. Messages are keyed by id, so a thread refresh reuses cards and their
  asynchronously rendered HTML/attachments;
- MailComposePage keys its attachment list by file identity, and
  MailSettingsPage renders its security rows through a keyed list;
- SettingsPage renders its panels through the engine: Titles and Custom Emoji
  are keyed lists (title id / stamp id, plus explicit empty/error/add entries);
  Display choice groups use `each` over the static option arrays; Language,
  Email, Password, Crowd and the Billing plan card are `html` templates with
  `ref`-captured inputs; the billing history is a keyed list (`left|right` row
  key) so a refresh reuses rows. All mounts are released in the page's
  `destroy()`. Three panels stay imperative on purpose: `VaultSection` (own
  setup/locked/unlocked state machine and timers), the Maps tile-cache panel
  (cache stats + persistence prompts) and `BugReportForm` (own form component).
  `tests/app-shell.browser.mjs` boots `/settings` with a stubbed signed-in
  session and asserts the rendered inputs, switches, language options and
  billing row;
- AdminUsersTab keys its user rows by `id:frozen-state`. Search reuses matching
  rows, freeze recreates only the changed row, and delete removes it through the
  engine. The empty state sits outside the keyed range;
- AdminHiddenTab keys hidden posts by post id. Restoring a post removes only that
  row through the signal, and the empty state is toggled outside the list;
- AdminAlertsTab keys report rows by alert id. Hide/dismiss removes only the
  affected row, while the NSFW and embedding controls stay outside the list;
- AdminAdsTab keys ad rows by `id:active-state`. Toggling active recreates only
  that row, and deleting removes it through the signal; the settings section and
  modal remain outside the keyed list;
- CSS is loaded through `src/styles/index.css` as plain ordered imports:
  `main.css`, then `redesign/*`, then `render/primitives.css` last so a
  primitive can override a legacy rule by source order. The entry must stay
  **unlayered**: `index.html` inlines unlayered critical CSS, and unlayered
  declarations always beat layered ones, so an `@layer` wrapper silently
  reverts the redesign (240px nav, 1200px container, unpadded post cards).
  `tests/render/css-layers.test.ts` and the browser smokes guard this;
- media ratios are reserved with `.fx-box` rather than hand-rolled aspect
  tricks: PostStage ZIP/SWF (16/9 and 4/3), ImagePreview 16:9, the data-saver
  tap gate (16/9), link-preview thumbnails (1.914, 4 for the image-less banner)
  and image/video carousel slides (16/9). `src/styles/render/primitives.css`
  resets the legacy absolute fill and padding boxes. Video and audio players
  keep their existing fixed sizing. `tests/styles.browser.mjs` asserts the real
  geometry against the built CSS, and `tests/render/media-boxes.test.ts` covers
  the data-saver and link-preview components.
- `viewport-fit=cover` so `env(safe-area-inset-*)` reports real values on iOS;
- navigation builds the next view in a detached staging root and swaps it in one
  `replaceChildren()`, so the content column is not blanked and a newer
  navigation cannot be overwritten by an older one;
- the mobile bottom bar is a single global instance, so every navigation calls
  `setActiveItem(viewToBottomNavId(view))`. Views with no tab (Maps, Translate,
  Mail, Admin, Docs, Download, legal, auth) return `''` and the bar clears
  instead of keeping the previous tab; the bar is created lazily during the
  first auth check, so it is re-synced right after creation (Arcade no longer
  starts on Home). `tests/render/view-nav.test.ts` covers the mapping and
  `tests/app-shell.browser.mjs` drives Arcade → Maps → Translate → Home in a
  real browser;
- the whole current view is parked in a hidden in-document host when opening a
  thread or Arcade, then restored without rebuilding. Iframes keep their
  browsing context and the timeline scroll position is preserved;
- `PostStage` keeps a preview layer and an execution layer. Switching back to the
  preview hides the execution layer instead of clearing it, so the game iframe
  and its blob URLs survive; `PostCard.destroy()` releases the handles;
- `Timeline` reuses cards by post id and moves only the nodes whose position
  changed; ads and link previews reserve their box before loading;
- `PostHeader` and `QuotedPostCard` compose their markup through `mount`/`html`
  and apply the shared helpers (plus badge, name colour, title badge, avatar
  loading) to `ref`-captured nodes. `PostActions` renders its reaction chips as
  a keyed `each` (emoji key); the action buttons and the positioned reload
  dropdown stay imperative because the dropdown owns document-level pointer and
  scroll listeners plus focus restore, and `PostCard` rebuilds the row only when
  its signature changes;
- the full-page loader was removed; `tests/render/guards.test.ts` prevents it
  and `#app.innerHTML = ''` from coming back;
- font loading uses `display=optional`, and desktop scrollbars reserve their
  gutter.

Remaining maintenance (not part of the stabilization contract above):

1. The PostCard tree is fully engine-rendered apart from `PostText`'s sanitized
   markdown payload (written as one `innerHTML` string by design) and the
   `PostActions` reload dropdown (document-level listeners + focus restore).
2. Cross-browser visual coverage: Chromium and Firefox now assert 390, 768, 900,
   1024 and 1400px in the app smoke, plus the built-CSS geometry smoke.
   `docs/visual-parity.md` records the origin/main comparison (19 routes,
   screenshots + computed styles) used to catch the `@layer` regression.
3. Real-device CLS/LCP numbers using `?render-debug=1`. The headless budget
   already exists: `tests/app-shell.browser.mjs` installs
   `PerformanceObserver`s before any app script, delays the stubbed media by
   600ms, and asserts CLS < 0.02 and a recorded LCP for the timeline at
   1400x1000 and 390x844, for `/settings`, and for a rail loaded with trending
   tags, a weather forecast and follow suggestions. Current headless numbers are
   **CLS 0.0000 everywhere** and LCP 180-500ms. The former 0.0007 shift came from
   the right rail: the weather card grew one line and the trending/follow cards
   filled in after first paint. The rail now stays `visibility: hidden` (with a
   1.5s watchdog) until those two cards have their content, the weather card
   renders its loaded shape from the start, and its body reserves the maximum
   height (current row + humidity/wind note + forecast note).

## Tests

```sh
npm run test:render          # app + package unit tests (happy-dom)
npm run build:render         # packages/flaxia-render/dist (ES + IIFE + .d.ts)
(cd packages/flaxia-render && npm test)

# Optional real-browser check; install Playwright without saving it first.
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
npx playwright install chromium firefox
npm run test:render:browser
RENDER_BROWSER=firefox npm run test:render:browser

# Built-CSS layer/geometry smoke (uses the native build's CSS in
# dist/_app/immutable/assets/, produced by npm run build:native)
npm run test:styles:browser
STYLES_BROWSER=firefox npm run test:styles:browser
STYLES_BROWSER=webkit npm run test:styles:browser

# Real-app shell smoke: boots the npm run build:native output in dist/
# with a stubbed /api and blocked third parties
npm run test:app:browser
APP_BROWSER=firefox npm run test:app:browser
```

The renderer browser test checks keyed element identity, text-node identity,
in-place iframe browsing-context preservation, hidden-iframe preservation and
layout shift. The app smoke boots the real build at 1400x1000 (guest shell +
a stubbed timeline post for `PostHeader`/`PostActions`/`QuotedPostCard`, and
`/settings` for a signed-in user) at 390x844 (bottom nav on the viewport
edge, off-canvas left drawer, drawer open/close, right rail hidden, no
horizontal overflow) and across 768/900/1024px (drawer breakpoint stays sharp,
right rail hidden at and below 1024px, left nav in flow above 768px). A final
case records layout-shift and LCP entries with delayed media and enforces the
CLS budget at desktop and mobile, including one run where the right rail's
async cards (popular hashtags, popular games, help) land after first paint; it
also asserts the rail is visible and filled. The styles smoke test loads the
real build output, asserts that the bundle contains no `@layer` blocks, that a
later rule wins on the source-order probe, and checks a 16:9 `.fx-box`
geometry. Chromium and Firefox run locally; WebKit is not part of CI. The app
shell smoke asserts that the real build still renders the legacy design
(240px nav / 600px content / 350px right rail, 16px flat post rows) from
the ordered stylesheet, without the initial loader and without horizontal
overflow.
