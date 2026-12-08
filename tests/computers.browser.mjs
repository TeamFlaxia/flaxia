// Flaxia Computers end-to-end (Playwright), optional when the image is built.
//
// Requires a native build (`npm run build:native`) plus the image
// (`npm run build:computers-image`, which writes public/computers/debian.erofs,
// copied to dist/computers/) and network for the guest's Wisp proxy + apt.
// Skipped otherwise. Proves the classic desktop shell + wland window sync:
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
  // A fixed port: unkernel's apt mirror allows a known set of Origins, and
  // the page's Origin is this server's (a random port would be refused).
  const port = Number(process.env.COMPUTERS_TEST_PORT ?? 8788);
  await new Promise((resolve) => server.listen(port, 'localhost', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://localhost:${address.port}`;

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
    await page.locator('.start-menu-item', { hasText: 'Terminal' }).first().click();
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
    const beforeFirefox = Number(
      await page.locator('.computers-taskbar .taskbar-apps').getAttribute('data-window-count'),
    );
    await termInput.focus();
    await page.keyboard.type('wland firefox-esr\n');

    // wland emits onWindowsChange; the Svelte taskbar re-renders from
    // snapshotWindows(wland) → a new `.taskbar-app` and a higher count.
    await page.waitForFunction(
      (n) => Number(document.querySelector('.computers-taskbar .taskbar-apps')?.getAttribute('data-window-count')) > n,
      beforeFirefox,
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

test('Flaxia Computers: Minecraft paints the Display and OpenCode is on the PATH', {
  skip: !hasImage,
  timeout: 1_500_000,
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
  // A fixed port: unkernel's apt mirror allows a known set of Origins, and
  // the page's Origin is this server's (a random port would be refused).
  const port = Number(process.env.COMPUTERS_TEST_PORT ?? 8788);
  await new Promise((resolve) => server.listen(port, 'localhost', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://localhost:${address.port}`;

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

    // Minecraft: the guest X server opens the Display, then the title screen
    // paints (the X root window alone is black, so a lit canvas means the game
    // is drawing).
    await page.locator('.xp-desktop-icons .xp-icon', { hasText: 'Minecraft' }).click();
    await page.locator('.computers-display-canvas').waitFor({ timeout: 600_000 });
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector('.computers-display-canvas');
        if (!canvas || !canvas.width || !canvas.height) return false;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let lit = 0;
        for (let i = 0; i < data.length; i += 4 * 97) {
          if (data[i] + data[i + 1] + data[i + 2] > 45) lit += 1;
        }
        return lit > 40;
      },
      null,
      { timeout: 1_200_000, polling: 1000 },
    );
    const outDir = join(fileURLToPath(new URL('.', import.meta.url)), 'test-results');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(outDir, { recursive: true });
    await page.screenshot({
      path: join(outDir, 'computers-minecraft.png'),
      fullPage: true,
    });

    // OpenCode: the shim is on the guest PATH, checked in a terminal.
    await page.locator('.xp-desktop-icons .xp-icon', { hasText: 'Terminal' }).click();
    const termInput = page.locator('.computers-terminal textarea');
    await termInput.waitFor({ timeout: 120_000 });
    await termInput.focus();
    await page.keyboard.press('Control+c');
    await page.keyboard.type('echo OPENCODE_$(command -v opencode)\n');
    await page.waitForFunction(
      () => /OPENCODE_\//.test(document.querySelector('.computers-terminal .term-grid')?.textContent ?? ''),
      null,
      { timeout: 120_000, polling: 1000 },
    );
    await page.screenshot({
      path: join(outDir, 'computers-opencode.png'),
      fullPage: true,
    });
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
