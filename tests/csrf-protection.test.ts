// CSRF protection for state-changing requests. Non-safe methods require an
// `Origin` header that is either allowlisted or matches the request base
// origin; a missing/blank/`null` Origin must NOT silently pass. Safe methods
// (GET/HEAD/OPTIONS) are exempt. See functions/api/helpers.ts.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.')
      ) {
        return nextResolve(`${specifier.replace(/\.js$/, '')}.ts`, context);
      }
      throw error;
    }
  },
});

const { csrfProtection } = await import('../functions/api/helpers.ts');

function makeApp() {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.use('/*', csrfProtection);
  app.post('/api/x', (c) => c.json({ ok: true }));
  app.get('/api/x', (c) => c.json({ ok: true }));
  app.on('HEAD', '/api/x', (c) => c.body(null));
  app.on('OPTIONS', '/api/x', (c) => c.body(null));
  return app;
}

const ENV = { BASE_URL: 'https://flaxia.app' } as unknown as Bindings;

test('safe methods do not require Origin', async () => {
  const app = makeApp();
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    const res = await app.request('/api/x', { method }, ENV);
    assert.ok(res.status < 400, `${method} must not require Origin (got ${res.status})`);
  }
});

test('state-changing request without Origin is rejected', async () => {
  const app = makeApp();
  const res = await app.request('/api/x', { method: 'POST' }, ENV);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'CSRF validation failed' });
});

test('blank Origin is rejected', async () => {
  const app = makeApp();
  const res = await app.request('/api/x', { method: 'POST', headers: { Origin: '' } }, ENV);
  assert.equal(res.status, 403);
});

test('Origin: null is rejected', async () => {
  const app = makeApp();
  const res = await app.request('/api/x', { method: 'POST', headers: { Origin: 'null' } }, ENV);
  assert.equal(res.status, 403);
});

test('non-allowlisted Origin is rejected', async () => {
  const app = makeApp();
  const res = await app.request('/api/x', { method: 'POST', headers: { Origin: 'https://attacker.example' } }, ENV);
  assert.equal(res.status, 403);
});

test('allowlisted Origin is accepted', async () => {
  const app = makeApp();
  for (const origin of ['https://flaxia.app', 'http://localhost:8787', 'https://localhost', 'tauri://localhost']) {
    const res = await app.request('/api/x', { method: 'POST', headers: { Origin: origin } }, ENV);
    assert.equal(res.status, 200, `origin ${origin} must be allowlisted`);
  }
});

test('Origin matching the request base origin is accepted', async () => {
  const app = makeApp();
  const res = await app.request('/api/x', { method: 'POST', headers: { Origin: 'https://api.example' } }, {
    BASE_URL: 'https://api.example',
  } as unknown as Bindings);
  assert.equal(res.status, 200);
});
