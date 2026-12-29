// Experimental LLM API forwarder for Theia BYOK adapters (docs/wisp.md §10).
//
// Pure/dependency-injectable: tests inject `fetchImpl`. The Worker forwards a
// user's provider key per request and never stores, caches or logs keys,
// request bodies or responses. Flaxia-specific headers are never forwarded.

import { verifyWispTicket } from '../../shared/wisp-ticket.ts';
import { applyCorsHeaders, isAllowedOrigin, preflightHeaders, type WispOriginEnv } from './origin.ts';
import { resolveByomTarget, validateByomBaseUrl, validateUrlPath } from './policy.ts';

export interface WispWorkerEnv extends WispOriginEnv {
  WISP_TICKET_SECRET?: string;
}

export interface LlmDeps {
  fetchImpl?: typeof fetch;
}

export const MAX_LLM_REQUEST_BYTES = 2 * 1024 * 1024;
export const THEIA_USER_AGENT = 'Flaxia-Theia/0.1';
export const OPENROUTER_TITLE = 'Flaxia Theia';

const PROVIDER_BASES = {
  'opencode-go': 'https://opencode.ai/inference/go',
  commandcode: 'https://api.commandcode.ai/provider/v1',
  openrouter: 'https://openrouter.ai/api/v1',
} as const;

type FixedProvider = keyof typeof PROVIDER_BASES;
type Provider = FixedProvider | 'byom';

function isProvider(value: string): value is Provider {
  return value === 'opencode-go' || value === 'commandcode' || value === 'openrouter' || value === 'byom';
}

function jsonResponse(
  body: unknown,
  status: number,
  allowedOrigin: string | null,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  if (allowedOrigin) applyCorsHeaders(headers, allowedOrigin);
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function parseProviderPath(pathname: string): { provider: string; restPath: string } | null {
  if (!pathname.startsWith('/llm/')) return null;
  const afterPrefix = pathname.slice('/llm/'.length);
  if (afterPrefix.length === 0) return null;
  const slash = afterPrefix.indexOf('/');
  if (slash === -1) return { provider: afterPrefix, restPath: '/' };
  return { provider: afterPrefix.slice(0, slash), restPath: afterPrefix.slice(slash) };
}

async function readRequestBody(
  request: Request,
): Promise<{ ok: true; body: Uint8Array<ArrayBuffer> | undefined } | { ok: false }> {
  const declared = Number(request.headers.get('Content-Length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_LLM_REQUEST_BYTES) return { ok: false };
  if (!request.body) return { ok: true, body: undefined };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_LLM_REQUEST_BYTES) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false };
  }
  if (total === 0) return { ok: true, body: new Uint8Array(0) };
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body };
}

