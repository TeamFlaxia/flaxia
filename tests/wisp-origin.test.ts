// Wisp Worker CORS helpers: credentialed headers for exact allowlisted origins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { applyCorsHeaders, isAllowedOrigin, preflightHeaders } from '../wisp-worker/src/origin.ts';

describe('Wisp Worker CORS headers', () => {
  it('allows credentials only for exact allowlisted origins', () => {
    const env = { ENVIRONMENT: 'production', WISP_ALLOWED_ORIGINS: 'https://flaxia.app' };
    assert.equal(isAllowedOrigin('https://flaxia.app', env), true);
    assert.equal(isAllowedOrigin('https://evil.example', env), false);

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

  it('wires preflight and CORS headers into the unknown-route fallback', () => {
    const entry = readFileSync(new URL('../wisp-worker/src/index.ts', import.meta.url), 'utf8');
    assert.match(entry, /preflightHeaders/);
    assert.match(entry, /applyCorsHeaders/);
    assert.match(entry, /status:\s*204/);
  });
});
