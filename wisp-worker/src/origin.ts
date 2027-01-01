// Origin allowlist and CORS helpers for the Wisp Worker.
//
// Production origins come from WISP_ALLOWED_ORIGINS (comma-separated). Local
// development/test environments additionally allow localhost origins so the
// SvelteKit dev server can talk to `wrangler dev` on another port.

export interface WispOriginEnv {
  ENVIRONMENT?: string;
  WISP_ALLOWED_ORIGINS?: string;
}

const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export const CORS_ALLOW_HEADERS = [
  'Authorization',
  'Content-Type',
  'Accept',
  'X-Flaxia-Ticket',
  'X-Flaxia-Session',
  'X-Flaxia-Upstream-Base',
  'x-opencode-session',
  'CommandCode-Session-Id',
  'HTTP-Referer',
  'X-OpenRouter-Title',
].join(', ');

export function isAllowedOrigin(origin: string | null | undefined, env: WispOriginEnv): origin is string {
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  // Only a serialized origin (scheme + host + optional port), never a URL with
  // a path, query or trailing slash.
  if (parsed.origin !== origin) return false;

  const entries = (env.WISP_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of entries) {
    if (entry === origin) return true;
    try {
      if (new URL(entry).origin === origin) return true;
    } catch {
      // ignore malformed allowlist entries
    }
  }

  if (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test') {
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const hostname = parsed.hostname.toLowerCase();
      if (LOCAL_DEV_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) return true;
    }
  }
  return false;
}

export function applyCorsHeaders(headers: Headers, origin: string): void {
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Vary', 'Origin');
}

export function preflightHeaders(origin: string): Headers {
  const headers = new Headers();
  applyCorsHeaders(headers, origin);
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  headers.set('Access-Control-Max-Age', '600');
  headers.set('Cache-Control', 'no-store');
  return headers;
}
