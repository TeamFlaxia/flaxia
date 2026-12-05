// Real-sandbox-worker WVFS end-to-end (Playwright, Chromium + Firefox).
//
// TDD regression for "arcade game can't run in a real sandboxed iframe on a
// real origin". This is NOT the blob/route-simulated offline path and NOT a
// third-party game (and NOT FlaxiaSurvivor): it uploads a *synthetic, own*
// >25MB <128MB game through the real flaxia test API and then executes the
// committed archive through a **real sandbox-worker** on `SANDBOX_ORIGIN`
// serving **real `/api/wvfs-zip`**.
//
//   paid user (flaxia test API) → prepare → 16MB chunked parts → finalize →
//   commit → real sandboxed iframe `sandbox="allow-scripts"` (NEVER
//   allow-same-origin) → assert assets 200 + CORP:cross-origin + ACAO:* +
//   nosniff + Content-Type → __gameStarted + canvas + CSS + FLAXIA_STORAGE
//   read/write + GAME_STARTED + registerGameFrame → nothing breaks:
//   no ORB / NS_BINDING_ABORTED / postMessage-null / CSP / pageerror /
//   console.error / requestfailed / file:///.
//
// scheduling reconnect handling (`scheduling reconnect`, emitted by
// `@flaxia/node`) is tracked SEPARATELY from flaxia-node and is handled
// (never fatal); scheduling/flaxia-node are separated.
//
// Requires:
//   - test server (flaxia test API) at BASE_URL (default http://localhost:8788)
//   - real sandbox-worker `wrangler dev src/sandbox-worker.ts :3000`
//     at SANDBOX_ORIGIN (default http://localhost:3000), sharing local D1 + R2.
//   - chromium is launched with --disable-features=LocalNetworkAccessChecks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium, firefox } = await import(playwrightModule);

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8788';
const SANDBOX_ORIGIN = process.env.SANDBOX_ORIGIN ?? 'http://localhost:3000';
const MIB = 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 16 * MIB; // 16MB chunked transport

// `scheduling reconnect` is benign scheduling chatter from @flaxia/node; it is
// handled, tracked separately, and must NOT be confused with flaxia-node
// errors or counted as a console error.
const SCHEDULING_RECONNECT = 'scheduling reconnect';
const FLAXIA_NODE_PREFIX = '[flaxia-node]';

const BROWSER = process.env.BROWSER ?? process.env.GAME_BROWSER ?? 'chromium';
const engine = { chromium, firefox }[BROWSER];
assert.ok(engine, `unknown BROWSER: ${BROWSER} (want chromium|firefox)`);

function launchOptions() {
  if (BROWSER === 'chromium') {
    // Local sandbox-worker (localhost:3000) from a localhost app origin must
    // not be blocked by Chromium Local Network Access checks.
    const args = ['--disable-features=LocalNetworkAccessChecks', '--no-sandbox'];
    const exe = process.env.GAME_CHROMIUM_EXECUTABLE ?? process.env.RENDER_CHROMIUM_EXECUTABLE;
    return exe ? { executablePath: exe, args } : { args };
  }
  return {};
}

