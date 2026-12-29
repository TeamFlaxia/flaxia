import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createWispTicket } from '../shared/wisp-ticket.ts';
import {
  handleLlmRequest,
  type LlmDeps,
  MAX_LLM_REQUEST_BYTES,
  OPENROUTER_TITLE,
  THEIA_USER_AGENT,
  type WispWorkerEnv,
} from '../wisp-worker/src/llm.ts';

const SECRET = 'test-wisp-secret';
const ORIGIN = 'https://flaxia.app';

const PROD_ENV: WispWorkerEnv = {
  ENVIRONMENT: 'production',
  WISP_ALLOWED_ORIGINS: ORIGIN,
  WISP_TICKET_SECRET: SECRET,
};

async function validTicket(secret = SECRET): Promise<string> {
  return (await createWispTicket(secret, 'user-1')).ticket;
}

interface FetchCall {
  url: string;
  init: RequestInit;
  headers: Headers;
}

function mockFetch(handler?: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const resolvedInit = init ?? {};
    calls.push({ url, init: resolvedInit, headers: new Headers(resolvedInit.headers) });
    if (handler) return handler(url, resolvedInit);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'provider=tracking' },
    });
  }) as unknown as typeof fetch;
  const deps: LlmDeps = { fetchImpl };
  return { deps, calls };
}

