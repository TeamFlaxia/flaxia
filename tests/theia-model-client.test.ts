// Theia model client: ticket cache, forwarder URLs/headers, SSE streaming,
// non-SSE JSON, safe errors and abort handling.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createTheiaTicketProvider,
  normalizeTheiaLlmBase,
  streamTheiaChatCompletion,
  TheiaModelError,
  type TheiaModelRequest,
  type TheiaModelStreamEvent,
  type TheiaTicketProvider,
  type TheiaWispTicket,
  toOpenAiTools,
} from '../src/lib/theia/model-client.ts';
import { resolveTheiaSessionId, THEIA_SESSION_HEADER, theiaSessionIdForThread } from '../src/lib/theia/session.ts';
import type { TheiaProviderCredential, TheiaToolDefinition } from '../src/lib/theia/types.ts';

const API_KEY = 'sk-secret-12345';

function fixedTicket(overrides: Partial<TheiaWispTicket> = {}): TheiaTicketProvider {
  return {
    getTicket: async () => ({
      ticket: 'tkt-1',
      expiresAt: 9_999_999_999,
      llmBaseUrl: 'https://wisp.flaxia.app/llm',
      ...overrides,
    }),
  };
}

function jsonResponse(body: unknown, status = 200, contentType = 'application/json'): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

function sseResponse(body: string, chunkSize = 4, contentType: string | null = 'text/event-stream'): Response {
  const bytes = new TextEncoder().encode(body);
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      const next = bytes.slice(offset, offset + chunkSize);
      offset += next.length;
      controller.enqueue(next);
    },
  });
  const headers: Record<string, string> = contentType === null ? {} : { 'Content-Type': contentType };
  return new Response(stream, { status: 200, headers });
}

interface CapturedCall {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}

function captureFetch(responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: JSON.parse(bodyText) as Record<string, unknown>,
      signal: init?.signal,
    });
    return responder(url, init);
  };
  return { fetchImpl, calls };
}

async function collect(generator: AsyncGenerator<TheiaModelStreamEvent>): Promise<TheiaModelStreamEvent[]> {
  const events: TheiaModelStreamEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

function baseRequest(
  credential: TheiaProviderCredential,
  fetchImpl: typeof fetch,
  extra: Partial<TheiaModelRequest> = {},
): TheiaModelRequest {
  return {
    credential,
    messages: [{ role: 'user', content: 'Hello' }],
    ticketProvider: fixedTicket(),
    fetchImpl,
    ...extra,
  };
}

describe('ticket provider', () => {
  it('caches a ticket and refreshes before expiry', async () => {
    let now = 1_000_000;
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return jsonResponse({
        ticket: `ticket-${calls}`,
        expiresAt: calls === 1 ? 1_300 : 1_600,
        ttlSeconds: 300,
        wispUrl: 'wss://wisp.flaxia.app/',
        llmBaseUrl: 'https://wisp.flaxia.app/llm',
      });
    };
    const provider = createTheiaTicketProvider({ fetchImpl, now: () => now, endpoint: '/api/test-ticket' });
    const first = await provider.getTicket();
    assert.equal(first.ticket, 'ticket-1');
    assert.equal(first.expiresAt, 1_300);
    assert.equal(first.ttlSeconds, 300);
    assert.equal(first.wispUrl, 'wss://wisp.flaxia.app/');
    assert.equal(first.llmBaseUrl, 'https://wisp.flaxia.app/llm');
    const second = await provider.getTicket();
    assert.equal(second.ticket, 'ticket-1');
    assert.equal(calls, 1);

    // expiresAt*1000 - 30_000 is 1_270_000.
    now = 1_269_999;
    assert.equal((await provider.getTicket()).ticket, 'ticket-1');
    assert.equal(calls, 1);
    now = 1_270_000;
    assert.equal((await provider.getTicket()).ticket, 'ticket-2');
    assert.equal(calls, 2);
  });

  it('posts to the ticket endpoint with credentials and falls back to the default LLM base', async () => {
    let seen: { url: string; init: RequestInit | undefined } | null = null;
    const fetchImpl: typeof fetch = async (input, init) => {
      seen = { url: String(input), init };
      return jsonResponse({ ticket: 't', expiresAt: 1_500, llmBaseUrl: 'ftp://bad' });
    };
    const provider = createTheiaTicketProvider({ fetchImpl, now: () => 1_000_000 });
    const ticket = await provider.getTicket();
    assert.equal(ticket.llmBaseUrl, 'https://wisp.flaxia.app/llm');
    assert.deepEqual(seen, {
      url: 'https://wisp.flaxia.app/api/theia/wisp-ticket',
      init: { method: 'POST', credentials: 'include', headers: { Accept: 'application/json' } },
    });
  });

  it('prefers the Wisp-domain endpoint and falls back to the same-origin API', async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://wisp.flaxia.app/api/theia/wisp-ticket') {
        return jsonResponse({ error: 'not_found' }, 404);
      }
      if (url === '/api/theia/wisp-ticket') {
        return jsonResponse({ ticket: 'fallback-ticket', expiresAt: 1_500 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    };
    const provider = createTheiaTicketProvider({ fetchImpl, now: () => 1_000_000 });
    const ticket = await provider.getTicket();
    assert.equal(ticket.ticket, 'fallback-ticket');
    assert.deepEqual(calls, ['https://wisp.flaxia.app/api/theia/wisp-ticket', '/api/theia/wisp-ticket']);

    const explicitCalls: string[] = [];
    const explicitProvider = createTheiaTicketProvider({
      fetchImpl: async (input) => {
        explicitCalls.push(String(input));
        return jsonResponse({ ticket: 'override', expiresAt: 1_500 });
      },
      now: () => 1_000_000,
      endpoint: '/api/explicit-ticket',
    });
    assert.equal((await explicitProvider.getTicket()).ticket, 'override');
    assert.deepEqual(explicitCalls, ['/api/explicit-ticket']);
  });

  it('returns safe ticket_unavailable errors', async () => {
    const failingNetwork = createTheiaTicketProvider({
      fetchImpl: async () => {
        throw new Error(`network failed ${API_KEY}`);
      },
    });
    await assert.rejects(
      () => failingNetwork.getTicket(),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'ticket_unavailable',
    );
    const httpFail = createTheiaTicketProvider({
      fetchImpl: async () => jsonResponse({ error: 'wisp_ticket_unconfigured' }, 503),
    });
    await assert.rejects(
      () => httpFail.getTicket(),
      (error: unknown) =>
        error instanceof TheiaModelError &&
        error.code === 'ticket_unavailable' &&
        error.status === 503 &&
        !error.message.includes(API_KEY),
    );
    const badPayload = createTheiaTicketProvider({ fetchImpl: async () => jsonResponse({ ticket: '' }) });
    await assert.rejects(
      () => badPayload.getTicket(),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'ticket_unavailable',
    );
  });
});

