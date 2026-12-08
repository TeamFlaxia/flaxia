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

    // At a phone's width Flaxia's own bottom nav would show: the XP taskbar
    // replaces it on /computers.
    await page.waitForSelector('.bottom-nav', { state: 'attached', timeout: 30_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    const bottomNav = await page.evaluate(() => {
      const nav = document.querySelector('.bottom-nav');
      return nav ? getComputedStyle(nav).display : null;
    });
    assert.equal(bottomNav, 'none', 'no mobile bottom nav over the XP desktop');
    await page.setViewportSize({ width: 1440, height: 960 });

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

    // The taskbar is XP-sized, not XP.css's default 75px buttons: icon-sized
    // tray buttons and quick-launch tiles, and one wide window button.
    const sizes = await page.evaluate(() => ({
      tray: [...document.querySelectorAll('.tray-btn')].map((e) => e.getBoundingClientRect().width),
      tiles: [...document.querySelectorAll('.taskbar-pin')].map((e) => e.getBoundingClientRect().width),
      windows: [...document.querySelectorAll('.taskbar-app')].map((e) => e.getBoundingClientRect().width),
    }));
    assert.ok(
      sizes.tray.length > 0 && sizes.tray.every((w) => w > 0 && w <= 30),
      `tray buttons are icon-sized: ${sizes.tray}`,
    );
    assert.ok(
      sizes.tiles.length > 0 && sizes.tiles.every((w) => w > 0 && w <= 36),
      `quick-launch tiles are icon-sized: ${sizes.tiles}`,
    );
    assert.ok(
      sizes.windows.length > 0 && sizes.windows.every((w) => w >= 100 && w <= 180),
      `window buttons are taskbar-sized: ${sizes.windows}`,
    );
    // One menu entry point: the Start button (no separate Apps tile).
    assert.equal(await page.locator('.taskbar-launcher').count(), 0, 'the Start button is the only menu entry');

    await page.screenshot({ path: join(outDir, 'computers-shell-desktop.png'), fullPage: true });

    // All Programs: the whole app catalog from the Start menu.
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item', { hasText: 'All Programs' }).click();
    await page.locator('.xp-programs-list').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(outDir, 'computers-shell-programs.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // Settings, from its pinned tile.
    await page.locator('.taskbar-pin[title="Settings"]').click();
    await page.locator('[data-page-window="settings"]').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    // XP's light palette, never dark text on a dark background.
    const theme = await page.evaluate(() => {
      const panel = getComputedStyle(document.querySelector('.settings-panel'));
      const rail = getComputedStyle(document.querySelector('.settings-rail'));
      return {
        scheme: panel.colorScheme,
        panelBg: panel.backgroundColor,
        panelColor: panel.color,
        railBg: rail.backgroundImage,
      };
    });
    assert.match(theme.scheme, /light/, `settings uses the light scheme: ${theme.scheme}`);
    assert.equal(theme.panelBg, 'rgb(255, 255, 255)', 'the settings panel is XP white');
    assert.equal(theme.panelColor, 'rgb(0, 0, 0)', 'black text on it');
    assert.match(theme.railBg, /linear-gradient/, 'the rail is the XP blue task pane');
    await page.screenshot({ path: join(outDir, 'computers-shell-settings.png'), fullPage: true });

    // Task Manager: the XP window, its Applications list and the guest's
    // process table.
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item', { hasText: 'Task Manager' }).click();
    await page.locator('[data-page-window="taskmanager"]').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(outDir, 'computers-shell-task-manager.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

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

    // A ported catalog app, launched from All Programs: htop draws in a
    // terminal.
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item', { hasText: 'All Programs' }).click();
    await page.locator('.xp-programs-list .start-menu-item', { hasText: 'htop' }).first().click();
    await page.waitForFunction(
      () => /Tasks:/.test(document.querySelector('.computers-terminal .term-grid')?.textContent ?? ''),
      null,
      { timeout: 180_000, polling: 500 },
    );
    await page.keyboard.press('q');

    // A Wayland app: foot installs (a small apt package) and opens a real
    // guest window, which the taskbar lists. Then its tile menu closes it.
    const beforeFoot = Number(await page.locator('.taskbar-apps').getAttribute('data-window-count'));
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item', { hasText: 'All Programs' }).click();
    await page.locator('.xp-programs-list .start-menu-item', { hasText: 'foot' }).first().click();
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

    // Power off is a policy: the desktop goes and Flaxia's home comes back.
    await page.locator('.tray-btn[title="Power"]').click();
    await page.waitForURL('**/home', { timeout: 60_000 });

    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
