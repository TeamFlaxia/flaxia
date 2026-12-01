// Browser performance harness measuring TIME-TO-GAME-READY on Flaxia Arcade.
//
// Target metric: `gameReadyTotal` (== `gameReady` since `navigation`, navigation=0).
// Budget: `PERF_ARCADE_BUDGET_MS` (default 1000ms) on the p50 (median) across
// `PERF_ITERATIONS` (default 3) runs. Guest-first: `/api/me` is stubbed to 401.
//
// EXTERNAL OBSERVATION ONLY. No app source is modified. A single
// `page.addInitScript` wraps `document.createElement`, `window.addEventListener`
// (`message` + `flaxia:ssr-handover`), `window.dispatchEvent` and
// `window.postMessage`, installs a capture-phase `load` listener on `document`
// (iframe loads) and records timeline marks on `window.__flaxiaArcadeMarks`.
//
// Timeline marks (performance.now ms since `navigation`):
//   - navigation   (0)
//   - feedReady    first `flaxia:ssr-handover` (or `.arcade-page` rendering a game)
//   - iframeCreated first `document.createElement('iframe')`
//   - iframeLoad   first `load` on a game iframe (document capture listener)
//   - gameReady    first parent `message` from a game iframe signalling ready
//                  (`flaxia-game-ready` | `FlaxiaGameReady` | `GAME_READY`),
//                  falling back to `iframeLoad`.
//
// `measures()` returns `{ navigation, feedReady, iframeCreated, iframeLoad,
// gameReady, gameReadyTotal }` (+ convenience spans); `gameReadyTotal =
// gameReady - navigation`. Unknown marks are `null`.
//
// SCENARIO A (implemented): `/arcade` initial -> first game ready.
//   page.goto(origin + '/arcade'); wait for `gameReady`; collect `measures()`.
//
// SCENARIO B (NOT implemented; commented): swipe -> next game. Our stub feed has
// exactly ONE game (`perf-game`, `hasMore:false`), so there is nothing to swipe
// to. It needs a TWO-game stub (e.g. `perf-game` + `perf-game-2`, `hasMore`
// true) and then triggering `step(1)` (swipe up / `.arcade-nav-down` click) and
// waiting for a NEW `gameReady`. Left out to keep the harness robust.
//
// Guest mode + no real sandbox origin:
//   - `/api/me`            -> 401 (guest)
//   - `/api/games`         -> a single deterministic ZIP game page (`perf-game`)
//   - other `/api/*`       -> `{}` (perf-timeline-style stubbing)
//   - `**/api/wvfs-zip/*`  -> a tiny stub game document on ANY host (incl. the
//                             default `https://sandbox.flaxia.app` sandbox
//                             origin the app rewrites iframes to); nothing on
//                             that host is blocked.
//   - any other non-127.0.0.1 (third-party) request is aborted.
//
// Mirrors tests/perf-timeline.browser.mjs: same static server over `dist/`,
// same CONTENT_TYPES, same `/api/*` stubbing, `median`, `launchBrowser`,
// `openApp`, `withServer`, `PERF_ITERATIONS`, `PERF_*` budget style.
//
// Run (dist must already exist; CI builds it once):
//   npm run test:perf:arcade
//   PERF_ARCADE_BUDGET_MS=1000 PERF_ITERATIONS=5 npm run test:perf:arcade
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Robust Playwright resolution: allow PLAYWRIGHT_MODULE to point at any install,
// and accept either a flat module or a CJS-default-export shape.
const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const _pw = await import(playwrightModule);
const { chromium, firefox, webkit } = _pw.chromium ? _pw : (_pw.default ?? _pw);
const browserName = process.env.APP_BROWSER ?? 'chromium';
const engine = { chromium, firefox, webkit }[browserName];
assert.ok(engine, `unknown APP_BROWSER: ${browserName}`);

const distDir = fileURLToPath(new URL('../dist/', import.meta.url));
let hasBuiltCss = false;
for (const dir of [join(distDir, 'assets'), join(distDir, '_app/immutable/assets')]) {
  try {
    const assets = await readdir(dir);
    if (assets.some((file) => file.endsWith('.css'))) hasBuiltCss = true;
  } catch {
    // This build layout is not the one in use.
  }
}
assert.ok(hasBuiltCss, 'vite build must produce dist CSS assets before this test');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