describe('forwarder URL and request shape', () => {
  it('normalizes the ticket llm base and supports an explicit origin URL', () => {
    assert.equal(normalizeTheiaLlmBase('https://wisp.flaxia.app/llm'), 'https://wisp.flaxia.app');
    assert.equal(normalizeTheiaLlmBase('https://wisp.flaxia.app/llm/'), 'https://wisp.flaxia.app');
    assert.equal(normalizeTheiaLlmBase('https://wisp.flaxia.app/'), 'https://wisp.flaxia.app');
    assert.equal(normalizeTheiaLlmBase('https://wisp.flaxia.app'), 'https://wisp.flaxia.app');
  });

  it('builds provider-specific paths, headers and body', async () => {
    const cases: Array<{
      provider: TheiaProviderCredential['provider'];
      path: string;
      baseUrl?: string;
    }> = [
      { provider: 'opencode-go', path: '/llm/opencode-go/openai/v1/chat/completions' },
      { provider: 'commandcode', path: '/llm/commandcode/chat/completions' },
      { provider: 'openrouter', path: '/llm/openrouter/chat/completions' },
      { provider: 'byom', path: '/llm/byom/chat/completions', baseUrl: 'https://models.example/v1' },
    ];
    for (const entry of cases) {
      const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
      const credential: TheiaProviderCredential = {
        provider: entry.provider,
        apiKey: API_KEY,
        defaultModel: 'model-default',
        ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
      };
      const events = await collect(
        streamTheiaChatCompletion(
          baseRequest(credential, fetchImpl, {
            sessionId: 'session-1',
            messages: [
              { role: 'system', content: 'sys' },
              { role: 'user', content: 'hi' },
            ],
          }),
        ),
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `https://wisp.flaxia.app${entry.path}`);
      assert.equal(calls[0].method, 'POST');
      const headers = calls[0].headers;
      assert.equal(headers.get('Content-Type'), 'application/json');
      assert.equal(headers.get('Accept'), 'text/event-stream');
      assert.equal(headers.get('Authorization'), `Bearer ${API_KEY}`);
      assert.equal(headers.get('X-Flaxia-Ticket'), 'tkt-1');
      assert.equal(headers.get('X-Flaxia-Session'), 'session-1');
      assert.equal(headers.get('x-opencode-session'), null);
      assert.equal(headers.get('CommandCode-Session-Id'), null);
      assert.equal(headers.get('HTTP-Referer'), null);
      if (entry.provider === 'byom') {
        assert.equal(headers.get('X-Flaxia-Upstream-Base'), entry.baseUrl);
      } else {
        assert.equal(headers.get('X-Flaxia-Upstream-Base'), null);
      }
      assert.equal(calls[0].body.model, 'model-default');
      assert.equal(calls[0].body.stream, true);
      assert.deepEqual(calls[0].body.stream_options, { include_usage: true });
      assert.deepEqual(calls[0].body.messages, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ]);
      assert.equal(calls[0].body.tools, undefined);
      assert.equal(calls[0].body.tool_choice, undefined);
      assert.deepEqual(events, [{ type: 'done', content: '', toolCalls: [] }]);
    }
  });

  it('always sends a trimmed, stable X-Flaxia-Session header', async () => {
    const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    const credential: TheiaProviderCredential = { provider: 'commandcode', apiKey: API_KEY, defaultModel: 'm' };
    const extras: Array<Partial<TheiaModelRequest>> = [{ sessionId: '   ' }, {}];
    for (const extra of extras) {
      await collect(streamTheiaChatCompletion(baseRequest(credential, fetchImpl, extra)));
    }
    const first = calls[0].headers.get(THEIA_SESSION_HEADER);
    const second = calls[1].headers.get(THEIA_SESSION_HEADER);
    assert.ok(first && first.length > 0);
    assert.equal(first.trim(), first);
    assert.equal(first, second);

    const trimmed = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    await collect(
      streamTheiaChatCompletion(baseRequest(credential, trimmed.fetchImpl, { sessionId: '  session-9  ' })),
    );
    assert.equal(trimmed.calls[0].headers.get(THEIA_SESSION_HEADER), 'session-9');
  });

  it('normalizes a pasted Authorization/Bearer prefix before sending', async () => {
    const { fetchImpl, calls } = captureFetch(() =>
      sseResponse('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
    );
    const events = await collect(
      streamTheiaChatCompletion(
        baseRequest(
          { provider: 'commandcode', apiKey: ' Authorization: Bearer "user_abc123" ', defaultModel: 'm' },
          fetchImpl,
        ),
      ),
    );
    assert.equal(
      events.some((event) => event.type === 'done'),
      true,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.get('Authorization'), 'Bearer user_abc123');
  });

  it('uses an explicit origin base and request model over the default model', async () => {
    const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    await collect(
      streamTheiaChatCompletion(
        baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'default-model' }, fetchImpl, {
          model: 'override-model',
          llmBaseUrl: 'https://proxy.example',
          ticketProvider: fixedTicket({ llmBaseUrl: 'https://wisp.flaxia.app/llm' }),
        }),
      ),
    );
    assert.equal(calls[0].url, 'https://proxy.example/llm/openrouter/chat/completions');
    assert.equal(calls[0].body.model, 'override-model');
  });

  it('maps tools to OpenAI function tools', async () => {
    const tool: TheiaToolDefinition = {
      name: 'run_command',
      description: 'Run a command',
      actionKind: 'execute',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
      },
      async execute() {
        return { output: null };
      },
    };
    assert.deepEqual(toOpenAiTools([tool]), [
      {
        type: 'function',
        function: { name: 'run_command', description: 'Run a command', parameters: tool.parameters },
      },
    ]);
    const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    await collect(
      streamTheiaChatCompletion(
        baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl, { tools: [tool] }),
      ),
    );
    assert.deepEqual(calls[0].body.tools, toOpenAiTools([tool]));
    assert.equal(calls[0].body.tool_choice, 'auto');
  });

  it('rejects missing key, invalid config and missing model', async () => {
    const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: '  ' }, fetchImpl, { model: 'm' })),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'config',
    );
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(baseRequest({ provider: 'byom', apiKey: API_KEY }, fetchImpl, { model: 'm' })),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'config',
    );
    await assert.rejects(
      () => collect(streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY }, fetchImpl))),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'model_required',
    );
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: '   ' }, fetchImpl),
          ),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'model_required',
    );
    assert.equal(calls.length, 0);
  });
});

