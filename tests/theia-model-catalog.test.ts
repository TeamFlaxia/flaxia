// Theia model catalog: parsing, forwarder URLs/headers, safe errors and abort.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fetchTheiaModelCatalog,
  parseTheiaModelCatalog,
  THEIA_MAX_CATALOG_MODELS,
  type TheiaModelCatalogRequest,
} from '../src/lib/theia/model-catalog.ts';
import { TheiaModelError, type TheiaTicketProvider, type TheiaWispTicket } from '../src/lib/theia/model-client.ts';
import type { TheiaProviderCredential } from '../src/lib/theia/types.ts';

const API_KEY = 'sk-catalog-secret-6789';

function fixedTicket(overrides: Partial<TheiaWispTicket> = {}): TheiaTicketProvider {
  return {
    getTicket: async () => ({
      ticket: 'tkt-catalog-1',
      expiresAt: 9_999_999_999,
      llmBaseUrl: 'https://wisp.flaxia.app/llm',
      ...overrides,
    }),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface CapturedCall {
  url: string;
  method: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
  body: BodyInit | null | undefined;
}

function captureFetch(responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      signal: init?.signal,
      body: init?.body,
    });
    return responder(url, init);
  };
  return { fetchImpl, calls };
}

function request(
  credential: TheiaProviderCredential,
  fetchImpl: typeof fetch,
  extra: Partial<TheiaModelCatalogRequest> = {},
): TheiaModelCatalogRequest {
  return { credential, fetchImpl, ticketProvider: fixedTicket(), ...extra };
}

describe('parseTheiaModelCatalog', () => {
  it('parses OpenAI/OpenRouter-style data and Anthropic-style display names', () => {
    const options = parseTheiaModelCatalog(
      {
        data: [
          { id: 'model-a', name: 'Model A', description: 'First model', context_length: 128000 },
          { id: 'model-b', name: 'model-b', context_window: 64000 },
          { id: '  model-c  ', display_name: 'Model C' },
          { id: 'embedding-1', type: 'embedding' },
          { id: 'decision-1', type: 'decision' },
          { id: 'messages-only', supported_endpoints: ['/messages'] },
          { id: 'chat-ok', type: 'chat', supported_endpoints: ['/chat/completions', '/responses'] },
          { id: 'responses-only', supported_endpoints: ['/responses'] },
          { id: '' },
          null,
          { id: 42 },
        ],
      },
      'openrouter',
    );
    assert.deepEqual(options, [
      {
        id: 'model-a',
        provider: 'openrouter',
        label: 'Model A',
        description: 'First model',
        contextLength: 128000,
      },
      { id: 'model-b', provider: 'openrouter', contextLength: 64000 },
      { id: 'model-c', provider: 'openrouter', label: 'Model C' },
      { id: 'chat-ok', provider: 'openrouter' },
    ]);
  });

  it('accepts bare arrays and models wrappers, dedupes ids and caps the list', () => {
    assert.equal(parseTheiaModelCatalog([{ id: 'a' }, { id: 'a' }], 'commandcode').length, 1);
    assert.deepEqual(parseTheiaModelCatalog({ models: [{ id: 'm1' }] }, 'byom'), [{ id: 'm1', provider: 'byom' }]);
    const many = Array.from({ length: THEIA_MAX_CATALOG_MODELS + 20 }, (_, index) => ({ id: `m-${index}` }));
    assert.equal(parseTheiaModelCatalog({ data: many }, 'opencode-go').length, THEIA_MAX_CATALOG_MODELS);
    assert.deepEqual(parseTheiaModelCatalog({ unexpected: true }, 'openrouter'), []);
  });
});