// 1x1 transparent PNG for any incidental image request.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// ---------------------------------------------------------------------------
// Stub game document served for `**/api/wvfs-zip/*` on ANY sandbox origin.
// The app points game iframes at `VITE_SANDBOX_ORIGIN` / `sandboxOrigin`
// (default `https://sandbox.flaxia.app`); we never reach a real sandbox.
// ---------------------------------------------------------------------------
const READY_EVENT_NAMES = ['flaxia-game-ready', 'FlaxiaGameReady', 'GAME_READY'];

const STUB_GAME_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>perf-game</title>
</head>
<body>
<div id="perf-game">perf-game</div>
<script>
(function () {
  'use strict';
  // Read window.name ("FLAXIA_STORAGE_V1:...") safely; never throw.
  function readStorage() {
    try {
      var name = window.name || '';
      var prefix = 'FLAXIA_STORAGE_V1:';
      if (name.indexOf(prefix) !== 0) return {};
      var raw = name.slice(prefix.length);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }
  var storage = readStorage();
  try { window.__perfGameStorage = storage; } catch (e) { /* opaque origin */ }

  // Generic ready signal to the parent; does NOT require the real sandbox bridge.
  // A generic event name plus aliases, all also exposed as .type/.name/.event.
  var NAMES = ${JSON.stringify(READY_EVENT_NAMES)};
  function signal() {
    var parent = window.parent;
    if (!parent) return;
    for (var i = 0; i < NAMES.length; i++) {
      var type = NAMES[i];
      try {
        parent.postMessage(
          { type: type, name: type, event: type, ready: true, gameReady: true, source: 'perf-game' },
          '*'
        );
      } catch (e) { /* parent unreachable; harmless */ }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', signal);
  } else {
    signal();
  }
  window.addEventListener('load', signal);
  // Fire once immediately too, in case load/DOMContentLoaded already happened.
  signal();
})();
</script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Deterministic guest-first Arcade feed: one ZIP game `perf-game`.
// `Game` requires id/postId/title/username/type + counters + createdAt.
// ---------------------------------------------------------------------------
const PERF_GAME = {
  id: 'perf-game',
  postId: 'perf-game',
  title: 'Perf Game',
  username: 'perf',
  displayName: 'Perf',
  type: 'zip',
  payloadKey: 'zip/perf-game.zip',
  thumbnailKey: null,
  swfKey: null,
  avatarKey: null,
  freshCount: 0,
  replyCount: 0,
  bookmarkCount: 0,
  impressions: 0,
  isFreshed: false,
  isBookmarked: false,
  createdAt: '2026-11-26T00:00:00.000Z',
};

const ARCADE_GAMES_PAGE = {
  games: [PERF_GAME],
  hasMore: false,
  token: 'perf-token',
  offset: 0,
  next_cursor: null,
};

// Guest mode: everything else empty. `/api/me` -> 401 handled in routing.
const PERF_STUBS = {
  '/api/posts': { body: { posts: [], nextCursor: null } },
  '/api/posts/recommended': { body: { posts: [], nextCursor: null } },
  '/api/trending': { body: { tags: [] } },
  '/api/users/suggested': { body: { users: [] } },
  '/api/ads': { body: { ads: [] } },
  '/api/ads/active': { body: { ads: [] } },
  '/api/tags/trending': { body: { tags: [] } },
  '/api/users/suggestions': { body: { users: [] } },
  '/api/search': { body: { results: [] } },
  '/api/tags/suggest': { body: { tags: [] } },
  '/api/auth/recovery/status': { status: 404, body: {} },
  '/api/titles/me': { body: { titles: [] } },
  '/api/stamps': { body: { stamps: [] } },
  '/api/billing/plan': { body: { plan: null, status: 'none' } },
  '/api/billing/transactions': { body: { transactions: [] } },
  '/api/games/events': { body: {} },
};

// ---------------------------------------------------------------------------
// page.addInitScript: external observation only. Self-contained (Playwright
// serializes the function; it cannot close over Node-side values). Runs in
// every frame, including the stub game iframe; marks are read from the top
// frame's `window.__flaxiaArcadeMarks`.
// ---------------------------------------------------------------------------
const PERF_INIT_SCRIPT = () => {
  const win = window;
  const SSR_HANDOVER = 'flaxia:ssr-handover';
  const READY = ['flaxia-game-ready', 'FlaxiaGameReady', 'GAME_READY'];

  const marks = Object.create(null);
  const trackedIframes = [];

  const now = () => {
    try {
      return performance.now();
    } catch {
      return Date.now();
    }
  };
  const round = (n) => Math.round(n * 100) / 100;

  const mark = (name, value) => {
    if (marks[name] !== undefined) return;
    marks[name] = value === undefined ? now() : value;
    try {
      performance.mark(`flaxia:arcade:${name}`);
    } catch {
      // Not every engine accepts arbitrary mark names.
    }
  };

  // `navigation` is the zero point; performance.now() is already ms since
  // navigation start, so other marks are "ms since navigation".
  marks.navigation = 0;

  const isGameIframeEl = (el) => {
    if (!el || typeof el !== 'object') return false;
    if ((el.tagName || '').toUpperCase() !== 'IFRAME') return false;
    let src = '';
    try {
      src = el.src || el.getAttribute('src') || '';
    } catch {
      src = '';
    }
    if (src.indexOf('/api/wvfs-zip/') !== -1) return true;
    try {
      if (el.classList && el.classList.contains('arcade-html5-frame')) return true;
    } catch {
      // ignore
    }
    try {
      if (el.closest && (el.closest('.arcade-zip-host') || el.closest('.arcade-game-container'))) return true;
    } catch {
      // ignore
    }
    return false;
  };

  const isReadyMessage = (data) => {
    if (data === null || data === undefined) return false;
    if (typeof data === 'string') return READY.indexOf(data) !== -1;
    if (typeof data === 'object') {
      const fields = [
        data.type,
        data.name,
        data.event,
        data.kind,
        data.action,
        data.message,
        data.status,
        data.eventName,
        data.flaxia,
      ];
      for (const f of fields) {
        if (typeof f === 'string' && READY.indexOf(f) !== -1) return true;
      }
      if (data.ready === true || data.gameReady === true) return true;
    }
    return false;
  };

  const sourceIsGameIframe = (source) => {
    if (!source || source === win) return false; // ignore app-on-window messages
    for (const frame of trackedIframes) {
      try {
        if (frame.contentWindow === source) return true;
      } catch {
        // ignore
      }
    }
    // Cross-origin game frame not in our tracked list: any non-top source.
    return true;
  };

  const observeMessage = (event) => {
    try {
      if (!event) return;
      if (isReadyMessage(event.data) && sourceIsGameIframe(event.source)) {
        mark('gameReady');
      }
    } catch {
      // observation must never break the app
    }
  };

  const observeEvent = (event) => {
    try {
      if (!event) return;
      if (event.type === SSR_HANDOVER) mark('feedReady');
      if (event.type === 'message') observeMessage(event);
    } catch {
      // ignore
    }
  };

  // ---- wrap document.createElement: timestamp iframe creation -------------
  const nativeCreateElement = document.createElement.bind(document);
  document.createElement = function (tagName, options) {
    const el = nativeCreateElement(tagName, options);
    try {
      if (String(tagName).toLowerCase() === 'iframe') {
        trackedIframes.push(el);
        mark('iframeCreated');
      }
    } catch {
      // ignore
    }
    return el;
  };

  // ---- wrap window.addEventListener (message + flaxia:ssr-handover) -------
  const nativeAddEventListener = win.addEventListener.bind(win);
  const nativeRemoveEventListener = win.removeEventListener.bind(win);
  const nativeDispatchEvent = win.dispatchEvent.bind(win);
  const nativePostMessage = win.postMessage.bind(win);

  const messageWraps = new WeakMap();
  const handoverWraps = new WeakMap();

  // Register our own observers BEFORE wrapping, using the native reference.
  nativeAddEventListener('message', observeMessage, true);
  nativeAddEventListener(SSR_HANDOVER, () => mark('feedReady'));

  win.addEventListener = function (type, listener, options) {
    if (type === 'message' && typeof listener === 'function') {
      let wrapped = messageWraps.get(listener);
      if (!wrapped) {
        wrapped = function (event) {
          observeMessage(event);
          return listener.call(this, event);
        };
        messageWraps.set(listener, wrapped);
      }
      return nativeAddEventListener(type, wrapped, options);
    }
    if (type === SSR_HANDOVER && typeof listener === 'function') {
      let wrapped = handoverWraps.get(listener);
      if (!wrapped) {
        wrapped = function (event) {
          mark('feedReady');
          return listener.call(this, event);
        };
        handoverWraps.set(listener, wrapped);
      }
      return nativeAddEventListener(type, wrapped, options);
    }
    return nativeAddEventListener(type, listener, options);
  };
  win.removeEventListener = function (type, listener, options) {
    if (type === 'message' && typeof listener === 'function' && messageWraps.has(listener)) {
      return nativeRemoveEventListener(type, messageWraps.get(listener), options);
    }
    if (type === SSR_HANDOVER && typeof listener === 'function' && handoverWraps.has(listener)) {
      return nativeRemoveEventListener(type, handoverWraps.get(listener), options);
    }
    return nativeRemoveEventListener(type, listener, options);
  };

  // ---- wrap window.dispatchEvent -----------------------------------------
  win.dispatchEvent = function (event) {
    try {
      observeEvent(event);
    } catch {
      // ignore
    }
    return nativeDispatchEvent(event);
  };

  // ---- wrap window.postMessage -------------------------------------------
  win.postMessage = function (...args) {
    try {
      // Best-effort observation; authoritative `source` comes from the
      // dispatched `message` event our native listener receives.
      observeMessage({ data: args[0], source: null, type: 'message' });
    } catch {
      // ignore
    }
    return nativePostMessage(...args);
  };

  // ---- capture-phase `load` on document: game iframe loads ---------------
  document.addEventListener(
    'load',
    (event) => {
      try {
        const target = event.target;
        if (!target || (target.tagName || '').toUpperCase() !== 'IFRAME') return;
        mark('iframeLoad'); // first `load` on an iframe (game iframe)
        if (isGameIframeEl(target)) mark('gameIframeLoad');
      } catch {
        // ignore
      }
    },
    true,
  );

  // ---- `.arcade-page` rendered a game (fallback; ssr-handover wins) ------
  try {
    const observer = new MutationObserver(() => {
      try {
        if (marks.feedReady !== undefined) return;
        const page = document.querySelector('.arcade-page');
        if (page && page.querySelector('iframe')) mark('feedReady');
      } catch {
        // ignore
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  } catch {
    // MutationObserver may be unavailable very early.
  }

  // ---- measures -----------------------------------------------------------
  const span = (from, to) => {
    const a = marks[from];
    const b = marks[to];
    return a === undefined || b === undefined ? null : round(b - a);
  };
  const gameReadyAt = () => (marks.gameReady !== undefined ? marks.gameReady : marks.iframeLoad);

  win.__flaxiaArcadeMarks = {
    marks: () => ({ ...marks }),
    measures() {
      const nav = marks.navigation ?? 0;
      const gameReady = gameReadyAt();
      const gameReadyTotal = gameReady === undefined ? null : round(gameReady - nav);
      return {
        navigation: 0,
        feedReady: marks.feedReady === undefined ? null : round(marks.feedReady - nav),
        iframeCreated: marks.iframeCreated === undefined ? null : round(marks.iframeCreated - nav),
        iframeLoad: marks.iframeLoad === undefined ? null : round(marks.iframeLoad - nav),
        gameReady: gameReady === undefined ? null : round(gameReady - nav),
        gameReadyTotal,
        // convenience spans ("gameReady - navigation" etc.):
        feedToIframeCreated: span('feedReady', 'iframeCreated'),
        iframeCreatedToLoad: span('iframeCreated', 'iframeLoad'),
        loadToGameReady: span('iframeLoad', 'gameReady'),
        feedToGameReady: span('feedReady', 'gameReady'),
        handover: marks.feedReady === undefined ? null : round(marks.feedReady - nav),
      };
    },
  };
};

// ---------------------------------------------------------------------------
// Static server over dist/ (SPA fallback), same as perf-timeline.
// ---------------------------------------------------------------------------
function createStaticServer() {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const requested = join(distDir, decodeURIComponent(url.pathname));

    let filePath = requested;
    try {
      const info = await stat(requested);
      if (info.isDirectory()) filePath = join(requested, 'index.html');
    } catch {
      // Unknown paths fall back to the SPA entry so the router can handle them.
      filePath = join(distDir, 'index.html');
    }

    try {
      const body = await readFile(filePath);
      response.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

async function launchBrowser() {
  try {
    return await engine.launch(browserName === 'chromium' ? { channel: 'chrome' } : {});
  } catch {
    return await engine.launch();
  }
}

async function openApp(browser, url, stubs) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.addInitScript(PERF_INIT_SCRIPT);

  // Intercept everything: stub game on any sandbox origin; abort third-party;
  // stub `/api/*` on the app origin; continue everything else on 127.0.0.1.
  await page.route('**/*', async (route) => {
    const requestUrl = new URL(route.request().url());

    // A stub game document for ANY sandbox-origin `/api/wvfs-zip/*` request.
    if (requestUrl.pathname.startsWith('/api/wvfs-zip/')) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: STUB_GAME_HTML,
        headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      });
    }

    // Block external third-party requests; allow everything on the app origin.
    if (requestUrl.hostname !== '127.0.0.1') return route.abort();

    if (requestUrl.pathname.startsWith('/api/ws/')) return route.continue();
    if (requestUrl.pathname.startsWith('/api/')) {
      if (requestUrl.pathname.startsWith('/api/images/') || requestUrl.pathname.startsWith('/api/thumbnail')) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      }
      // Guest mode: no session.
      if (requestUrl.pathname === '/api/me') {
        return route.fulfill({ status: 401, contentType: 'application/json; charset=utf-8', body: '{}' });
      }
      // Deterministic single-game Arcade page.
      if (requestUrl.pathname === '/api/games') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(ARCADE_GAMES_PAGE),
        });
      }
      const stub = stubs?.[requestUrl.pathname];
      return route.fulfill({
        status: stub?.status ?? 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(stub?.body ?? {}),
      });
    }
    return route.continue();
  });

  await page.goto(url, { waitUntil: 'load' });
  return { page, pageErrors };
}