describe('theia session helper', () => {
  it('exposes the header name and trims explicit IDs', () => {
    assert.equal(THEIA_SESSION_HEADER, 'X-Flaxia-Session');
    assert.equal(resolveTheiaSessionId('session-1'), 'session-1');
    assert.equal(resolveTheiaSessionId('  session-2  '), 'session-2');
  });

  it('returns a stable non-empty fallback for missing or blank IDs', () => {
    const fallback = resolveTheiaSessionId();
    assert.ok(fallback.length > 0);
    assert.equal(fallback.trim(), fallback);
    assert.match(fallback, /^theia-/);
    assert.equal(resolveTheiaSessionId(undefined), fallback);
    assert.equal(resolveTheiaSessionId(null), fallback);
    assert.equal(resolveTheiaSessionId('   '), fallback);
  });

  it('builds thread-scoped IDs and falls back without a thread', () => {
    assert.equal(theiaSessionIdForThread('thread-1'), 'theia-agent:thread-1');
    assert.equal(theiaSessionIdForThread('  thread-1  '), 'theia-agent:thread-1');
    assert.notEqual(theiaSessionIdForThread('thread-1'), theiaSessionIdForThread('thread-2'));
    assert.equal(theiaSessionIdForThread(null), resolveTheiaSessionId());
    assert.equal(theiaSessionIdForThread(undefined), resolveTheiaSessionId());
    assert.equal(theiaSessionIdForThread('   '), resolveTheiaSessionId());
  });
});

