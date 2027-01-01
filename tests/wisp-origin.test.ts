// Wisp Worker CORS helpers: credentialed headers for exact allowlisted origins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { applyCorsHeaders, isAllowedOrigin, preflightHeaders } from '../wisp-worker/src/origin.ts';

const NATIVE_ORIGINS = [
  'https://flaxia.app',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'https://localhost',
  'capacitor://localhost',
] as const;

const PROD_ENV = {
  ENVIRONMENT: 'production',
  WISP_ALLOWED_ORIGINS: NATIVE_ORIGINS.join(','),
};

describe('Wisp Worker CORS headers', () => {
  it('allows credentials only for exact allowlisted origins', () => {
    const env = { ENVIRONMENT: 'production', WISP_ALLOWED_ORIGINS: 'https://flaxia.app' };
    assert.equal(isAllowedOrigin('https://flaxia.app', env), true);
    assert.equal(isAllowedOrigin('https://evil.example', env), false);
    assert.equal(isAllowedOrigin('tauri://localhost', env), false);
    assert.equal(isAllowedOrigin('https://localhost', env), false);

    const headers = new Headers();
    applyCorsHeaders(headers, 'https://flaxia.app');
    assert.equal(headers.get('Access-Control-Allow-Origin'), 'https://flaxia.app');
    assert.equal(headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(headers.get('Vary'), 'Origin');

    const preflight = preflightHeaders('https://flaxia.app');
    assert.equal(preflight.get('Access-Control-Allow-Origin'), 'https://flaxia.app');
    assert.equal(preflight.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(preflight.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  });

  it('allows each configured native app origin in production', () => {
    for (const origin of NATIVE_ORIGINS) {
      assert.equal(isAllowedOrigin(origin, PROD_ENV), true, `expected ${origin} to be allowed`);
    }
    const spaced = {
      ENVIRONMENT: 'production',
      WISP_ALLOWED_ORIGINS: NATIVE_ORIGINS.join(', '),
    };
    for (const origin of NATIVE_ORIGINS) {
      assert.equal(isAllowedOrigin(origin, spaced), true, `expected spaced ${origin} to be allowed`);
    }
  });

  it('rejects unlisted, opaque and malformed origins', () => {
    const rejected = [
      'tauri://evil',
      'capacitor://evil',
      'https://localhost.evil',
      'https://flaxia.app.evil',
      'https://evil.example',
      'null',
      'file:///etc',
      'data:text/plain,x',
      '',
      'tauri://localhost/',
      'tauri://localhost/path',
      'tauri://localhost?x=1',
      'tauri://localhost#frag',
      'https://flaxia.app/',
      'https://flaxia.app/path',
      'https://flaxia.app?x=1',
      'https://flaxia.app#frag',
      'https://user@flaxia.app',
      'https://user:pass@flaxia.app',
      'https://flaxia.app:444',
    ];
    for (const origin of rejected) {
      assert.equal(isAllowedOrigin(origin, PROD_ENV), false, `expected ${origin} to be rejected`);
    }
    assert.equal(isAllowedOrigin(null, PROD_ENV), false);
    assert.equal(isAllowedOrigin(undefined, PROD_ENV), false);
  });

  it('keeps dev localhost allowances limited to http/https', () => {
    for (const environment of ['development', 'test']) {
      const env = { ENVIRONMENT: environment, WISP_ALLOWED_ORIGINS: 'https://flaxia.app' };
      assert.equal(isAllowedOrigin('http://localhost:5173', env), true);
      assert.equal(isAllowedOrigin('https://localhost:5173', env), true);
      assert.equal(isAllowedOrigin('http://127.0.0.1:8787', env), true);
      assert.equal(isAllowedOrigin('http://app.localhost:5173', env), true);
      assert.equal(isAllowedOrigin('https://flaxia.app', env), true);

      assert.equal(isAllowedOrigin('tauri://localhost', env), false);
      assert.equal(isAllowedOrigin('capacitor://localhost', env), false);
      assert.equal(isAllowedOrigin('https://evil.example', env), false);
      assert.equal(isAllowedOrigin('http://localhost.evil', env), false);
    }

    const prod = { ENVIRONMENT: 'production', WISP_ALLOWED_ORIGINS: 'https://flaxia.app' };
    assert.equal(isAllowedOrigin('http://localhost:5173', prod), false);
    assert.equal(isAllowedOrigin('https://localhost:5173', prod), false);
  });

  it('emits credentialed CORS and preflight headers for custom-scheme origins', () => {
    const env = PROD_ENV;
    for (const origin of ['tauri://localhost', 'capacitor://localhost', 'https://localhost']) {
      assert.equal(isAllowedOrigin(origin, env), true);
      const headers = new Headers();
      applyCorsHeaders(headers, origin);
      assert.equal(headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(headers.get('Access-Control-Allow-Credentials'), 'true');
      assert.equal(headers.get('Vary'), 'Origin');

      const preflight = preflightHeaders(origin);
      assert.equal(preflight.get('Access-Control-Allow-Origin'), origin);
      assert.equal(preflight.get('Access-Control-Allow-Credentials'), 'true');
      assert.equal(preflight.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
      assert.equal(preflight.get('Vary'), 'Origin');
    }

    for (const origin of ['tauri://evil', 'capacitor://evil', 'https://localhost.evil']) {
      assert.equal(isAllowedOrigin(origin, env), false);
    }
  });

  it('wires preflight and CORS headers into the unknown-route fallback', () => {
    const entry = readFileSync(new URL('../wisp-worker/src/index.ts', import.meta.url), 'utf8');
    assert.match(entry, /preflightHeaders/);
    assert.match(entry, /applyCorsHeaders/);
    assert.match(entry, /status:\s*204/);
  });
});