async function withServer(run) {
  const server = createStaticServer();
  await listen(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const browser = await launchBrowser();
  try {
    await run({ browser, origin: `http://127.0.0.1:${address.port}` });
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

function median(values, label) {
  assert.ok(values.length > 0, `${label}: no samples`);
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

test('arcade initial -> first game ready stays inside the time-to-game-ready budget', {
  timeout: 120_000,
}, async () => {
  const budgetMs = Number(process.env.PERF_ARCADE_BUDGET_MS ?? 1000);
  const iterations = Math.max(1, Number(process.env.PERF_ITERATIONS ?? 3));
  assert.ok(
    Number.isFinite(budgetMs) && budgetMs > 0,
    `invalid PERF_ARCADE_BUDGET_MS: ${process.env.PERF_ARCADE_BUDGET_MS}`,
  );
  assert.ok(Number.isInteger(iterations), `invalid PERF_ITERATIONS: ${process.env.PERF_ITERATIONS}`);

  await withServer(async ({ browser, origin }) => {
    const samples = [];

    // --- Scenario A: `/arcade` initial -> first game ready -----------------
    for (let index = 0; index < iterations; index++) {
      const { page, pageErrors } = await openApp(browser, `${origin}/arcade`, PERF_STUBS);
      try {
        await page.waitForSelector('.arcade-page', { timeout: 30_000 });
        await page.waitForFunction(
          () => {
            const m = window.__flaxiaArcadeMarks;
            return !!m && m.measures().gameReadyTotal !== null;
          },
          null,
          { timeout: 30_000 },
        );

        const measures = await page.evaluate(() => window.__flaxiaArcadeMarks.measures());
        samples.push(measures);
        console.log(`[perf-arcade] sample ${index + 1}/${iterations}: ${JSON.stringify(measures)}`);
        if (pageErrors.length) console.log(`[perf-arcade] page errors (non-fatal): ${pageErrors.join(' | ')}`);
      } finally {
        await page.close();
      }
    }

    // --- Scenario B (NOT implemented): swipe -> next game. Needs a 2-game
    // stub (`perf-game` + `perf-game-2`, hasMore true); our stub has one game.

    const collect = (key) => {
      const values = samples
        .map((sample) => sample[key])
        .filter((value) => typeof value === 'number' && Number.isFinite(value));
      assert.equal(values.length, iterations, `missing ${key} samples`); // insufficient samples fail (perf-timeline)
      return values;
    };

    const p50 = median(collect('gameReadyTotal'), 'gameReadyTotal');
    console.log(
      `[perf-arcade] medians over ${iterations} run(s): gameReadyTotal p50 ${p50}ms (budget ${budgetMs}ms); ` +
        `feedReady ${median(collect('feedReady'), 'feedReady')}ms, ` +
        `iframeCreated ${median(collect('iframeCreated'), 'iframeCreated')}ms, ` +
        `iframeLoad ${median(collect('iframeLoad'), 'iframeLoad')}ms, ` +
        `gameReady ${median(collect('gameReady'), 'gameReady')}ms`,
    );
    assert.ok(p50 <= budgetMs, `median gameReadyTotal ${p50}ms exceeds ${budgetMs}ms`);
  });
});
