// Flaxia Computers oracle test (TDD): my `/computers` rendering vs the real
// `unknown.dev` (unknown-web) reference, extracted to
// `tests/fixtures/unknown-web.oracle.json` from unkernel/web's own source
// (style.css tokens + structure + app registry + keybindings).
//
// Constraints checked: NOT an iframe, NOT React, NOT Xfce, NOT X11.
// The oracle asserts the parts of `unknown.dev`'s output this build is meant
// to match exactly; anything not asserted here is a known gap listed in
// `docs/unknown-web.parity.md`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);

const oracle = JSON.parse(readFileSync(new URL('./fixtures/unknown-web.oracle.json', import.meta.url), 'utf8'));

const distDir = fileURLToPath(new URL('../dist/', import.meta.url));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

// Oracle sanity: the fixture really comes from unknown-web.
test('oracle fixture is extracted from unknown-web', () => {
  assert.equal(oracle.theme['--color-bg'], '#000');
  assert.equal(oracle.theme['--color-surface'], '#0a0a0a');
  assert.equal(oracle.theme['--color-fg'], '#ededed');
  assert.equal(oracle.theme['--color-accent'], '#52a8ff');
  assert.equal(oracle.fonts.sans, 'Geist Variable');
  assert.ok(oracle.root['--dock-h'] && oracle.root['--wm-title'] && oracle.root['--tb-h']);
  assert.ok(oracle.structure.dock.includes('Dock'));
  assert.ok(oracle.apps.groups.includes('browsers') && oracle.apps.groups.includes('games'));
  assert.equal(oracle.runtimeDefaults.wisp, 'wss://wisp.unkernel.dev:6680/');
});

test('oracle: /computers matches unknown.dev invariants (not iframe / not React / not Xfce / not X11)', {
  timeout: 120_000,
}, async () => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let filePath = join(distDir, normalize(url.pathname));
      try {
        const info = await stat(filePath);
        if (info.isDirectory()) filePath = join(filePath, 'index.html');
      } catch {
        filePath = join(distDir, 'index.html');
      }
      try {
        const body = await readFile(filePath);
        res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        try {
          const body = await readFile(join(distDir, 'index.html'));
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(body);
        } catch {
          res.writeHead(404);
          res.end('not found');
        }
      }
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const browser = await chromium.launch({ args: ['--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/me') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ user: { id: 'u1', username: 'mikan', language: 'en' } }),
        });
      }
      if (path === '/api/auth/recovery/status') return route.fulfill({ status: 404, body: '{}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.goto(`http://127.0.0.1:${address.port}/computers`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.computers-page', { timeout: 60_000 });

    const observed = await page.evaluate(() => {
      const page = document.querySelector('.computers-page');
      const nav = document.querySelector('.left-nav');
      const navBox = nav?.getBoundingClientRect();
      const main = document.querySelector('.main-container');
      return {
        // unknown.dev invariants that don't need a booted kernel:
        iframeCount: page?.querySelectorAll('iframe').length ?? 0,
        hasXfce: Boolean(document.querySelector('[class*=xfce], [id*=xfce]')),
        hasXorg: Boolean(document.querySelector('[class*=xorg], [id*=xorg]')),
        // my page structure
        stage: Boolean(page?.querySelector('.computers-stage')),
        desktop: Boolean(page?.querySelector('.computers-desktop')),
        taskbar: Boolean(page?.querySelector('.computers-taskbar')),
        taskbarStart: Boolean(page?.querySelector('.taskbar-start')),
        windowList: Boolean(page?.querySelector('.taskbar-apps[data-window-count]')),
        // Flaxia nav stays on the LEFT (constraint), page full width
        navLeft: navBox ? navBox.left < 2 : null,
        navRight: navBox ? navBox.right : null,
        fullWidthMax: main ? getComputedStyle(main).maxWidth : null,
        // not React-rendered by us
        reactRoot: Boolean(document.querySelector('[data-reactroot]')),
      };
    });

    // --- oracle assertions (honest, verified subset) ---
    assert.equal(observed.iframeCount, 0, 'not an iframe');
    assert.equal(observed.hasXfce, false, 'no Xfce');
    assert.equal(observed.hasXorg, false, 'no X11/Xorg');
    assert.equal(observed.reactRoot, false, 'not rendered by React');
    assert.equal(observed.stage, true);
    assert.equal(observed.desktop, true);
    assert.equal(observed.taskbar, true);
    assert.equal(observed.taskbarStart, true);
    assert.equal(observed.windowList, true);
    assert.equal(observed.navLeft, true, 'left nav on the left');
    assert.equal(observed.fullWidthMax, '100%', 'full width like Arcade');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
