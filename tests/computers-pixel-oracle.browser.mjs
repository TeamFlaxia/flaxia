// Pixel-screenshot-diff oracle (TDD): my `/computers` rendering vs a real
// `unknown-web` (unknown.dev) reference screenshot captured from the locally
// built reference app (tests/fixtures/unknown-web.reference.png, 1600x1000).
//
// Constraints kept: not iframe, no React, no Xfce, no X11; Flaxia left nav;
// my `/computers` renders inside a Flaxia page. It is NOT a borderless
// `unknown-web` `#app`, so a strict pixel match cannot be green unless my
// shell becomes a full pixel-faithful Svelte port; see
// docs/unknown-web.parity.md. This test MEASURES the real pixel distance
// (pngjs; no pixelmatch needed) and prints it; the assertion documents the
// intended bound.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);

const W = 1600;
const H = 1000;
const distDir = fileURLToPath(new URL('../dist/', import.meta.url));
const referencePng = readFileSync(new URL('./fixtures/unknown-web.reference.png', import.meta.url));

function pixelDiffRatio(a, b, width = W, height = H) {
  const pa = PNG.sync.read(a);
  const pb = PNG.sync.read(b);
  // resample both onto a fixed grid so sizes needn't match
  const sample = (png, x, y) => {
    const px = Math.min(png.width - 1, Math.floor((x / width) * png.width));
    const py = Math.min(png.height - 1, Math.floor((y / height) * png.height));
    const i = (py * png.width + px) * 4;
    return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
  };
  let differing = 0;
  const total = width * height;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const A = sample(pa, x, y);
      const B = sample(pb, x, y);
      const d = Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]);
      if (d > 24) differing += 1;
    }
  }
  const cells = (total / 4) | 0;
  return { ratio: differing / cells, differing };
}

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

test(
  'pixel oracle: /computers vs live unknown-web reference (measured; strict parity is the goal, not yet green)',
  { timeout: 120_000 },
  async () => {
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
      const page = await browser.newPage({ viewport: { width: W, height: H } });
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
      await page.waitForTimeout(2500);
      const mine = await page.screenshot();

      const { ratio, differing } = pixelDiffRatio(mine, referencePng);
      // Printed so the number is in CI output regardless of pass/fail.
      console.log(`[pixel-oracle] measured diff ratio=${ratio.toFixed(4)} (${differing} differing cells of ${(W * H) / 4})`);

      // Goal threshold. NOT yet met; see docs/unknown-web.parity.md. Keeping
      // it as an explicit assertion documents the target and stays honest.
      assert.ok(ratio <= 0.02, `pixel diff ${ratio.toFixed(4)} > 0.02 (not yet pixel-perfect)`);
    } finally {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
