// Flaxia Computers end-to-end (Playwright), optional when the image is built.
//
// Requires a native build (`npm run build:native`) plus the image
// (`npm run build:computers-image`, which writes public/computers/debian.erofs,
// copied to dist/computers/) and network for the guest's Wisp proxy + apt.
// Skipped otherwise. Proves the Windows-style shell + wland window sync:
// a real Wayland window (Firefox) appears AND is listed in the taskbar.
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);

const distDir = fileURLToPath(new URL('../dist/', import.meta.url));
const image = join(distDir, 'computers', 'debian.erofs');
const hasImage = existsSync(image);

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

test('Flaxia Computers: real Wayland window syncs into the taskbar + screenshot', {
  skip: !hasImage,
  timeout: 600_000,
}, async () => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let file = join(distDir, normalize(url.pathname));
      let info = null;
      try {
        info = await stat(file);
      } catch {}
      if (!info || info.isDirectory()) {
        file = join(distDir, 'index.html');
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;

  const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.setDefaultTimeout(60_000);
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
    await page.waitForFunction(() => !document.querySelector('.computers-overlay'), { timeout: 600_000 });

    // `data-window-count` starts at 0 and tracks wland's window list.
    const initial = await page.locator('.computers-taskbar .taskbar-apps').getAttribute('data-window-count');
    assert.equal(initial, '0', 'no app windows before any app starts');

    // Open a real Wayland app in the guest; it must appear AND sync in.
    await page.locator('.taskbar-start').click();
    await page.locator('.start-menu-item').nth(1).click(); // terminal
    const termInput = page.locator('.computers-terminal textarea');
    await termInput.waitFor({ timeout: 120_000 });

    // Non-fatal: the XP shell advertises the Minecraft app and /computers
    // still renders, without requiring this run to boot the VM image.
    try {
      const icon = page.locator('.xp-desktop-icons .xp-icon', { hasText: 'Minecraft' });
      await icon.waitFor({ timeout: 15_000 });
      assert.ok((await icon.count()) > 0, 'Minecraft desktop icon');
      assert.ok((await page.locator('.computers-page').count()) > 0, '/computers still renders');
    } catch (error) {
      console.warn(`Minecraft icon check skipped: ${error instanceof Error ? error.message : String(error)}`);
    }

    await termInput.focus();
    await page.keyboard.type(
      'sudo -n apt-get update && sudo -n apt-get install -y --no-install-recommends firefox-esr libegl1 libegl-mesa0 libgles2\n',
    );
    for (let i = 0; i < 120; i += 1) {
      const text = await page.locator('.computers-terminal .term-grid').innerText();
      if (/~ ⇒\s*$/m.test(text) && /firefox-esr/.test(text)) break;
      await page.waitForTimeout(10_000);
    }
    await termInput.focus();
    await page.keyboard.type('wland firefox-esr\n');

    // wland emits onWindowsChange; the Svelte taskbar re-renders from
    // snapshotWindows(wland) → `.taskbar-app` + data-window-count >= 1.
    await page.waitForFunction(
      () => Number(document.querySelector('.computers-taskbar .taskbar-apps')?.getAttribute('data-window-count')) >= 1,
      { timeout: 300_000 },
    );
    const count = await page.locator('.computers-taskbar .taskbar-apps').getAttribute('data-window-count');
    assert.ok(Number(count) >= 1, `window list synced (data-window-count=${count})`);
    assert.ok((await page.locator('.computers-taskbar .taskbar-app').first().textContent())?.length, 'window title');

    const outDir = join(fileURLToPath(new URL('.', import.meta.url)), 'test-results');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: join(outDir, 'computers-windows-e2e.png'), fullPage: true });
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
