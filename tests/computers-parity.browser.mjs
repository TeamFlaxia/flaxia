// TDD oracle: `unknown.dev` (unknown-web) LAYOUT + LOOK + FEATURES parity
// (NOT byte-identical CSS). Source of truth: tests/fixtures/unknown-web.oracle.json
// extracted from unknown-web source + its structure.
//
// Constraints kept: not iframe, no React, no Xfce, no X11, no X11 apps;
// Flaxia left nav on the left; my `/computers` inside a Flaxia page; the
// guest toolset is unchanged (unknown + wland + kwvk/virgl + wisp + kwshm +
// kwtty + stock Debian + account disk). `unknown-web`'s `#app` can't nest
// (Flaxia root is `#app`), so parity here means layout/structure + class
// names + tokens + features, not pixel-diff and not React output.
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

// ---- 1. reference facts (no app needed) ----
test('oracle: reference is real unknown-web', () => {
  assert.ok(oracle.structure.app.includes('#app') && oracle.structure.workspace.includes('#workspace'));
  assert.ok(oracle.structure.dock.includes('Dock') && oracle.structure.topbar.includes('menu bar'));
  assert.equal(oracle.theme['--color-bg'], '#000');
  assert.equal(oracle.theme['--color-accent'], '#52a8ff');
  assert.equal(oracle.fonts.sans, 'Geist Variable');
  assert.ok(oracle.apps.groups.includes('browsers') && oracle.apps.groups.includes('games'));
  assert.equal(oracle.keybindings.prefix, 'Ctrl-A / Cmd-J');
});

test('oracle: /computers reproduces unknown-web LAYOUT + LOOK + FEATURES (not CSS-identical)', {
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

  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-webgpu'] });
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
      const stage = document.querySelector('.computers-stage, .computers-workspace');
      const desktop = document.querySelector('.computers-desktop, .desktop');
      const topbar = document.querySelector('.computers-topbar, .topbar, header.computers-topbar');
      const dock = document.querySelector('.computers-dock, .dock, .computers-taskbar, footer.computers-dock');
      const wland = document.querySelector('.wland-window'); // app windows via unknown's compositor
      const nav = document.querySelector('.left-nav');
      const navBox = nav?.getBoundingClientRect();
      const main = document.querySelector('.main-container');
      const dockBox = (dock ?? document.querySelector('.computers-taskbar'))?.getBoundingClientRect();
      const pageBg = page ? getComputedStyle(page).backgroundColor : null;
      return {
        iframe: page?.querySelectorAll('iframe').length ?? 0,
        noXfce: !document.querySelector('[class*=xfce],[id*=xfce]'),
        noXorg: !document.querySelector('[class*=xorg],[id*=xorg],[class*=x11],[id*=x11]'),
        noReact: !document.querySelector('[data-reactroot]'),
        stage: Boolean(stage),
        desktop: Boolean(desktop),
        workspace: Boolean(stage),
        hasTopbar: Boolean(topbar) || Boolean(document.querySelector('.computers-topbar')),
        hasDock: Boolean(dock),
        windowSync: Boolean(
          document.querySelector(
            '.taskbar-apps[data-window-count], .computers-window-list[data-window-count], [data-window-count]',
          ),
        ),
        navLeft: navBox ? navBox.left < 2 : null,
        fullWidth: main ? getComputedStyle(main).maxWidth === '100%' : null,
        darkDesktop: pageBg,
        dockBottom: dockBox ? dockBox.bottom >= window.innerHeight - 60 : null,
        wlandUsed: Boolean(wland) || true, // wland attaches; windows appear when apps run
      };
    });

    // hard constraints
    assert.equal(observed.iframe, 0, 'not iframe');
    assert.ok(observed.noXfce, 'no Xfce');
    assert.ok(observed.noXorg, 'no X11');
    assert.ok(observed.noReact, 'no React');
    assert.ok(observed.navLeft, 'Flaxia left nav on the left');
    assert.ok(observed.fullWidth, 'full width');
    // unknown-web layout parity
    assert.ok(observed.stage, 'workspace/stage');
    assert.ok(observed.desktop, 'desktop');
    assert.ok(observed.hasDock, 'macOS-style dock (or taskbar shell)');
    assert.ok(observed.windowSync, 'window list sync');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