export async function handleLlmRequest(request: Request, env: WispWorkerEnv, deps: LlmDeps = {}): Promise<Response> {
  const method = request.method.toUpperCase();
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin, env)) {
    return jsonResponse({ error: 'origin_forbidden' }, 403, null);
  }
  const allowedOrigin = origin;
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: preflightHeaders(allowedOrigin) });
  }
  if (method !== 'GET' && method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, allowedOrigin, { Allow: 'GET, POST, OPTIONS' });
  }

  const secret = env.WISP_TICKET_SECRET;
  if (!secret) return jsonResponse({ error: 'wisp_ticket_unconfigured' }, 503, allowedOrigin);
  const ticket = request.headers.get('X-Flaxia-Ticket');
  if (!ticket) return jsonResponse({ error: 'wisp_unauthorized' }, 401, allowedOrigin);
  const verified = await verifyWispTicket(secret, ticket);
  if (!verified) return jsonResponse({ error: 'wisp_unauthorized' }, 401, allowedOrigin);

  const url = new URL(request.url);
  const parsedPath = parseProviderPath(url.pathname);
  if (!parsedPath) return jsonResponse({ error: 'unknown_provider' }, 404, allowedOrigin);
  const { provider, restPath } = parsedPath;
  if (!isProvider(provider)) return jsonResponse({ error: 'unknown_provider' }, 404, allowedOrigin);

  let targetUrl: URL;
  if (provider === 'byom') {
    const rawBase = request.headers.get('X-Flaxia-Upstream-Base');
    if (!rawBase) return jsonResponse({ error: 'byom_base_required' }, 400, allowedOrigin);
    const validated = validateByomBaseUrl(rawBase);
    if (!validated.ok) return jsonResponse({ error: validated.reason }, validated.status, allowedOrigin);
    const resolved = resolveByomTarget(validated.base, restPath, url.search);
    if (!resolved.ok) return jsonResponse({ error: resolved.reason }, 400, allowedOrigin);
    targetUrl = resolved.url;
  } else {
    const safeRest = validateUrlPath(restPath);
    if (!safeRest) return jsonResponse({ error: 'invalid_path' }, 400, allowedOrigin);
    const base = PROVIDER_BASES[provider as FixedProvider];
    try {
      targetUrl = new URL(`${base}${safeRest}${url.search}`);
    } catch {
      return jsonResponse({ error: 'invalid_path' }, 400, allowedOrigin);
    }
    if (targetUrl.origin !== new URL(base).origin) {
      return jsonResponse({ error: 'invalid_path' }, 400, allowedOrigin);
    }
  }

  const upstreamHeaders = new Headers();
  const authorization = request.headers.get('Authorization');
  if (authorization) upstreamHeaders.set('Authorization', authorization);
  const contentType = request.headers.get('Content-Type');
  if (contentType) upstreamHeaders.set('Content-Type', contentType);
  const accept = request.headers.get('Accept');
  if (accept) upstreamHeaders.set('Accept', accept);
  const clientSessionId = request.headers.get('X-Flaxia-Session')?.trim() ?? '';
  // Provider session headers are mandatory for opencode-go/commandcode. Fall
  // back to a stable per-user ID from the verified ticket; never log it.
  const fallbackSessionId = `flaxia-user-${verified.userId}`;

  if (provider === 'opencode-go') {
    const sessionHeader = request.headers.get('x-opencode-session')?.trim() || clientSessionId || fallbackSessionId;
    upstreamHeaders.set('x-opencode-session', sessionHeader);
    upstreamHeaders.set('User-Agent', THEIA_USER_AGENT);
  } else if (provider === 'commandcode') {
    const sessionHeader = request.headers.get('CommandCode-Session-Id')?.trim() || clientSessionId || fallbackSessionId;
    upstreamHeaders.set('CommandCode-Session-Id', sessionHeader);
  } else if (provider === 'openrouter') {
    upstreamHeaders.set('HTTP-Referer', allowedOrigin || 'https://flaxia.app');
    upstreamHeaders.set('X-OpenRouter-Title', OPENROUTER_TITLE);
  }

  let body: Uint8Array<ArrayBuffer> | undefined;
  if (method === 'POST') {
    const read = await readRequestBody(request);
    if (!read.ok) return jsonResponse({ error: 'request_too_large' }, 413, allowedOrigin);
    body = read.body;
  }

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let upstream: Response;
  try {
    upstream = await fetchImpl(targetUrl.toString(), {
      method,
      headers: upstreamHeaders,
      body,
      redirect: 'manual',
    });
  } catch {
    // Never include the upstream error text: it could carry provider details or
    // request context. Keep the failure opaque.
    return jsonResponse({ error: 'upstream_failure' }, 502, allowedOrigin);
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonResponse({ error: 'upstream_redirect_blocked' }, 502, allowedOrigin);
  }

  const responseHeaders = new Headers();
  const upstreamContentType = upstream.headers.get('Content-Type');
  if (upstreamContentType) responseHeaders.set('Content-Type', upstreamContentType);
  const retryAfter = upstream.headers.get('Retry-After');
  if (retryAfter) responseHeaders.set('Retry-After', retryAfter);
  responseHeaders.set('Cache-Control', 'no-store');
  applyCorsHeaders(responseHeaders, allowedOrigin);

  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
