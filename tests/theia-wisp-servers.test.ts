import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveTheiaWispServers } from '../src/lib/theia/wisp-servers.ts';

type ScriptedReply = Response | Error | (() => Response);

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function scriptedFetch(replies: ScriptedReply[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let index = 0;
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    if (typeof reply === 'function') return reply();
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function sleepRecorder() {
  const calls: number[] = [];
  return {
    calls,
    sleep: async (ms: number) => {
      calls.push(ms);
    },
  };
}

const BASE = {
  configured: ['wss://wisp.example/'],
  endpoint: '/api/theia/wisp-ticket',
};

describe('resolveTheiaWispServers', () => {
  it('attaches the ticket, preserves query params and leaves hooks silent', async () => {
    const configured = ['wss://wisp.flaxia.app/', 'wss://wisp.example/ws?x=1'];
    const { fetchImpl, calls } = scriptedFetch([jsonResponse({ ticket: '  v1.abc.sig  ' })]);
    const logs: string[] = [];
    const notices: string[] = [];
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      configured,
      endpoint: '/api/theia/wisp-ticket',
      fetchImpl,
      log: (line) => logs.push(line),
      notice: (message) => notices.push(message),
      sleep: sleeps.sleep,
    });

    assert.deepEqual(result, {
      servers: ['wss://wisp.flaxia.app/?ticket=v1.abc.sig', 'wss://wisp.example/ws?x=1&ticket=v1.abc.sig'],
      ticket: 'v1.abc.sig',
      attempts: 1,
      failure: null,
    });
    assert.deepEqual(configured, ['wss://wisp.flaxia.app/', 'wss://wisp.example/ws?x=1']);
    assert.deepEqual(logs, []);
    assert.deepEqual(notices, []);
    assert.deepEqual(sleeps.calls, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/theia/wisp-ticket');
    assert.equal(calls[0].init?.method, 'POST');
    assert.equal(calls[0].init?.credentials, 'include');
    assert.deepEqual(calls[0].init?.headers, { Accept: 'application/json' });
  });

  it('prepends an advertised wispUrl once, trimmed and deduped', async () => {
    const advertised = await resolveTheiaWispServers({
      configured: ['wss://wisp.flaxia.app/'],
      endpoint: BASE.endpoint,
      fetchImpl: scriptedFetch([jsonResponse({ ticket: 'tkt', wispUrl: ' wss://advertised.example/ws?y=2 ' })])
        .fetchImpl,
    });
    assert.deepEqual(advertised.servers, [
      'wss://advertised.example/ws?y=2&ticket=tkt',
      'wss://wisp.flaxia.app/?ticket=tkt',
    ]);

    const duplicate = await resolveTheiaWispServers({
      configured: ['wss://wisp.flaxia.app/'],
      endpoint: BASE.endpoint,
      fetchImpl: scriptedFetch([jsonResponse({ ticket: 'tkt', wispUrl: 'wss://wisp.flaxia.app/' })]).fetchImpl,
    });
    assert.deepEqual(duplicate.servers, ['wss://wisp.flaxia.app/?ticket=tkt']);

    const blank = await resolveTheiaWispServers({
      configured: ['wss://wisp.flaxia.app/'],
      endpoint: BASE.endpoint,
      fetchImpl: scriptedFetch([jsonResponse({ ticket: 'tkt', wispUrl: '   ' })]).fetchImpl,
    });
    assert.deepEqual(blank.servers, ['wss://wisp.flaxia.app/?ticket=tkt']);
  });

  it('does not retry 401/403 and surfaces a notice with bare configured servers', async () => {
    for (const status of [401, 403]) {
      const configured = ['wss://wisp.example/', 'wss://wisp2.example/'];
      const { fetchImpl, calls } = scriptedFetch([jsonResponse({ error: 'wisp_unauthorized' }, status)]);
      const logs: string[] = [];
      const notices: string[] = [];
      const sleeps = sleepRecorder();

      const result = await resolveTheiaWispServers({
        configured,
        endpoint: BASE.endpoint,
        fetchImpl,
        log: (line) => logs.push(line),
        notice: (message) => notices.push(message),
        sleep: sleeps.sleep,
      });

      const message = `Wisp ticket unavailable (HTTP ${status}); guest networking may be offline.`;
      assert.deepEqual(result, {
        servers: [...configured],
        ticket: '',
        attempts: 1,
        failure: { reason: 'http', status, message },
      });
      assert.deepEqual(configured, ['wss://wisp.example/', 'wss://wisp2.example/']);
      assert.equal(calls.length, 1);
      assert.deepEqual(sleeps.calls, []);
      assert.deepEqual(logs, [message]);
      assert.deepEqual(notices, [message]);
    }
  });

  it('honours Retry-After before retrying and succeeds on the next attempt', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      jsonResponse({ error: 'theia_rate_limited' }, 429, { 'Retry-After': '1' }),
      jsonResponse({ ticket: 'tkt-429' }),
    ]);
    const notices: string[] = [];
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      notice: (message) => notices.push(message),
      sleep: sleeps.sleep,
    });

    assert.equal(result.attempts, 2);
    assert.equal(result.failure, null);
    assert.equal(result.ticket, 'tkt-429');
    assert.deepEqual(result.servers, ['wss://wisp.example/?ticket=tkt-429']);
    assert.equal(calls.length, 2);
    assert.deepEqual(sleeps.calls, [1000]);
    assert.deepEqual(notices, []);
  });

  it('retries 5xx and network failures with exponential backoff', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      jsonResponse({ error: 'unavailable' }, 503),
      () => {
        throw new Error('network down');
      },
      jsonResponse({ ticket: 'tkt-3' }),
    ]);
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({ ...BASE, fetchImpl, sleep: sleeps.sleep });

    assert.equal(result.attempts, 3);
    assert.equal(result.failure, null);
    assert.deepEqual(result.servers, ['wss://wisp.example/?ticket=tkt-3']);
    assert.deepEqual(sleeps.calls, [250, 500]);
    assert.equal(calls.length, 3);
  });

  it('stops after maxAttempts and reports the last HTTP failure', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      jsonResponse({ error: 'rate' }, 429),
      jsonResponse({ error: 'rate' }, 429),
      jsonResponse({ error: 'rate' }, 429),
    ]);
    const logs: string[] = [];
    const notices: string[] = [];
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      log: (line) => logs.push(line),
      notice: (message) => notices.push(message),
      sleep: sleeps.sleep,
    });

    const message = 'Wisp ticket unavailable (HTTP 429); guest networking may be offline.';
    assert.deepEqual(result, {
      servers: ['wss://wisp.example/'],
      ticket: '',
      attempts: 3,
      failure: { reason: 'http', status: 429, message },
    });
    assert.deepEqual(sleeps.calls, [250, 500]);
    assert.deepEqual(logs, [message]);
    assert.deepEqual(notices, [message]);
    assert.equal(calls.length, 3);
  });

  it('treats unreadable or ticket-less 200 responses as retryable invalid failures', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      new Response('not-json', { status: 200 }),
      jsonResponse({ ticket: '   ' }),
      jsonResponse({ wispUrl: 'wss://wisp.example/' }),
    ]);
    const logs: string[] = [];
    const notices: string[] = [];
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      log: (line) => logs.push(line),
      notice: (message) => notices.push(message),
      sleep: sleeps.sleep,
    });

    const message = 'Wisp ticket unavailable (invalid response); guest networking may be offline.';
    assert.deepEqual(result, {
      servers: ['wss://wisp.example/'],
      ticket: '',
      attempts: 3,
      failure: { reason: 'invalid', message },
    });
    assert.deepEqual(sleeps.calls, [250, 500]);
    assert.deepEqual(logs, [message]);
    assert.deepEqual(notices, [message]);
    assert.equal(calls.length, 3);
  });

  it('classifies repeated network failures and reports the generic message', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      () => {
        throw new Error('offline');
      },
    ]);
    const logs: string[] = [];
    const notices: string[] = [];
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      log: (line) => logs.push(line),
      notice: (message) => notices.push(message),
      sleep: sleeps.sleep,
    });

    const message = 'Wisp ticket unavailable; guest networking may be offline.';
    assert.deepEqual(result, {
      servers: ['wss://wisp.example/'],
      ticket: '',
      attempts: 3,
      failure: { reason: 'network', message },
    });
    assert.deepEqual(sleeps.calls, [250, 500]);
    assert.deepEqual(logs, [message]);
    assert.deepEqual(notices, [message]);
    assert.equal(calls.length, 3);
  });

  it('clamps Retry-After to retryAfterMaxMs', async () => {
    const { fetchImpl } = scriptedFetch([
      jsonResponse({ error: 'rate' }, 429, { 'Retry-After': '10' }),
      jsonResponse({ ticket: 'tkt-clamped' }),
    ]);
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      retryAfterMaxMs: 1500,
      sleep: sleeps.sleep,
    });

    assert.equal(result.failure, null);
    assert.equal(result.ticket, 'tkt-clamped');
    assert.deepEqual(sleeps.calls, [1500]);
  });

  it('honours maxAttempts and clamps it to at least one attempt', async () => {
    const single = scriptedFetch([jsonResponse({ error: 'down' }, 503)]);
    const singleSleeps = sleepRecorder();
    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl: single.fetchImpl,
      maxAttempts: 1,
      sleep: singleSleeps.sleep,
    });
    assert.equal(result.attempts, 1);
    assert.equal(result.failure?.status, 503);
    assert.deepEqual(singleSleeps.calls, []);
    assert.equal(single.calls.length, 1);

    const clamped = scriptedFetch([jsonResponse({ error: 'down' }, 503)]);
    const clampedResult = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl: clamped.fetchImpl,
      maxAttempts: 0,
      sleep: sleepRecorder().sleep,
    });
    assert.equal(clampedResult.attempts, 1);
    assert.equal(clamped.calls.length, 1);
  });

  it('uses custom retryBaseMs and retryMaxMs for exponential backoff', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      jsonResponse({ error: 'down' }, 408),
      jsonResponse({ error: 'down' }, 502),
      jsonResponse({ error: 'down' }, 504),
    ]);
    const sleeps = sleepRecorder();

    const result = await resolveTheiaWispServers({
      ...BASE,
      fetchImpl,
      retryBaseMs: 100,
      retryMaxMs: 150,
      sleep: sleeps.sleep,
    });

    assert.equal(result.attempts, 3);
    assert.equal(result.failure?.status, 504);
    assert.deepEqual(sleeps.calls, [100, 150]);
    assert.equal(calls.length, 3);
  });
});
