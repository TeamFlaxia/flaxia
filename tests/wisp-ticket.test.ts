import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import {
  createWispTicket,
  verifyWispTicket,
  WISP_TICKET_AUDIENCE,
  WISP_TICKET_DEFAULT_TTL_SECONDS,
} from '../shared/wisp-ticket.ts';

const SECRET = 'test-wisp-secret';
const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  return atob(padded);
}

async function craftTicket(secret: string, payload: Record<string, unknown>): Promise<string> {
  const payloadPart = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `v1.${payloadPart}`;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.') &&
        !/\.[a-z]+$/i.test(specifier)
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});
const { default: theiaRouter } = await import('../functions/api/routes/theia.ts');

describe('Wisp ticket signing', () => {
  it('signs and verifies a v1 ticket with the expected payload shape', async () => {
    const { ticket, expiresAt } = await createWispTicket(SECRET, 'user-1', { now: 1000, ttlSeconds: 300 });
    assert.equal(expiresAt, 1300);
    assert.match(ticket, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const [, payloadPart] = ticket.split('.');
    const payload = JSON.parse(decodeBase64Url(payloadPart)) as Record<string, unknown>;
    assert.deepEqual(payload, {
      sub: 'user-1',
      aud: WISP_TICKET_AUDIENCE,
      iat: 1000,
      exp: 1300,
    });

    const verified = await verifyWispTicket(SECRET, ticket, 1000);
    assert.deepEqual(verified, { userId: 'user-1', expiresAt: 1300 });
    assert.deepEqual(await verifyWispTicket(SECRET, ticket, 1299), { userId: 'user-1', expiresAt: 1300 });
  });

  it('defaults to a 12 hour session TTL so guest reconnects stay authenticated', async () => {
    assert.equal(WISP_TICKET_DEFAULT_TTL_SECONDS, 43200);
    const now = 2000;
    const { ticket, expiresAt } = await createWispTicket(SECRET, 'user-2', { now });
    assert.equal(expiresAt, now + WISP_TICKET_DEFAULT_TTL_SECONDS);
    assert.equal(expiresAt, now + 43200);
    assert.deepEqual(await verifyWispTicket(SECRET, ticket, now), { userId: 'user-2', expiresAt });
    assert.deepEqual(await verifyWispTicket(SECRET, ticket, now + 6 * 3600), { userId: 'user-2', expiresAt });
    assert.equal(await verifyWispTicket(SECRET, ticket, now + 43200), null);
  });

  it('rejects expired tickets', async () => {
    const { ticket } = await createWispTicket(SECRET, 'user-1', { now: 1000, ttlSeconds: 300 });
    assert.equal(await verifyWispTicket(SECRET, ticket, 1300), null);
    assert.equal(await verifyWispTicket(SECRET, ticket, 2000), null);
  });

  it('rejects tampered payloads and signatures', async () => {
    const { ticket } = await createWispTicket(SECRET, 'user-1', { now: 1000 });
    const [version, payloadPart, signaturePart] = ticket.split('.');
    const otherPayload = toBase64Url(
      encoder.encode(JSON.stringify({ sub: 'admin', aud: WISP_TICKET_AUDIENCE, iat: 1000, exp: 1300 })),
    );
    const tamperedPayload = `${version}.${otherPayload}.${signaturePart}`;
    const flipped = signaturePart.endsWith('A') ? 'B' : 'A';
    const tamperedSignature = `${version}.${payloadPart}.${signaturePart.slice(0, -1)}${flipped}`;
    assert.equal(await verifyWispTicket(SECRET, tamperedPayload, 1000), null);
    assert.equal(await verifyWispTicket(SECRET, tamperedSignature, 1000), null);
  });

  it('rejects the wrong audience, wrong secret and malformed strings', async () => {
    const wrongAud = await craftTicket(SECRET, {
      sub: 'user-1',
      aud: 'someone-else',
      iat: 1000,
      exp: 1300,
    });
    assert.equal(await verifyWispTicket(SECRET, wrongAud, 1000), null);

    const { ticket } = await createWispTicket(SECRET, 'user-1', { now: 1000 });
    assert.equal(await verifyWispTicket('other-secret', ticket, 1000), null);
    assert.equal(await verifyWispTicket(SECRET, 'not-a-ticket', 1000), null);
    assert.equal(await verifyWispTicket(SECRET, `v2.${ticket.slice(3)}`, 1000), null);
    assert.equal(await verifyWispTicket(SECRET, `${ticket}.extra`, 1000), null);
    assert.equal(await verifyWispTicket(SECRET, 'v1..', 1000), null);
    assert.equal(await verifyWispTicket(SECRET, '', 1000), null);
    assert.equal(await verifyWispTicket('', ticket, 1000), null);
  });

  it('refuses to mint tickets with an empty secret or user id', async () => {
    await assert.rejects(() => createWispTicket('', 'user-1'), /wisp_ticket_secret_required/);
    await assert.rejects(() => createWispTicket(SECRET, ''), /wisp_ticket_user_required/);
    await assert.rejects(() => createWispTicket(SECRET, 'user-1', { ttlSeconds: 0 }), /wisp_ticket_invalid_ttl/);
  });
});

describe('POST /api/theia/wisp-ticket', () => {
  function appForUser(user: Record<string, unknown> | null) {
    const app = new Hono();
    if (user) {
      app.use('*', async (c, next) => {
        c.set('user', user);
        await next();
      });
    }
    app.route('/api/theia', theiaRouter);
    return app;
  }

  function makeKv(initialCount: string | null = null) {
    let count = initialCount;
    let puts = 0;
    const kv = {
      async get() {
        return count;
      },
      async put(_key: string, value: string) {
        count = value;
        puts++;
      },
    } as unknown as KVNamespace;
    return { kv, puts: () => puts };
  }

  const USER = { id: 'user-1', username: 'tester' };

  it('requires an authenticated session', async () => {
    const { kv } = makeKv();
    const response = await appForUser(null).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      WISP_TICKET_SECRET: SECRET,
      CACHE: kv,
    } as never);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
  });

  it('returns 503 when the signing secret is not configured', async () => {
    const response = await appForUser(USER).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      CACHE: undefined,
    } as never);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'wisp_ticket_unconfigured' });
  });

  it('issues a signed ticket for a whole-session TTL and returns endpoint metadata', async () => {
    const { kv, puts } = makeKv();
    const before = Math.floor(Date.now() / 1000);
    const response = await appForUser(USER).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      WISP_TICKET_SECRET: SECRET,
      WISP_URL: 'wss://wisp.example/',
      WISP_LLM_URL: 'https://wisp.example/llm',
      CACHE: kv,
    } as never);
    const after = Math.floor(Date.now() / 1000);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const body = (await response.json()) as {
      ticket: string;
      expiresAt: number;
      ttlSeconds: number;
      wispUrl: string;
      llmBaseUrl: string;
    };
    assert.equal(body.ttlSeconds, WISP_TICKET_DEFAULT_TTL_SECONDS);
    assert.equal(body.ttlSeconds, 43200);
    assert.ok(
      body.expiresAt >= before + 43200 && body.expiresAt <= after + 43200,
      `expiresAt ${body.expiresAt} should match the default TTL around ${before}..${after}`,
    );
    assert.equal(body.wispUrl, 'wss://wisp.example/');
    assert.equal(body.llmBaseUrl, 'https://wisp.example/llm');
    assert.ok(body.expiresAt > Math.floor(Date.now() / 1000));
    assert.equal(puts(), 1);
    const verified = await verifyWispTicket(SECRET, body.ticket);
    assert.equal(verified?.userId, 'user-1');
    assert.equal(verified?.expiresAt, body.expiresAt);
  });

  it('falls back to the production Wisp endpoints when vars are unset', async () => {
    const { kv } = makeKv();
    const response = await appForUser(USER).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      WISP_TICKET_SECRET: SECRET,
      CACHE: kv,
    } as never);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { wispUrl: string; llmBaseUrl: string };
    assert.equal(body.wispUrl, 'wss://wisp.flaxia.app/');
    assert.equal(body.llmBaseUrl, 'https://wisp.flaxia.app/llm');
  });

  it('rate-limits issuance per user with 429', async () => {
    const { kv, puts } = makeKv('30');
    const response = await appForUser(USER).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      WISP_TICKET_SECRET: SECRET,
      CACHE: kv,
    } as never);
    assert.equal(response.status, 429);
    assert.deepEqual(await response.json(), { error: 'theia_rate_limited' });
    assert.equal(puts(), 0);
  });

  it('fails closed when the rate-limit KV is unavailable', async () => {
    const failingKv = {
      async get() {
        throw new Error('KV down');
      },
      async put() {},
    } as unknown as KVNamespace;
    const response = await appForUser(USER).request('/api/theia/wisp-ticket', { method: 'POST' }, {
      WISP_TICKET_SECRET: SECRET,
      CACHE: failingKv,
    } as never);
    assert.equal(response.status, 429);
  });
});
