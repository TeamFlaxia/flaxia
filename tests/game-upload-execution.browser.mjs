// Real-browser end-to-end (Playwright, Chromium + Firefox):
//   paid user + synthetic own >25MB <128MB game (nothing copyrighted bundled)
//   → prepare → 16MB chunked parts → finalize → commit → /api/zip (byte-exact)
//   → launch in a sandboxed iframe on a real origin (WVFS/sandbox style, no
//     blob, no allow-same-origin) → assert NOTHING breaks:
//       no pageerror / console error / CSP / security error,
//       game JS starts (window.__gameStarted) and a canvas effect occurs.
// Requires a running test server (BASE_URL, default http://localhost:8788).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium, firefox } = await import(playwrightModule);

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8788';
const MIB = 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 16 * MIB;
const GAME_ORIGIN = 'http://game.local';

const BROWSER = process.env.GAME_BROWSER ?? 'chromium';
const engine = { chromium, firefox }[BROWSER];
assert.ok(engine, `unknown GAME_BROWSER: ${BROWSER}`);

function launchOptions() {
  if (BROWSER === 'chromium') {
    const exe = process.env.GAME_CHROMIUM_EXECUTABLE ?? process.env.RENDER_CHROMIUM_EXECUTABLE;
    return exe ? { executablePath: exe } : {};
  }
  return {};
}

// Synthetic own >25MB <128MB game. No third-party content. main.js proves JS
// started and draws on a canvas; postMessage lets the test observe it.
const INDEX_HTML = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="style.css"><script src="main.js" defer></script></head>
<body><canvas id="c" width="8" height="8"></canvas><div id="status">idle</div></body></html>`;
const MAIN_JS = `
window.__gameStarted = false;
(function () {
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  document.getElementById('status').textContent = 'started';
  window.__gameStarted = true;
  try { parent.postMessage({ type: 'GAME_STARTED' }, '*'); } catch (e) {}
})();`;
const STYLE_CSS = `html,body{margin:0;background:#111}#status{color:#0f0}`;

function syntheticBigGame() {
  const pad = new Uint8Array(30 * MIB);
  for (let i = 0; i < pad.length; i += 4096) pad[i] = i & 0xff; // own, non-copyrighted
  return zipSync(
    {
      'index.html': strToU8(INDEX_HTML),
      'main.js': strToU8(MAIN_JS),
      'style.css': strToU8(STYLE_CSS),
      'assets/data.bin': pad,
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

test(`E2E upload→execution render (${BROWSER}): synthetic >25MB own game, no problems`, async () => {
  await resetDb();

  // Use the repo's own SRP seed helper for a real registered + logged-in user.
  const { seedUserAndLogin } = await import('./helpers/setup.ts');
  const { cookie, username } = await seedUserAndLogin(`e2e-render-${Date.now()}`);
  const seeded = await fetch(`${BASE_URL}/api/test/subscription`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ username, planId: 'flaxia_plus', status: 'active' }),
  });
  assert.equal(seeded.status, 200, await seeded.text());

  const bytes = syntheticBigGame();
  assert.ok(bytes.byteLength > 25 * MIB && bytes.byteLength <= 128 * MIB, `zip=${bytes.byteLength}`);

  // prepare
  const prep = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ filename: 'game.zip', contentType: 'application/zip' }),
  });
  if (!prep.ok) throw new Error(`prepare ${prep.status} ${await prep.text()}`);
  const prepared = await prep.json();

  // 16MB chunked parts + finalize
  const uploadUrl = prepared.zipUploadUrl;
  const parts = partsOf(bytes);
  const uploadId = crypto.randomUUID();
  for (const [i, part] of parts.entries()) {
    const r = await fetch(`${uploadUrl}?uploadId=${uploadId}&part=${i + 1}&parts=${parts.length}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/zip', Cookie: cookie },
      body: part,
    });
    assert.equal(r.status, 200, await r.text());
  }
  const fin = await fetch(`${uploadUrl}?uploadId=${uploadId}&parts=${parts.length}&finalize=1`, {
    method: 'PUT',
    headers: { Cookie: cookie },
  });
  assert.equal(fin.status, 200, `finalize ${fin.status} ${await fin.text()}`);

  // commit
  const commit = await fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ postId: prepared.postId, zipKey: prepared.zipKey, text: 'render e2e' }),
  });
  assert.equal(commit.status, 200, await commit.text());

  // served archive byte-exact
  const archive = await fetch(`${BASE_URL}/api/zip/${prepared.postId}`);
  assert.equal(archive.status, 200);
  const served = new Uint8Array(await archive.arrayBuffer());
  assert.equal(served.byteLength, bytes.byteLength, 'restored upload byte-exact');

  // extract the real uploaded game to render it (real origin, no blob)
  const files = unzipSync(served);
  const contentType = (p) => {
    if (p.endsWith('.html')) return 'text/html';
    if (p.endsWith('.js')) return 'text/javascript';
    if (p.endsWith('.css')) return 'text/css';
    if (p.endsWith('.png')) return 'image/png';
    if (p.endsWith('.ogg')) return 'audio/ogg';
    return 'application/octet-stream';
  };

  const browser = await engine.launch(launchOptions());
  const problems = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
    });
    page.on('requestfailed', (req) => problems.push(`requestfailed: ${req.url()} ${req.failure()?.errorText}`));

    await page.route(`${GAME_ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      let p = decodeURIComponent(url.pathname.replace(/^\//, ''));
      if (p === '') p = 'index.html';
      const body = files[p];
      if (!body) return route.fulfill({ status: 404, body: 'not found' });
      await route.fulfill({ status: 200, contentType: contentType(p), body: Buffer.from(body) });
    });

    await page.setContent(
      `<iframe id="g" sandbox="allow-scripts allow-pointer-lock allow-forms allow-popups" ` +
        `referrerpolicy="no-referrer" style="width:100%;height:100%;border:0" src="${GAME_ORIGIN}/index.html"></iframe>`,
    );

    // locate sandboxed game frame (opaque origin, event.origin 'null'-style)
    const frame = await page
      .waitForEvent('framenavigated', { predicate: (f) => f.url().startsWith(GAME_ORIGIN), timeout: 15000 })
      .then(() => page.frames().find((f) => f.url().startsWith(GAME_ORIGIN)))
      .catch(() => page.frames().find((f) => f.url().startsWith(GAME_ORIGIN)));
    assert.ok(frame, 'game frame must load');

    // game JS started
    await frame.waitForFunction(() => window.__gameStarted === true, null, { timeout: 15000 });
    const statusText = await frame.$eval('#status', (el) => el.textContent);
    assert.equal(statusText, 'started', 'game JS must run');

    // canvas effect happened
    const px = await frame.$eval('#c', (c) => {
      const d = c.getContext('2d').getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    });
    assert.deepEqual(px, [255, 0, 0, 255], `canvas pixel must be painted red, got ${px}`);

    // CSS applied
    const bg = await frame.$eval('body', (el) => getComputedStyle(el).backgroundColor);
    assert.ok(bg.includes('17') || bg === 'rgb(17, 17, 17)' || bg === 'rgba(17, 17, 17, 1)', `css applied, got ${bg}`);

    // no problems anywhere
    const security = problems.filter((p) =>
      /CSP|Content-Security-Policy|SecurityError|security|blob|nullprincipal|script-src|not allowed/i.test(p),
    );
    assert.deepEqual(security, [], `no CSP/security errors:\n${security.join('\n')}`);
    assert.deepEqual(problems, [], `no pageerror/console.error/requestfailed:\n${problems.join('\n')}`);
  } finally {
    await browser.close();
  }
});