function llmRequest(
  path: string,
  options: {
    method?: string;
    ticket?: string;
    origin?: string | null;
    headers?: Record<string, string>;
    body?: BodyInit | null;
  } = {},
): Request {
  const method = options.method ?? 'POST';
  const headers = new Headers(options.headers);
  if (options.ticket !== undefined) headers.set('X-Flaxia-Ticket', options.ticket);
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers.set('Origin', origin);
  if (method === 'POST' && options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return new Request(`https://wisp.flaxia.app${path}`, {
    method,
    headers,
    body: method === 'POST' ? (options.body ?? '{}') : undefined,
  });
}

function hasFlaxiaHeader(headers: Headers): boolean {
  for (const key of headers.keys()) {
    if (key.toLowerCase().startsWith('x-flaxia-')) return true;
  }
  return false;
}

describe('experimental LLM forwarder', () => {
  it('maps opencode-go paths and headers without leaking Flaxia/cookie headers', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    const request = llmRequest('/llm/opencode-go/openai/v1/chat/completions?beta=true', {
      ticket,
      headers: {
        Authorization: 'Bearer user-key-123',
        Accept: 'text/event-stream',
        'X-Flaxia-Session': 'sess-abc',
        'X-Flaxia-Upstream-Base': 'https://evil.example',
        'X-Flaxia-Anything': 'nope',
        Cookie: 'flaxia_session=secret',
        'x-unrelated': 'drop-me',
      },
      body: JSON.stringify({ model: 'm1', stream: true }),
    });
    const response = await handleLlmRequest(request, PROD_ENV, deps);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN);
    assert.equal(response.headers.get('Vary'), 'Origin');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Set-Cookie'), null);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://opencode.ai/inference/go/openai/v1/chat/completions?beta=true');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'manual');
    const headers = calls[0].headers;
    assert.equal(headers.get('Authorization'), 'Bearer user-key-123');
    assert.equal(headers.get('Accept'), 'text/event-stream');
    assert.equal(headers.get('x-opencode-session'), 'sess-abc');
    assert.equal(headers.get('User-Agent'), THEIA_USER_AGENT);
    assert.equal(headers.get('Cookie'), null);
    assert.equal(hasFlaxiaHeader(headers), false);
    assert.equal(headers.get('x-unrelated'), null);
    const body = calls[0].init.body as Uint8Array;
    assert.ok(body instanceof Uint8Array);
    assert.equal(new TextDecoder().decode(body), JSON.stringify({ model: 'm1', stream: true }));
  });

  it('preserves an explicit x-opencode-session header', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/opencode-go/anthropic/v1/messages', {
        ticket,
        headers: { 'X-Flaxia-Session': 'fallback', 'x-opencode-session': 'explicit' },
      }),
      PROD_ENV,
      deps,
    );
    assert.equal(calls[0].headers.get('x-opencode-session'), 'explicit');
    assert.equal(calls[0].url, 'https://opencode.ai/inference/go/anthropic/v1/messages');
  });

  it('maps commandcode paths and CommandCode-Session-Id', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/commandcode/messages', {
        ticket,
        headers: { Authorization: 'Bearer user-key', 'X-Flaxia-Session': 'cc-session' },
      }),
      PROD_ENV,
      deps,
    );
    assert.equal(calls[0].url, 'https://api.commandcode.ai/provider/v1/messages');
    assert.equal(calls[0].headers.get('CommandCode-Session-Id'), 'cc-session');
    assert.equal(calls[0].headers.get('Authorization'), 'Bearer user-key');
    assert.equal(hasFlaxiaHeader(calls[0].headers), false);
  });

  it('maps openrouter paths and referral headers', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    const response = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'GET', ticket, headers: { Authorization: 'Bearer user-key' } }),
      PROD_ENV,
      deps,
    );
    assert.equal(response.status, 200);
    assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/models');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.body, undefined);
    assert.equal(calls[0].headers.get('HTTP-Referer'), ORIGIN);
    assert.equal(calls[0].headers.get('X-OpenRouter-Title'), OPENROUTER_TITLE);
    assert.equal(calls[0].headers.get('Authorization'), 'Bearer user-key');
    assert.equal(calls[0].headers.get('x-opencode-session'), null);
    assert.equal(calls[0].headers.get('CommandCode-Session-Id'), null);
    assert.equal(hasFlaxiaHeader(calls[0].headers), false);
  });

  it('always forwards provider session headers with fallback when client sends none', async () => {
    const ticket = await validTicket();
    const fallback = 'flaxia-user-user-1';

    const opencode = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/opencode-go/openai/v1/chat/completions', {
        ticket,
        headers: { Authorization: 'Bearer user-key' },
      }),
      PROD_ENV,
      opencode.deps,
    );
    assert.equal(opencode.calls[0].headers.get('x-opencode-session'), fallback);
    assert.equal(hasFlaxiaHeader(opencode.calls[0].headers), false);

    const commandcode = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/commandcode/chat/completions', {
        ticket,
        headers: { Authorization: 'Bearer user-key' },
      }),
      PROD_ENV,
      commandcode.deps,
    );
    assert.equal(commandcode.calls[0].headers.get('CommandCode-Session-Id'), fallback);
    assert.equal(hasFlaxiaHeader(commandcode.calls[0].headers), false);

    const blankClient = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/commandcode/chat/completions', {
        ticket,
        headers: { Authorization: 'Bearer user-key', 'X-Flaxia-Session': '   ' },
      }),
      PROD_ENV,
      blankClient.deps,
    );
    assert.equal(blankClient.calls[0].headers.get('CommandCode-Session-Id'), fallback);

    const explicit = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/commandcode/chat/completions', {
        ticket,
        headers: {
          Authorization: 'Bearer user-key',
          'X-Flaxia-Session': 'client-session',
          'CommandCode-Session-Id': 'explicit-session',
        },
      }),
      PROD_ENV,
      explicit.deps,
    );
    assert.equal(explicit.calls[0].headers.get('CommandCode-Session-Id'), 'explicit-session');

    const clientHeader = mockFetch();
    await handleLlmRequest(
      llmRequest('/llm/opencode-go/openai/v1/chat/completions', {
        ticket,
        headers: { Authorization: 'Bearer user-key', 'X-Flaxia-Session': '  client-session  ' },
      }),
      PROD_ENV,
      clientHeader.deps,
    );
    assert.equal(clientHeader.calls[0].headers.get('x-opencode-session'), 'client-session');
  });

  it('forwards BYOM requests to a validated upstream base and path', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    const response = await handleLlmRequest(
      llmRequest('/llm/byom/chat/completions?foo=1', {
        ticket,
        headers: {
          Authorization: 'Bearer user-key',
          'X-Flaxia-Upstream-Base': 'https://api.example.com/v1/',
          'X-Flaxia-Session': 'not-forwarded',
        },
      }),
      PROD_ENV,
      deps,
    );
    assert.equal(response.status, 200);
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions?foo=1');
    assert.equal(calls[0].headers.get('Authorization'), 'Bearer user-key');
    assert.equal(hasFlaxiaHeader(calls[0].headers), false);
    assert.equal(calls[0].headers.get('x-opencode-session'), null);
    assert.equal(calls[0].headers.get('CommandCode-Session-Id'), null);
    assert.equal(calls[0].headers.get('HTTP-Referer'), null);
  });

  it('rejects unsafe BYOM bases and traversal', async () => {
    const ticket = await validTicket();
    const cases: Array<{ path: string; base?: string; status: number }> = [
      { path: '/llm/byom/chat/completions', status: 400 },
      { path: '/llm/byom/chat/completions', base: 'http://api.example.com/v1', status: 403 },
      { path: '/llm/byom/chat/completions', base: 'https://user:pass@api.example.com/v1', status: 403 },
      { path: '/llm/byom/chat/completions', base: 'https://127.0.0.1/v1', status: 403 },
      { path: '/llm/byom/chat/completions', base: 'https://169.254.169.254/latest', status: 403 },
      { path: '/llm/byom/chat/completions', base: 'https://localhost/v1', status: 403 },
      { path: '/llm/byom/chat/completions', base: 'https://api.example.com/v1/../admin', status: 400 },
      { path: '/llm/byom/%252e%252e/admin', base: 'https://api.example.com/v1', status: 400 },
      { path: '/llm/byom/..%2fadmin', base: 'https://api.example.com/v1', status: 400 },
    ];
    for (const testCase of cases) {
      const { deps, calls } = mockFetch();
      const headers: Record<string, string> = { Authorization: 'Bearer user-key' };
      if (testCase.base) headers['X-Flaxia-Upstream-Base'] = testCase.base;
      const response = await handleLlmRequest(llmRequest(testCase.path, { ticket, headers }), PROD_ENV, deps);
      assert.equal(response.status, testCase.status, JSON.stringify(testCase));
      assert.equal(calls.length, 0, JSON.stringify(testCase));
    }
  });

  it('requires an allowed origin and a valid ticket', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();

    const badOrigin = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'GET', ticket, origin: 'https://evil.example' }),
      PROD_ENV,
      deps,
    );
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.headers.get('Access-Control-Allow-Origin'), null);

    const missingOrigin = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'GET', ticket, origin: null }),
      PROD_ENV,
      deps,
    );
    assert.equal(missingOrigin.status, 403);

    const noTicket = await handleLlmRequest(llmRequest('/llm/openrouter/models', { method: 'GET' }), PROD_ENV, deps);
    assert.equal(noTicket.status, 401);
    assert.deepEqual(await noTicket.json(), { error: 'wisp_unauthorized' });
    assert.equal(noTicket.headers.get('Access-Control-Allow-Origin'), ORIGIN);

    const [ticketVersion, payloadPart, signaturePart] = ticket.split('.');
    const tamperedPayload = `${payloadPart[0] === 'A' ? 'B' : 'A'}${payloadPart.slice(1)}`;
    const tampered = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', {
        method: 'GET',
        ticket: `${ticketVersion}.${tamperedPayload}.${signaturePart}`,
      }),
      PROD_ENV,
      deps,
    );
    assert.equal(tampered.status, 401);

    const wrongSecretTicket = await validTicket('another-secret');
    const wrongSecret = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'GET', ticket: wrongSecretTicket }),
      PROD_ENV,
      deps,
    );
    assert.equal(wrongSecret.status, 401);

    const unconfigured = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'GET', ticket }),
      { ENVIRONMENT: 'production', WISP_ALLOWED_ORIGINS: ORIGIN },
      deps,
    );
    assert.equal(unconfigured.status, 503);
    assert.deepEqual(await unconfigured.json(), { error: 'wisp_ticket_unconfigured' });

    assert.equal(calls.length, 0);
  });

  it('handles CORS preflight and allows localhost origins only in dev/test', async () => {
    const { deps, calls } = mockFetch();
    const preflight = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'OPTIONS', origin: ORIGIN }),
      PROD_ENV,
      deps,
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /X-Flaxia-Ticket/);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /Authorization/);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers') ?? '', /X-Flaxia-Upstream-Base/);
    assert.equal(preflight.headers.get('Vary'), 'Origin');

    const badPreflight = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'OPTIONS', origin: 'https://evil.example' }),
      PROD_ENV,
      deps,
    );
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get('Access-Control-Allow-Origin'), null);

    const devPreflight = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'OPTIONS', origin: 'http://localhost:5173' }),
      { ENVIRONMENT: 'development', WISP_ALLOWED_ORIGINS: ORIGIN },
      deps,
    );
    assert.equal(devPreflight.status, 204);
    assert.equal(devPreflight.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');

    const prodLocalhost = await handleLlmRequest(
      llmRequest('/llm/openrouter/models', { method: 'OPTIONS', origin: 'http://localhost:5173' }),
      PROD_ENV,
      deps,
    );
    assert.equal(prodLocalhost.status, 403);
    assert.equal(calls.length, 0);
  });

  it('rejects unknown providers, unsupported methods and unsafe paths with 404/405/400', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();

    const unknown = await handleLlmRequest(
      llmRequest('/llm/unknown-provider/chat/completions', { ticket }),
      PROD_ENV,
      deps,
    );
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: 'unknown_provider' });

    const put = await handleLlmRequest(llmRequest('/llm/openrouter/models', { method: 'PUT', ticket }), PROD_ENV, deps);
    assert.equal(put.status, 405);
    assert.equal(put.headers.get('Allow'), 'GET, POST, OPTIONS');

    const traversal = await handleLlmRequest(
      llmRequest('/llm/openrouter/%252e%252e/admin', { method: 'GET', ticket }),
      PROD_ENV,
      deps,
    );
    assert.equal(traversal.status, 400);
    assert.deepEqual(await traversal.json(), { error: 'invalid_path' });

    const normalizedTraversal = await handleLlmRequest(
      llmRequest('/llm/openrouter/%2e%2e/admin', { method: 'GET', ticket }),
      PROD_ENV,
      deps,
    );
    assert.equal(normalizedTraversal.status, 404);
    assert.equal(calls.length, 0);
  });

  it('caps request bodies at 2 MiB with 413', async () => {
    const ticket = await validTicket();
    const { deps, calls } = mockFetch();
    const huge = new Uint8Array(MAX_LLM_REQUEST_BYTES + 1);
    const request = llmRequest('/llm/openrouter/chat/completions', { ticket, body: huge });
    const response = await handleLlmRequest(request, PROD_ENV, deps);
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: 'request_too_large' });
    assert.equal(calls.length, 0);

    const declared = llmRequest('/llm/openrouter/chat/completions', {
      ticket,
      headers: { 'Content-Length': String(MAX_LLM_REQUEST_BYTES + 1) },
      body: '{}',
    });
    const declaredResponse = await handleLlmRequest(declared, PROD_ENV, deps);
    assert.equal(declaredResponse.status, 413);
    assert.equal(calls.length, 0);
  });

  it('streams upstream responses through without buffering and strips cookies', async () => {
    const ticket = await validTicket();
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const upstreamStream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const streamFetch = (async () =>
      new Response(upstreamStream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Set-Cookie': 'tracker=1',
          'Transfer-Encoding': 'chunked',
        },
      })) as unknown as typeof fetch;
    const response = await handleLlmRequest(
      llmRequest('/llm/opencode-go/openai/v1/chat/completions', { ticket }),
      PROD_ENV,
      { fetchImpl: streamFetch },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'text/event-stream');
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('Transfer-Encoding'), null);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const reader = response.body!.getReader();
    controller.enqueue(encoder.encode('data: first\n\n'));
    const first = await reader.read();
    assert.equal(new TextDecoder().decode(first.value), 'data: first\n\n');
    controller.enqueue(encoder.encode('data: second\n\n'));
    controller.close();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    assert.equal(rest, 'data: second\n\n');
  });

  it('passes 429 responses through, blocks redirects and hides upstream failures', async () => {
    const ticket = await validTicket();
    {
      const { deps } = mockFetch(
        () =>
          new Response(JSON.stringify({ error: 'rate limited' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '7' },
          }),
      );
      const response = await handleLlmRequest(
        llmRequest('/llm/commandcode/chat/completions', { ticket }),
        PROD_ENV,
        deps,
      );
      assert.equal(response.status, 429);
      assert.equal(response.headers.get('Retry-After'), '7');
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN);
      assert.deepEqual(await response.json(), { error: 'rate limited' });
    }
    {
      const { deps, calls } = mockFetch(
        () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/' } }),
      );
      const response = await handleLlmRequest(
        llmRequest('/llm/byom/chat/completions', {
          ticket,
          headers: { 'X-Flaxia-Upstream-Base': 'https://api.example.com/v1' },
        }),
        PROD_ENV,
        deps,
      );
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), { error: 'upstream_redirect_blocked' });
      assert.equal(calls[0].init.redirect, 'manual');
      assert.equal(calls.length, 1);
    }
    {
      const { deps } = mockFetch(() => {
        throw new Error('connect ECONNREFUSED with key sk-user-secret-key');
      });
      const response = await handleLlmRequest(
        llmRequest('/llm/openrouter/chat/completions', {
          ticket,
          headers: { Authorization: 'Bearer sk-user-secret-key' },
        }),
        PROD_ENV,
        deps,
      );
      assert.equal(response.status, 502);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), { error: 'upstream_failure' });
      assert.ok(!text.includes('sk-user-secret-key'));
      assert.ok(!text.includes('ECONNREFUSED'));
    }
  });
});