describe('fetchTheiaModelCatalog', () => {
  it('fetches provider model lists through the forwarder with ticket and key headers', async () => {
    const cases: Array<{ provider: TheiaProviderCredential['provider']; path: string; baseUrl?: string }> = [
      { provider: 'opencode-go', path: 'openai/v1/models' },
      { provider: 'commandcode', path: 'models' },
      { provider: 'openrouter', path: 'models' },
      { provider: 'byom', path: 'models', baseUrl: 'https://models.example/v1' },
    ];
    for (const entry of cases) {
      const credential: TheiaProviderCredential = { provider: entry.provider, apiKey: ` ${API_KEY} ` };
      if (entry.baseUrl) credential.baseUrl = entry.baseUrl;
      const { fetchImpl, calls } = captureFetch(() => jsonResponse({ data: [{ id: 'model-x' }] }));
      const models = await fetchTheiaModelCatalog(request(credential, fetchImpl, { sessionId: 'session-42' }));
      assert.deepEqual(models, [{ id: 'model-x', provider: entry.provider }]);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'GET');
      assert.equal(calls[0].body, undefined);
      assert.equal(calls[0].url, `https://wisp.flaxia.app/llm/${entry.provider}/${entry.path}`);
      assert.equal(calls[0].headers.get('Authorization'), `Bearer ${API_KEY}`);
      assert.equal(calls[0].headers.get('X-Flaxia-Ticket'), 'tkt-catalog-1');
      assert.equal(calls[0].headers.get('X-Flaxia-Session'), 'session-42');
      assert.equal(calls[0].headers.get('Accept'), 'application/json');
      if (entry.provider === 'byom') {
        assert.equal(calls[0].headers.get('X-Flaxia-Upstream-Base'), 'https://models.example/v1');
      } else {
        assert.equal(calls[0].headers.get('X-Flaxia-Upstream-Base'), null);
      }
    }
  });

  it('uses an explicit base URL and always sends a stable session header', async () => {
    const { fetchImpl, calls } = captureFetch(() => jsonResponse({ data: [] }));
    const credential: TheiaProviderCredential = { provider: 'openrouter', apiKey: API_KEY };
    await fetchTheiaModelCatalog(request(credential, fetchImpl, { llmBaseUrl: 'https://mirror.example' }));
    await fetchTheiaModelCatalog(request(credential, fetchImpl, { llmBaseUrl: 'https://mirror.example' }));
    assert.equal(calls[0].url, 'https://mirror.example/llm/openrouter/models');
    const first = calls[0].headers.get('X-Flaxia-Session');
    const second = calls[1].headers.get('X-Flaxia-Session');
    assert.ok(first && first.length > 0);
    assert.equal(first.trim(), first);
    assert.equal(first, second);
  });

  it('trims explicit session IDs and preserves them', async () => {
    const { fetchImpl, calls } = captureFetch(() => jsonResponse({ data: [] }));
    await fetchTheiaModelCatalog(
      request({ provider: 'openrouter', apiKey: API_KEY }, fetchImpl, { sessionId: '  session-7  ' }),
    );
    assert.equal(calls[0].headers.get('X-Flaxia-Session'), 'session-7');
  });

  it('redacts the api key from HTTP errors and reports status', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({ error: { message: `invalid key ${API_KEY} supplied` } }, 401),
    );
    await assert.rejects(
      () => fetchTheiaModelCatalog(request({ provider: 'openrouter', apiKey: API_KEY }, fetchImpl)),
      (error: unknown) => {
        assert.ok(error instanceof TheiaModelError);
        assert.equal(error.code, 'http_error');
        assert.equal(error.status, 401);
        assert.match(error.message, /HTTP 401/);
        assert.doesNotMatch(error.message, new RegExp(API_KEY));
        assert.match(error.message, /\[redacted\]/);
        return true;
      },
    );
  });

  it('rejects invalid credentials before fetching', async () => {
    const { fetchImpl, calls } = captureFetch(() => jsonResponse({ data: [] }));
    for (const credential of [
      { provider: 'not-a-provider', apiKey: API_KEY } as unknown as TheiaProviderCredential,
      { provider: 'openrouter', apiKey: '   ' } as TheiaProviderCredential,
      { provider: 'byom', apiKey: API_KEY } as TheiaProviderCredential,
    ]) {
      await assert.rejects(
        () => fetchTheiaModelCatalog(request(credential, fetchImpl)),
        (error: unknown) => error instanceof TheiaModelError && error.code === 'config',
      );
    }
    assert.equal(calls.length, 0);
  });

  it('handles invalid JSON, ticket failures, network failures and aborts', async () => {
    const credential: TheiaProviderCredential = { provider: 'commandcode', apiKey: API_KEY };

    const invalidJson = captureFetch(() => jsonResponse('{not json'));
    await assert.rejects(
      () => fetchTheiaModelCatalog(request(credential, invalidJson.fetchImpl)),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'catalog_error',
    );

    await assert.rejects(
      () =>
        fetchTheiaModelCatalog({
          credential,
          fetchImpl: async () => jsonResponse({ data: [] }),
          ticketProvider: {
            getTicket: async () => {
              throw new TheiaModelError('ticket_unavailable', 'nope');
            },
          },
        }),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'ticket_unavailable',
    );

    await assert.rejects(
      () =>
        fetchTheiaModelCatalog({
          credential,
          ticketProvider: fixedTicket(),
          fetchImpl: async () => {
            throw new TypeError('network down');
          },
        }),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'network_error',
    );

    const controller = new AbortController();
    controller.abort();
    const abortedFetch = captureFetch(() => jsonResponse({ data: [] }));
    await assert.rejects(
      () => fetchTheiaModelCatalog(request(credential, abortedFetch.fetchImpl, { signal: controller.signal })),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'aborted',
    );
    assert.equal(abortedFetch.calls.length, 0);
  });
});