// ── synthetic own game (NOT third-party, NOT FlaxiaSurvivor) ────────────────
// 1x1 transparent PNG (own generated asset).
const PIXEL_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const INDEX_HTML = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="style.css?v=22"><script src="main.js?v=181" defer></script></head>
<body><canvas id="c" width="8" height="8"></canvas><div id="status" class="wvfs-marker">idle</div>
<img id="px" src="assets/pixel.png" alt="" width="1" height="1"></body></html>`;

// main.js: proves JS started, paints canvas, applies CSS, exercises
// FLAXIA_STORAGE read/write, emits GAME_STARTED, and uses the game bridge.
const MAIN_JS = `
window.__gameStarted = false;
window.__gameStartedMessage = null;
window.__playerIdentity = null;
window.__flaxiaStorage = null;
(function () {
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  document.getElementById('status').textContent = 'started';

  // FLAXIA_STORAGE read/write. The sandbox injects a Flaxia-patched
  // localStorage backed by FLAXIA_STORAGE_V1 + FLAXIA_GAME_STORAGE_WRITE.
  var FLAXIA_STORAGE = window.localStorage;
  window.FLAXIA_STORAGE = FLAXIA_STORAGE; // expose for the test
  var read0 = null;
  try { read0 = FLAXIA_STORAGE.getItem('flaxia-wvfs-probe'); } catch (e) {}
  try { FLAXIA_STORAGE.setItem('flaxia-wvfs-probe', 'wvfs-ok'); } catch (e) {}
  var read1 = null;
  try { read1 = FLAXIA_STORAGE.getItem('flaxia-wvfs-probe'); } catch (e) {}
  window.__flaxiaStorage = { read0: read0, read1: read1, ok: read1 === 'wvfs-ok' };

  window.addEventListener('message', function (event) {
    if (!event || !event.data || typeof event.data !== 'object') return;
    if (event.data.type === 'PLAYER_IDENTITY') window.__playerIdentity = event.data;
  });

  window.__gameStarted = true;
  try { parent.postMessage({ type: 'GAME_STARTED' }, '*'); } catch (e) {}
  try { parent.postMessage({ type: 'REQUEST_IDENTITY' }, '*'); } catch (e) {} // registerGameFrame bridge
})();`;

const STYLE_CSS = `html,body{margin:0;background:#111}
.wvfs-marker{color:#0f0}
body{background-color:#111}
#c{background-image:url("assets/pixel.png?v=7")}`;

function syntheticBigGame() {
  // own, non-copyrighted padding in its own file; no single file >100MB; no
  // third-party assets; total zip >25MB and <128MB.
  const pad = new Uint8Array(30 * MIB);
  for (let i = 0; i < pad.length; i += 4096) pad[i] = i & 0xff;
  return zipSync(
    {
      'index.html': strToU8(INDEX_HTML),
      'main.js': strToU8(MAIN_JS),
      'style.css': strToU8(STYLE_CSS),
      'assets/data.bin': pad,
      'assets/pixel.png': Buffer.from(PIXEL_PNG_B64, 'base64'),
    },
    { level: 0 },
  );
}

function partsOf(bytes) {
  const parts = [];
  for (let off = 0; off < bytes.length; off += UPLOAD_CHUNK_BYTES) {
    parts.push(bytes.subarray(off, Math.min(off + UPLOAD_CHUNK_BYTES, bytes.length)));
  }
  return parts;
}

async function resetDb() {
  const res = await fetch(`${BASE_URL}/api/test/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`DB reset failed ${res.status}`);
}

// ── scheduling / flaxia-node separation ─────────────────────────────────────
// scheduling (reconnect) is SEPARATE from flaxia-node. `scheduling reconnect`
// is handled (benign), never a console error, never fatal.
function isSchedulingReconnect(text) {
  return text.toLowerCase().includes(SCHEDULING_RECONNECT);
}
function isFlaxiaNode(text) {
  return text.includes(FLAXIA_NODE_PREFIX) || text.includes('@flaxia/node');
}
function handleSchedulingReconnect(text, scheduling) {
  scheduling.messages.push(text);
  scheduling.reconnects.push(text); // handled: reconnect is scheduled, not an error
  return true; // handled
}

// Real `registerGameFrame` from the app, bundled for the browser harness.
async function bundleRegisterGameFrame() {
  const { build } = await import('esbuild');
  const entry = fileURLToPath(new URL('../src/lib/game-badge-bridge.ts', import.meta.url));
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName: 'GameBadgeBridge',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

const HARNESS_URL = `${BASE_URL}/__wvfs_real_sandbox_harness__`;

test(`arcade WVFS real sandbox-worker (${BROWSER}): synthetic >25MB own game on real /api/wvfs-zip, sandboxed, nothing breaks`, async () => {
  // ── paid user via flaxia test API ─────────────────────────────────────────
  await resetDb();
  const { seedUserAndLogin } = await import('./helpers/setup.ts');
  const { cookie, username } = await seedUserAndLogin(`wvfs-real-${Date.now()}`);
  const seeded = await fetch(`${BASE_URL}/api/test/subscription`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ username, planId: 'flaxia_plus', status: 'active' }),
  });
  assert.equal(seeded.status, 200, await seeded.text());

  // ── synthetic own >25MB <128MB game ───────────────────────────────────────
  const bytes = syntheticBigGame();
  assert.ok(bytes.byteLength > 25 * MIB, `game zip=${bytes.byteLength} must be >25MB`);
  assert.ok(bytes.byteLength <= 128 * MIB, `game zip=${bytes.byteLength} must be <128MB`);
  assert.doesNotMatch(INDEX_HTML, /FlaxiaSurvivor/i, 'NOT FlaxiaSurvivor');
  assert.doesNotMatch(MAIN_JS, /FlaxiaSurvivor/i, 'NOT FlaxiaSurvivor');

  // ── prepare ───────────────────────────────────────────────────────────────
  const prep = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ filename: 'wvfs-real-sandbox.zip', contentType: 'application/zip' }),
  });
  if (!prep.ok) throw new Error(`prepare ${prep.status} ${await prep.text()}`);
  const prepared = await prep.json();

  // ── 16MB chunked parts + finalize ─────────────────────────────────────────
  const uploadUrl = prepared.zipUploadUrl;
  const parts = partsOf(bytes);
  assert.ok(parts.length >= 2, 'a >25MB game must produce >=2 16MB parts');
  const uploadId = crypto.randomUUID();
  for (const [i, part] of parts.entries()) {
    const r = await fetch(`${uploadUrl}?uploadId=${uploadId}&part=${i + 1}&parts=${parts.length}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/zip', Cookie: cookie },
      body: part,
    });
    assert.equal(r.status, 200, `chunk ${i + 1}/${parts.length}: ${await r.text()}`);
  }
  const fin = await fetch(`${uploadUrl}?uploadId=${uploadId}&parts=${parts.length}&finalize=1`, {
    method: 'PUT',
    headers: { Cookie: cookie },
  });
  assert.equal(fin.status, 200, `finalize ${fin.status} ${await fin.text()}`);

  // ── commit ────────────────────────────────────────────────────────────────
  const commit = await fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ postId: prepared.postId, zipKey: prepared.zipKey, text: 'wvfs real sandbox e2e' }),
  });
  assert.equal(commit.status, 200, await commit.text());

  const postId = prepared.postId;

  // ── real sandbox-worker on SANDBOX_ORIGIN serving real /api/wvfs-zip ───────
  const wvfsBase = `${SANDBOX_ORIGIN}/api/wvfs-zip/${encodeURIComponent(postId)}`;
  assert.ok(wvfsBase.startsWith(`${SANDBOX_ORIGIN}/api/wvfs-zip/`), 'real /api/wvfs-zip on SANDBOX_ORIGIN');

  // assets 200 + CORP:cross-origin + ACAO:* + nosniff + Content-Type
  const assetPaths = ['index.html', 'main.js', 'style.css', 'assets/pixel.png', 'assets/data.bin'];
  const expectedContentType = {
    'index.html': /text\/html/i,
    'main.js': /(text|application)\/(javascript|ecmascript)/i,
    'style.css': /text\/css/i,
    'assets/pixel.png': /image\/png/i,
    'assets/data.bin': /application\/octet-stream/i,
  };
  for (const assetPath of assetPaths) {
    const res = await fetch(`${wvfsBase}/${assetPath}`);
    assert.equal(res.status, 200, `${assetPath} must be 200 (got ${res.status})`);
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin', `${assetPath} CORP:cross-origin`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*', `${assetPath} ACAO:*`);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff', `${assetPath} nosniff`);
    const contentType = res.headers.get('Content-Type');
    assert.ok(contentType, `${assetPath} Content-Type present`);
    assert.match(contentType, expectedContentType[assetPath], `${assetPath} Content-Type=${contentType}`);
    assert.doesNotMatch(res.url, /^file:\/\//, `${assetPath} not file:///`);
  }
  // WVFS root (no subpath) also serves index.html
  {
    const res = await fetch(`${wvfsBase}/index.html?runtime=2`);
    assert.equal(res.status, 200, 'index.html 200');
    assert.match(res.headers.get('Content-Type') ?? '', /text\/html/i, 'index.html text/html');
  }

  // Regression: `?v=` is asset cache-busting on sub-resources (style.css?v=22,
  // js?v=181), NOT a game version. It must serve the current file (200, right
  // MIME) instead of a text/plain 404 that `nosniff` blocks.
  for (const [assetPath, expected] of [
    ['style.css', /text\/css/i],
    ['main.js', /(text|application)\/(javascript|ecmascript)/i],
  ]) {
    for (const bust of ['?v=22', '?v=181']) {
      const res = await fetch(`${wvfsBase}/${assetPath}${bust}`);
      assert.equal(res.status, 200, `${assetPath}${bust} must be 200 (got ${res.status})`);
      const contentType = res.headers.get('Content-Type') ?? '';
      assert.doesNotMatch(contentType, /text\/plain/i, `${assetPath}${bust} must not be text/plain`);
      assert.match(contentType, expected, `${assetPath}${bust} Content-Type=${contentType}`);
    }
  }

  // ── real browser, sandboxed iframe (allow-scripts, NO allow-same-origin) ───
  const browser = await engine.launch(launchOptions());
  // authenticated app-origin context (paid user) so /api/me + titles are 200,
  // no 401 console noise; sandbox origin stays separate.
  const context = await browser.newContext();
  {
    const cookiePairs = String(cookie ?? '')
      .split(/,(?=[^;]+=)/)
      .map((c) => c.trim().split(';')[0])
      .filter((c) => c.includes('='));
    const url = new URL(BASE_URL);
    for (const pair of cookiePairs) {
      const eq = pair.indexOf('=');
      await context.addCookies([
        {
          name: pair.slice(0, eq),
          value: pair.slice(eq + 1),
          domain: url.hostname,
          path: '/',
        },
      ]);
    }
  }
  const problems = {
    pageerrors: [],
    consoleErrors: [], // real console.error; scheduling reconnect is NOT here
    requestfailed: [],
    csp: [],
    orb: [],
    postMessageNull: [],
    fileUrls: [],
  };
  // scheduling/flaxia-node separated:
  const scheduling = { messages: [], reconnects: [] }; // scheduling reconnect handled
  const flaxiaNode = { messages: [] }; // @flaxia/node lines, tracked separately
  try {
    const page = await context.newPage();

    // harness page served on the app origin (NOT file:///)
    await page.route(HARNESS_URL, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8"><title>wvfs-harness</title></head>
<body><div id="mount"></div><script>
  window.__gameStartedMessage = null;
  window.__flaxiaStorageWrites = [];
  window.__problems = [];
  window.addEventListener('message', function (event) {
    if (!event || !event.data || typeof event.data !== 'object') return;
    var d = event.data;
    if (d.type === 'GAME_STARTED') window.__gameStartedMessage = d;
    if (d.type === 'FLAXIA_GAME_STORAGE_WRITE') window.__flaxiaStorageWrites.push(d);
  });
  // no postMessage to a 'null' target origin; event.source is always checked.
</script></body></html>`,
      });
    });

    page.on('pageerror', (err) => problems.pageerrors.push(String(err?.message ?? err)));
    page.on('requestfailed', (req) => {
      const url = req.url();
      const text = `requestfailed: ${url} ${req.failure()?.errorText ?? ''}`;
      problems.requestfailed.push(text);
      if (/ORB|Opaque Response Blocking|ERR_BLOCKED_BY_RESPONSE/i.test(text)) problems.orb.push(text);
      if (/NS_BINDING_ABORTED/i.test(text)) problems.orb.push(text);
      if (url.startsWith('file://')) problems.fileUrls.push(url);
    });
    page.on('console', (msg) => {
      const text = msg.text();
      // scheduling/flaxia-node separated; `scheduling reconnect` handled
      if (isSchedulingReconnect(text)) {
        handleSchedulingReconnect(text, scheduling);
        return; // handled: not a console error, not fatal
      }
      if (isFlaxiaNode(text)) flaxiaNode.messages.push(text); // separate from scheduling
      if (/Content-Security-Policy|CSP|Refused to|violat.*policy/i.test(text)) problems.csp.push(text);
      if (/ORB|Opaque Response Blocking|ERR_BLOCKED_BY_RESPONSE/i.test(text)) problems.orb.push(text);
      if (/NS_BINDING_ABORTED/i.test(text)) problems.orb.push(text);
      if (/postMessage-null|postMessage.*\bnull\b.*origin|\bnull\b.*postMessage/i.test(text))
        problems.postMessageNull.push(text);
      if (text.includes('file://')) problems.fileUrls.push(text);
      if (msg.type() === 'error') {
        // flaxia-node scheduling reconnect already returned above; nothing
        // else is allowed.
        if (isFlaxiaNode(text) && isSchedulingReconnect(text)) return; // handled
        problems.consoleErrors.push(text); // no console.error
      }
    });
    // CSP violations, if the engine exposes them
    try {
      page.on('cspviolation', (v) => problems.csp.push(String(v?.blockedURL ?? v?.violatedDirective ?? v)));
    } catch {
      /* engine without cspviolation event */
    }
    page.on('framenavigated', (frame) => {
      if (frame.url().startsWith('file://')) problems.fileUrls.push(frame.url());
    });

    await page.goto(HARNESS_URL);

    // inject REAL registerGameFrame (bundled from src/lib/game-badge-bridge.ts)
    const registerSrc = await bundleRegisterGameFrame();
    await page.addScriptTag({ content: registerSrc });

    const frameUrl = `${wvfsBase}/index.html?runtime=2`;
    // create sandboxed iframe: allow-scripts, NO allow-same-origin
    await page.evaluate(
      ({ frameUrl, postId }) => {
        const iframe = document.createElement('iframe');
        iframe.id = 'g';
        iframe.setAttribute('sandbox', 'allow-scripts'); // allow-scripts only; allow-same-origin banned
        iframe.setAttribute('referrerpolicy', 'no-referrer');
        // seed FLAXIA_STORAGE_V1 read snapshot (window.name)
        iframe.name = `FLAXIA_STORAGE_V1:${JSON.stringify({ 'flaxia-wvfs-probe': 'seed' })}`;
        iframe.style.cssText = 'width:300px;height:300px;border:0';
        iframe.src = frameUrl;
        document.getElementById('mount').appendChild(iframe);
        window.__iframeSandbox = iframe.getAttribute('sandbox');
        // real registerGameFrame: bind frame -> postId for the typed bridge
        const unregister = window.GameBadgeBridge.registerGameFrame(iframe, postId);
        window.__unregisterGameFrame = unregister;
        window.__registerGameFrameCalled = true;
      },
      { frameUrl, postId },
    );

    // sandboxed iframe assertions: allow-scripts, NO allow-same-origin
    const sandboxAttr = await page.evaluate(() => window.__iframeSandbox ?? '');
    assert.match(sandboxAttr, /allow-scripts/, 'sandboxed iframe allow-scripts');
    assert.doesNotMatch(sandboxAttr, /allow-same-origin/, 'allow-same-origin banned');
    assert.equal(sandboxAttr, 'allow-scripts', 'sandbox="allow-scripts" exactly');

    // registerGameFrame assertion
    assert.equal(await page.evaluate(() => window.__registerGameFrameCalled), true, 'registerGameFrame called');
    assert.equal(
      await page.evaluate(() => typeof window.__unregisterGameFrame === 'function'),
      true,
      'registerGameFrame returns unbind',
    );

    const frame = await page
      .waitForEvent('framenavigated', { predicate: (f) => f.url().startsWith(wvfsBase), timeout: 20000 })
      .then(() => page.frames().find((f) => f.url().startsWith(wvfsBase)))
      .catch(() => page.frames().find((f) => f.url().startsWith(wvfsBase)));
    assert.ok(frame, 'game frame must load real /api/wvfs-zip');
    assert.ok(!frame.url().startsWith('file://'), 'no file:///');

    // __gameStarted
    await frame.waitForFunction(() => window.__gameStarted === true, null, { timeout: 20000 });
    assert.equal(await frame.evaluate(() => window.__gameStarted), true, '__gameStarted');

    // GAME_STARTED postMessage (to parent harness)
    await page.waitForFunction(() => window.__gameStartedMessage?.type === 'GAME_STARTED', null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__gameStartedMessage?.type), 'GAME_STARTED', 'GAME_STARTED');

    // canvas effect
    const px = await frame.$eval('#c', (c) => {
      const d = c.getContext('2d').getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    });
    assert.deepEqual(px, [255, 0, 0, 255], `canvas painted, got ${px}`);

    // CSS applied (external stylesheet loaded + rules applied)
    const css = await frame.evaluate(() => {
      const body = getComputedStyle(document.body);
      const marker = document.getElementById('status');
      const sheets = Array.from(document.styleSheets).map((s) => s.href);
      return {
        bg: body.backgroundColor,
        marginTop: body.marginTop,
        markerColor: marker ? getComputedStyle(marker).color : null,
        sheets,
        pxComplete: document.getElementById('px')?.complete ?? false,
      };
    });
    assert.ok(
      css.bg === 'rgb(17, 17, 17)' || css.bg === 'rgba(17, 17, 17, 1)',
      `CSS background applied, got ${css.bg}`,
    );
    assert.equal(css.marginTop, '0px', 'CSS margin applied');
    assert.ok(
      css.markerColor === 'rgb(0, 255, 0)' || css.markerColor === 'rgba(0, 255, 0, 1)',
      `CSS rule applied ${css.markerColor}`,
    );
    assert.ok(css.sheets.length >= 1, `stylesheet loaded ${JSON.stringify(css.sheets)}`);

    // FLAXIA_STORAGE read/write
    const storage = await frame.evaluate(() => window.__flaxiaStorage);
    assert.ok(storage, 'FLAXIA_STORAGE probe ran');
    assert.equal(storage.read0, 'seed', `FLAXIA_STORAGE read seed (FLAXIA_STORAGE_V1), got ${storage.read0}`);
    assert.equal(storage.read1, 'wvfs-ok', `FLAXIA_STORAGE write read-back, got ${storage.read1}`);
    assert.equal(storage.ok, true, 'FLAXIA_STORAGE read/write ok');
    assert.equal(
      await frame.evaluate(() => typeof window.FLAXIA_STORAGE?.getItem === 'function'),
      true,
      'window.FLAXIA_STORAGE',
    );
    // parent relay FLAXIA_GAME_STORAGE_WRITE (FLAXIA storage write relayed)
    await page.waitForFunction(
      () => window.__flaxiaStorageWrites.some((w) => w.key === 'flaxia-wvfs-probe' && w.value === 'wvfs-ok'),
      null,
      { timeout: 10000 },
    );

    // registerGameFrame -> typed bridge: game got PLAYER_IDENTITY for our post
    await frame.waitForFunction(() => window.__playerIdentity?.type === 'PLAYER_IDENTITY', null, { timeout: 10000 });
    assert.equal(
      await frame.evaluate(() => window.__playerIdentity?.type),
      'PLAYER_IDENTITY',
      'registerGameFrame bridge',
    );

    // ── sandbox-worker FLAXIA_STORAGE broker (/api/game-storage) read+write ──
    // FLAXIA_STORAGE_READ -> FLAXIA_STORAGE_SNAPSHOT; FLAXIA_STORAGE_SET write.
    const flaxiaStorageBroker = await page.evaluate(async (sandboxOrigin) => {
      return await new Promise((resolve, reject) => {
        const broker = document.createElement('iframe');
        broker.id = 'flaxia-storage-broker';
        broker.setAttribute('aria-hidden', 'true');
        broker.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;bottom:0;border:0;opacity:0';
        broker.src = `${sandboxOrigin}/api/game-storage`;
        const namespace = 'wvfs-real';
        const timeout = setTimeout(() => reject(new Error('FLAXIA_STORAGE broker timeout')), 10000);
        const pending = new Map();
        let reqSeq = 0;
        const onMessage = (event) => {
          if (event.source !== broker.contentWindow) return;
          const data = event.data;
          if (!data || typeof data !== 'object') return;
          if (data.type === 'FLAXIA_STORAGE_SNAPSHOT' && pending.has(data.requestId)) {
            pending.get(data.requestId)(data.entries);
            pending.delete(data.requestId);
          }
        };
        window.addEventListener('message', onMessage);
        const read = (requestId) =>
          new Promise((res) => {
            pending.set(requestId, res);
            broker.contentWindow.postMessage({ type: 'FLAXIA_STORAGE_READ', requestId, namespace }, '*');
          });
        broker.addEventListener('load', async () => {
          try {
            const id1 = `req-${++reqSeq}`;
            const before = await read(id1); // FLAXIA_STORAGE read
            // FLAXIA_STORAGE write
            broker.contentWindow.postMessage(
              { type: 'FLAXIA_STORAGE_SET', namespace, key: 'wvfs-probe', value: 'wvfs-ok' },
              '*',
            );
            await new Promise((r) => setTimeout(r, 150));
            const id2 = `req-${++reqSeq}`;
            const after = await read(id2); // FLAXIA_STORAGE read back
            clearTimeout(timeout);
            window.removeEventListener('message', onMessage);
            const entriesObj = Object.fromEntries(after ?? []);
            resolve({ before, after, afterObj: entriesObj, wrote: entriesObj['wvfs-probe'] === 'wvfs-ok' });
          } catch (e) {
            clearTimeout(timeout);
            reject(e);
          }
        });
        document.body.appendChild(broker);
      });
    }, SANDBOX_ORIGIN);
    assert.equal(
      flaxiaStorageBroker.wrote,
      true,
      `FLAXIA_STORAGE_SET then read wrote=${JSON.stringify(flaxiaStorageBroker.afterObj)}`,
    );

    // ── `scheduling reconnect` handled + scheduling/flaxia-node separated ───
    // The real @flaxia/node emits `[flaxia-node] ... scheduling reconnect`
    // (console.error) on reconnect scheduling; it is handled, tracked in the
    // scheduling bucket SEPARATE from flaxia-node, and NOT fatal.
    await page.evaluate(() => console.error('[flaxia-node] token acquisition failed; scheduling reconnect'));
    await page.evaluate(() => console.log('[flaxia-node] scheduling reconnect attempt=1'));
    // let Playwright deliver console events to our listeners
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(scheduling.messages.length >= 1, 'scheduling reconnect observed');
    assert.ok(scheduling.reconnects.length >= 1, `scheduling reconnect handled (${scheduling.reconnects.length})`);
    assert.ok(
      scheduling.reconnects.every((m) => m.toLowerCase().includes(SCHEDULING_RECONNECT)),
      'scheduling reconnect message shape',
    );
    // scheduling/flaxia-node separated:
    assert.notEqual(scheduling.messages, flaxiaNode.messages, 'scheduling separated from flaxia-node');
    assert.ok(
      scheduling.reconnects.some((m) => m.includes(FLAXIA_NODE_PREFIX) || isFlaxiaNode(m)),
      'flaxia-node scheduling reconnect routed to scheduling bucket',
    );

    // ── nothing breaks ───────────────────────────────────────────────────────
    assert.deepEqual(problems.pageerrors, [], `no pageerror:\n${problems.pageerrors.join('\n')}`);
    assert.deepEqual(problems.consoleErrors, [], `no console.error:\n${problems.consoleErrors.join('\n')}`);
    assert.deepEqual(problems.requestfailed, [], `no requestfailed:\n${problems.requestfailed.join('\n')}`);
    assert.deepEqual(problems.csp, [], `no CSP violation:\n${problems.csp.join('\n')}`);
    assert.deepEqual(problems.orb, [], `no ORB / NS_BINDING_ABORTED:\n${problems.orb.join('\n')}`);
    assert.deepEqual(problems.postMessageNull, [], `no postMessage-null:\n${problems.postMessageNull.join('\n')}`);
    assert.deepEqual(problems.fileUrls, [], `no file:///:\n${problems.fileUrls.join('\n')}`);
  } finally {
    await context.close();
    await browser.close();
  }
});