describe('SSE streaming', () => {
  it('strips inline <think> blocks from streamed deltas and done text', async () => {
    const { fetchImpl } = captureFetch(() =>
      sseResponse(
        'data: {"choices":[{"delta":{"content":"<think>secret reasoning</think>Hello"}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      ),
    );
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    const text = events
      .filter((event): event is { type: 'text-delta'; text: string } => event.type === 'text-delta')
      .map((event) => event.text)
      .join('');
    assert.equal(text, 'Hello world');
    const done = events.find((event) => event.type === 'done');
    assert.equal(done?.type === 'done' ? done.content : null, 'Hello world');
  });

  it('emits thinking-delta events for <think> and reasoning_content without polluting done text', async () => {
    const { fetchImpl } = captureFetch(() =>
      sseResponse(
        'data: {"choices":[{"delta":{"content":"<think>secret reasoning</think>Hello"}}]}\n\n' +
          'data: {"choices":[{"delta":{"reasoning_content":"more thought","content":" world"}}]}\n\n' +
          'data: [DONE]\n\n',
      ),
    );
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    const thinking = events
      .filter((event): event is { type: 'thinking-delta'; text: string } => event.type === 'thinking-delta')
      .map((event) => event.text)
      .join('');
    assert.equal(thinking, 'secret reasoningmore thought');
    const text = events
      .filter((event): event is { type: 'text-delta'; text: string } => event.type === 'text-delta')
      .map((event) => event.text)
      .join('');
    assert.equal(text, 'Hello world');
    const done = events.find((event) => event.type === 'done');
    assert.equal(done?.type === 'done' ? done.content : null, 'Hello world');
  });

  it('parses chunks split across boundaries, multiline data, tool deltas, usage, finish and DONE', async () => {
    const sse = [
      ': keep-alive\r\n',
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"lo "}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"run_command","arguments":"{\\"comm"}}]}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"and\\":\\"echo hi\\"}"}}]}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"echo","arguments":"{\\"text\\":\\"x\\"}"}}]}}]}\r\n\r\n',
      'data: {"choices":[{"delta":\n',
      'data: {"content":"ml"}}]}',
      '\r\n\r\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
    ].join('');
    const { fetchImpl } = captureFetch(() => sseResponse(sse, 5));
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    const deltas = events.filter((entry) => entry.type === 'text-delta');
    assert.deepEqual(
      deltas.map((entry) => (entry.type === 'text-delta' ? entry.text : '')),
      ['Hel', 'lo ', 'ml'],
    );
    const done = events[events.length - 1];
    assert.equal(done.type, 'done');
    assert.equal(events.length, 4);
    if (done.type !== 'done') return;
    assert.equal(done.content, 'Hello ml');
    assert.deepEqual(done.toolCalls, [
      { callId: 'call_a', tool: 'run_command', args: { command: 'echo hi' } },
      { callId: 'call_b', tool: 'echo', args: { text: 'x' } },
    ]);
    assert.deepEqual(done.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    assert.equal(done.finishReason, 'tool_calls');
  });

  it('flags invalid tool argument JSON and generates missing call ids', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"run_command","arguments":"{not json"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"arguments":""}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"name":"echo","arguments":"{}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const { fetchImpl } = captureFetch(() => sseResponse(sse, 3));
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    const done = events[events.length - 1];
    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.toolCalls.length, 2);
    assert.equal(done.toolCalls[0].tool, 'run_command');
    assert.deepEqual(done.toolCalls[0].args, {});
    assert.match(done.toolCalls[0].argsError ?? '', /Invalid tool arguments JSON/);
    assert.ok(done.toolCalls[0].callId.length > 0);
    assert.ok(done.toolCalls[1].callId.length > 0);
    assert.notEqual(done.toolCalls[0].callId, done.toolCalls[1].callId);
    assert.deepEqual(done.toolCalls[1].args, {});
    assert.equal(done.toolCalls[1].argsError, undefined);
  });

  it('falls back to unique ids without crypto.randomUUID', async () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      const sse =
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"a","arguments":"{}"}},{"index":1,"function":{"name":"b","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n';
      const { fetchImpl } = captureFetch(() => sseResponse(sse, 8));
      const events = await collect(
        streamTheiaChatCompletion(
          baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
        ),
      );
      const done = events[events.length - 1];
      assert.equal(done.type, 'done');
      if (done.type !== 'done') return;
      assert.equal(done.toolCalls.length, 2);
      assert.notEqual(done.toolCalls[0].callId, done.toolCalls[1].callId);
      assert.match(done.toolCalls[0].callId, /^call_\d+_0_/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });
  it('sniffs SSE payloads served with text/plain or no content type and streams deltas before close', async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n' +
      'data: [DONE]\n\n';
    for (const contentType of ['text/plain', null]) {
      const { fetchImpl } = captureFetch(() => sseResponse(sse, 5, contentType));
      const events = await collect(
        streamTheiaChatCompletion(
          baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
        ),
      );
      const deltas = events
        .filter((event): event is { type: 'text-delta'; text: string } => event.type === 'text-delta')
        .map((event) => event.text);
      assert.deepEqual(deltas, ['Hel', 'lo']);
      const done = events.at(-1);
      assert.equal(done?.type, 'done');
      if (done?.type === 'done') assert.equal(done.content, 'Hello');
    }

    const encoder = new TextEncoder();
    let enqueueRest: (() => void) | null = null;
    const { fetchImpl } = captureFetch(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'));
          enqueueRest = () => {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
              ),
            );
            controller.close();
          };
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/plain' } });
    });
    const generator = streamTheiaChatCompletion(
      baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('SSE payload was not streamed incrementally')), 250);
    });
    const first = await Promise.race([generator.next(), timeout]);
    if (timer) clearTimeout(timer);
    assert.equal(first.done, false);
    if (first.done) return;
    assert.deepEqual(first.value, { type: 'text-delta', text: 'Hel' });
    enqueueRest?.();
    const rest: TheiaModelStreamEvent[] = [];
    for await (const event of generator) rest.push(event);
    const done = rest.at(-1);
    assert.equal(done?.type, 'done');
    if (done?.type === 'done') assert.equal(done.content, 'Hello');
  });
});

