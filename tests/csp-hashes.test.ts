// SvelteKit owns the page CSP: `csp.mode = 'hash'` emits a hash for every
// inline script, so the same policy works for SSR and the static native build.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { appHtmlInlineScriptHashes } from '../scripts/app-html-hashes.mjs';

test('SvelteKit CSP is hash-based and covers app.html inline scripts', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(config, /csp:\s*\{[\s\S]*?mode:\s*'hash'/, 'hash mode works for SSR and prerender');
  assert.ok(config.includes('appHtmlInlineScriptHashes()'), 'app.html scripts must be hashed');
  assert.ok(config.includes('inlineScriptHash(ADSENSE_INLINE_BOOTSTRAP)'));
  assert.ok(config.includes('inlineScriptHash(FLASH_PLAYER_BOOTSTRAP)'));

  const hashes = appHtmlInlineScriptHashes(new URL('../src/app.html', import.meta.url).pathname);
  assert.ok(hashes.length > 0, 'app.html should keep the theme boot script');
  for (const hash of hashes) assert.match(hash, /^'sha256-[A-Za-z0-9+/]+=*'$/);
});

test('SvelteKit CSP allows Google Fonts and jsDelivr font assets', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const cspStart = config.indexOf('csp: {');
  assert.ok(cspStart !== -1, 'csp block must exist');
  // Only inspect the sveltekit({ csp: ... }) section so other policies in the
  // config cannot accidentally satisfy this check.
  const csp = config.slice(cspStart, config.indexOf('docsManifestPlugin()', cspStart));
  const fontSrc = csp.match(/['"]font-src['"]\s*:\s*\[([^\]]*)\]/);
  assert.ok(fontSrc, "csp.directives must declare 'font-src'");
  const sources = [...fontSrc[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  for (const source of ['self', 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com', 'blob:']) {
    assert.ok(sources.includes(source), `font-src must allow ${source}`);
  }
});

test('SvelteKit CSP keeps the worker, blob and wasm allowances', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const cspStart = config.indexOf('csp: {');
  assert.ok(cspStart !== -1, 'csp block must exist');
  const csp = config.slice(cspStart, config.indexOf('docsManifestPlugin()', cspStart));
  const directive = (name: string): string => {
    const match = csp.match(new RegExp(`['"]${name}['"]\\s*:\\s*\\[([\\s\\S]*?)\\]`));
    assert.ok(match, `csp.directives must declare '${name}'`);
    return match[1];
  };

  // unkernel inlines its kernel, CPU and WASI workers as blob: URLs; the
  // workers inherit this policy, so blob: must stay in both directives.
  assert.match(directive('worker-src'), /'self'/);
  assert.match(directive('worker-src'), /'blob:'/);
  assert.match(directive('script-src'), /'blob:'/);
  // The in-browser runtime and the GL/Vulkan renderers compile wasm.
  assert.match(directive('script-src'), /'wasm-unsafe-eval'/);
  // No JS eval is needed; do not trade the report-only noise for this.
  assert.doesNotMatch(directive('script-src'), /'unsafe-eval'|'unsafe-inline'/);

  // connect-src keeps 'self' plus https:/wss: for the runtime network (wss)
  // and the Crowd orchestrator (https + wss).
  assert.match(directive('connect-src'), /'self'/);
  assert.match(directive('connect-src'), /'https:'/);
  assert.match(directive('connect-src'), /'wss:'/);
});

test('SvelteKit CSP frame-src allows the safe YouTube nocookie embed', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const cspStart = config.indexOf('csp: {');
  assert.ok(cspStart !== -1, 'csp block must exist');
  const csp = config.slice(cspStart, config.indexOf('docsManifestPlugin()', cspStart));
  const frameSrc = csp.match(/['"]frame-src['"]\s*:\s*\[([\s\S]*?)\]/);
  assert.ok(frameSrc, "csp.directives must declare 'frame-src'");
  assert.match(frameSrc[1], /'https:\/\/www\.youtube-nocookie\.com'/);
  assert.match(frameSrc[1], /'https:\/\/www\.youtube\.com'/);
});

test('the static _headers file does not shadow the SvelteKit CSP', async () => {
  const headers = await readFile(new URL('../_headers', import.meta.url), 'utf8');
  // Only hash-free static HTML assets may have a path-scoped static CSP; a
  // site-wide one would intersect with the per-request hash policy.
  const siteWide = headers.match(/^\/\*\n(?:[ \t]+[^\n]*\n)+/m)?.[0] ?? '';
  assert.doesNotMatch(siteWide, /Content-Security-Policy:/, 'no site-wide static CSP');
  const scoped = [...headers.matchAll(/^(\/\S+)\n\s+Content-Security-Policy:/gm)].map((m) => m[1]);
  assert.ok(scoped.includes('/sandbox/*') && scoped.includes('/404.html'));
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /Strict-Transport-Security/);
});

test('app.html inline scripts do not depend on a prerender-unsafe nonce', async () => {
  const html = await readFile(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /%sveltekit\.nonce%/, 'nonce placeholders break adapter-static fallbacks');
});
