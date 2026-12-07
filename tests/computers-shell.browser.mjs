// Flaxia Computers shell screenshots (Playwright), optional when the image
// is built: the XP shell around a real booted guest, the launcher and the
// Settings app, saved to docs/screenshots/ for the PR.
//
// Requires a native build (`npm run build:native`) plus the image
// (`npm run build:computers-image`), and a Playwright install
// (PLAYWRIGHT_MODULE when it is not a dependency here). Boots the real VM;
// no package installs.
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);

const distDir = fileURLToPath(new URL('../dist/', import.meta.url));
const image = join(distDir, 'computers', 'debian.erofs');
const hasImage = existsSync(image);
const outDir = fileURLToPath(new URL('../docs/screenshots/', import.meta.url));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.erofs': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function serve(root) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let file = join(root, normalize(url.pathname));
      let info = null;
      try {
        info = await stat(file);
      } catch {}
      if (!info || info.isDirectory()) {
        file = join(root, 'index.html');
        info = await stat(file);
      }
      const headers = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' };
      if (url.pathname === '/computers' || url.pathname.startsWith('/computers/')) {
        headers['cross-origin-opener-policy'] = 'same-origin';
        headers['cross-origin-embedder-policy'] = 'require-corp';
        headers['cross-origin-resource-policy'] = 'same-origin';
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        const total = info.size;
        let start = m?.[1] ? Number(m[1]) : 0;
        let end = m?.[2] ? Number(m[2]) : total - 1;
        if (m?.[1] === '' && m?.[2]) {
          start = total - Number(m[2]);
          end = total - 1;
        }
        end = Math.min(end, total - 1);
        res.writeHead(206, {
          ...headers,
          'content-range': `bytes ${start}-${end}/${total}`,
          'content-length': end - start + 1,
        });
        createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { ...headers, 'content-length': info.size });
      createReadStream(file).pipe(res);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
}

test('Flaxia Computers shell screenshots', { skip: !hasImage, timeout: 900_000 }, async () => {
  await mkdir(outDir, { recursive: true });
  const server = serve(distDir);
  // A fixed port: unkernel's apt mirror allows a known set of Origins, and
  // the page's Origin is this server's (a random port would be refused).
  const port = Number(process.env.COMPUTERS_TEST_PORT ?? 8788);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://localhost:${address.port}`;

  const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(60_000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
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

    await page.goto(`${origin}/computers`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.computers-page', { timeout: 60_000 });
    // The guest is up (the Start button enables when the desktop attached).
    await page.waitForFunction(
      () => {
        const b = document.querySelector('.taskbar-start');
        return !!b && !b.hasAttribute('disabled');
      },
      null,
      { timeout: 600_000 },
    );

    // A terminal, as on the first run.
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item', { hasText: 'Terminal' }).first().click();
    await page.locator('.computers-terminal textarea').waitFor({ timeout: 120_000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(outDir, 'computers-shell-desktop.png'), fullPage: true });

    // The launcher (unkernel's app grid in XP clothes).
    await page.locator('.taskbar-launcher').click();
    await page.locator('.launcher-overlay').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(outDir, 'computers-shell-launcher.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // Settings, from its pinned tile.
    await page.locator('.taskbar-pin[title="Settings"]').click();
    await page.locator('[data-page-window="settings"]').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(outDir, 'computers-shell-settings.png'), fullPage: true });

    // apt end to end: the routed deb.debian.org host, a real install, and the
    // binary on the guest. APT_RESULT appears only once the command has run
    // (the echoed command has APT_RESULT_$?, not APT_RESULT_0).
    await page.locator('.taskbar-app', { hasText: 'Terminal' }).first().click();
    const term = page.locator('.computers-terminal textarea');
    await term.focus();
    await page.keyboard.type(
      'sudo -n apt-get update >/tmp/xp-apt.log 2>&1; u=$?; sudo -n apt-get install -y --no-install-recommends htop >>/tmp/xp-apt.log 2>&1; i=$?; echo "APT_RESULT_${u}_${i}_$(command -v htop)"\n',
    );
    const aptOk = await page
      .waitForFunction(
        () => /APT_RESULT_0_0_\S+/.test(document.querySelector('.computers-terminal .term-grid')?.textContent ?? ''),
        null,
        { timeout: 600_000, polling: 1000 },
      )
      .then(() => true)
      .catch(() => false);
    if (!aptOk) {
      await page.keyboard.type('echo APT_LOG_START; tail -20 /tmp/xp-apt.log; echo APT_LOG_END\n');
      await page.waitForTimeout(3000);
      const log = await page.locator('.computers-terminal .term-grid').innerText();
      throw new Error(`apt failed in the guest:\n${log.slice(-4000)}`);
    }

    // A ported catalog app, launched from the launcher: htop draws in a
    // terminal. (Its group is a folder, so the search path is folder → app.)
    await page.locator('.taskbar-launcher').click();
    await page.locator('#launcher-folder-linux').click();
    await page.locator('#launcher-app-htop').click();
    await page.waitForFunction(
      () => /Tasks:/.test(document.querySelector('.computers-terminal .term-grid')?.textContent ?? ''),
      null,
      { timeout: 180_000, polling: 500 },
    );
    await page.keyboard.press('q');

    // A Wayland app: foot installs (a small apt package) and opens a real
    // guest window, which the taskbar lists. Then its tile menu closes it.
    const beforeFoot = Number(await page.locator('.taskbar-apps').getAttribute('data-window-count'));
    await page.locator('.taskbar-launcher').click();
    await page.locator('#launcher-folder-gl').click();
    await page.locator('#launcher-app-foot').click();
    await page.waitForFunction(
      (n) => Number(document.querySelector('.taskbar-apps')?.getAttribute('data-window-count')) > n,
      beforeFoot,
      { timeout: 300_000, polling: 1000 },
    );
    const footTile = page.locator('.taskbar-app', { hasText: 'foot' }).first();
    try {
      await footTile.waitFor({ timeout: 30_000 });
    } catch (error) {
      console.error('taskbar items:', await page.locator('.taskbar-app').allInnerTexts());
      console.error('terminal:', (await page.locator('.computers-terminal .term-grid').innerText()).slice(-2000));
      throw error;
    }
    await footTile.click({ button: 'right' });
    await page.locator('[role="menuitem"]', { hasText: 'Close Window' }).click();

    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