describe('non-SSE JSON and errors', () => {
  it('sniffs JSON bodies served with text/plain as JSON completions', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({ choices: [{ message: { content: 'Plain JSON' }, finish_reason: 'stop' }] }, 200, 'text/plain'),
    );
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    assert.deepEqual(events[0], { type: 'text-delta', text: 'Plain JSON' });
    const done = events.at(-1);
    assert.equal(done?.type, 'done');
    if (done?.type === 'done') assert.equal(done.content, 'Plain JSON');
  });

  it('parses a non-SSE Chat Completions response with content, tool calls and usage', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              content: 'Hi there',
              tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'run_command', arguments: '{"command":"ls"}' } },
                { id: 'call_2', type: 'function', function: { name: 'echo', arguments: '{"text":"x"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
    );
    const events = await collect(
      streamTheiaChatCompletion(baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl)),
    );
    assert.deepEqual(events[0], { type: 'text-delta', text: 'Hi there' });
    const done = events[1];
    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.content, 'Hi there');
    assert.deepEqual(done.toolCalls, [
      { callId: 'call_1', tool: 'run_command', args: { command: 'ls' } },
      { callId: 'call_2', tool: 'echo', args: { text: 'x' } },
    ]);
    assert.deepEqual(done.usage, { inputTokens: 3, outputTokens: 4, totalTokens: 7 });
    assert.equal(done.finishReason, 'tool_calls');
  });

  it('extracts cached input tokens and Anthropic-style token counts from usage shapes', async () => {
    const cases: Array<{ usage: Record<string, unknown>; expected: Record<string, number> }> = [
      {
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          prompt_tokens_details: { cached_tokens: 4 },
        },
        expected: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedInputTokens: 4 },
      },
      {
        usage: { prompt_tokens: 10, completion_tokens: 5, input_tokens_details: { cached_tokens: 3 } },
        expected: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 3 },
      },
      {
        usage: { prompt_tokens: 10, completion_tokens: 5, cached_tokens: 2 },
        expected: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2 },
      },
      {
        usage: { input_tokens: 8, output_tokens: 2, cache_read_input_tokens: 6 },
        expected: { inputTokens: 8, outputTokens: 2, cachedInputTokens: 6 },
      },
      {
        usage: { prompt_tokens: 12, completion_tokens: 3, prompt_cache_hit_tokens: 7 },
        expected: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 7 },
      },
    ];
    for (const testCase of cases) {
      const { fetchImpl } = captureFetch(() =>
        jsonResponse({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: testCase.usage,
        }),
      );
      const events = await collect(
        streamTheiaChatCompletion(
          baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
        ),
      );
      const done = events.find((event) => event.type === 'done');
      assert.equal(done?.type, 'done');
      if (!done || done.type !== 'done') continue;
      assert.deepEqual(done.usage, testCase.expected);
    }
  });

  it('reports HTTP errors without leaking the api key and truncates long bodies', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({ error: { message: `rate limited for ${API_KEY} ${'x'.repeat(800)}` } }, 429),
    );
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
          ),
        ),
      (error: unknown) => {
        assert.ok(error instanceof TheiaModelError);
        assert.equal(error.code, 'http_error');
        assert.equal(error.status, 429);
        assert.match(error.message, /HTTP 429/);
        assert.match(error.message, /rate limited/);
        assert.ok(!error.message.includes(API_KEY));
        assert.ok(error.message.includes('[redacted]'));
        assert.ok(error.message.length <= 560);
        return true;
      },
    );
  });

  it('reports stream errors and invalid stream JSON safely', async () => {
    const streamErrorFetch = captureFetch(() =>
      sseResponse(`data: {"error":{"message":"upstream failed ${API_KEY}"}}\n\n`),
    );
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, streamErrorFetch.fetchImpl),
          ),
        ),
      (error: unknown) => {
        assert.ok(error instanceof TheiaModelError);
        assert.equal(error.code, 'stream_error');
        assert.ok(!error.message.includes(API_KEY));
        assert.match(error.message, /upstream failed/);
        return true;
      },
    );
    const badJsonFetch = captureFetch(() => sseResponse('data: {not-json\n\n'));
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, badJsonFetch.fetchImpl),
          ),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'stream_error',
    );
    const badJsonBody = captureFetch(() => jsonResponse('not json', 200, 'application/json'));
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, badJsonBody.fetchImpl),
          ),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'stream_error',
    );
  });

  it('maps network failures to network_error', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error(`connect failed ${API_KEY}`);
    };
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl),
          ),
        ),
      (error: unknown) =>
        error instanceof TheiaModelError && error.code === 'network_error' && !error.message.includes(API_KEY),
    );
  });

  it('aborts before the request and mid-stream', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const { fetchImpl, calls } = captureFetch(() => sseResponse('data: [DONE]\n\n'));
    await assert.rejects(
      () =>
        collect(
          streamTheiaChatCompletion(
            baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, fetchImpl, {
              signal: preAborted.signal,
            }),
          ),
        ),
      (error: unknown) => error instanceof TheiaModelError && error.code === 'aborted',
    );
    assert.equal(calls.length, 0);

    const controller = new AbortController();
    const encoder = new TextEncoder();
    const hangFetch: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    const seen: string[] = [];
    await assert.rejects(
      async () => {
        for await (const event of streamTheiaChatCompletion(
          baseRequest({ provider: 'openrouter', apiKey: API_KEY, defaultModel: 'm' }, hangFetch, {
            signal: controller.signal,
          }),
        )) {
          if (event.type === 'text-delta') {
            seen.push(event.text);
            controller.abort();
          }
        }
      },
      (error: unknown) => error instanceof TheiaModelError && error.code === 'aborted',
    );
    assert.deepEqual(seen, ['Hi']);
  });
});
