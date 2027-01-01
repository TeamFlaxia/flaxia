// Origin allowlist and CORS helpers for the Wisp Worker.
//
// Production origins come from WISP_ALLOWED_ORIGINS (comma-separated) and
// include the native app origins (Tauri / Capacitor WebViews), whose custom
// schemes have an opaque `URL.origin` (`'null'`), so exact-string canonical
// origin matching is required. Local development/test environments additionally
// allow http/https localhost origins so the SvelteKit dev server can talk to
// `wrangler dev` on another port.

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

// Serialize scheme + host, rejecting opaque/non-hierarchical URLs and embedded
// credentials. `new URL('tauri://localhost').origin` is `'null'`, so building
// this ourselves is the only way to canonicalize custom-scheme origins.
function serializedOrigin(value: string): string | null {
  if (!value || value.includes('?') || value.includes('#') || value.includes('@')) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (!parsed.host || parsed.username || parsed.password) return null;
  return `${parsed.protocol}//${parsed.host}`;
}

export function isAllowedOrigin(origin: string | null | undefined, env: WispOriginEnv): origin is string {
  if (!origin) return false;
  const canonical = serializedOrigin(origin);
  // Only an exact serialized origin (scheme + host + optional port), never a
  // URL with a path, query, fragment, trailing slash or credentials.
  if (!canonical || canonical !== origin) return false;

  const entries = (env.WISP_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of entries) {
    if (entry === origin) return true;
    if (serializedOrigin(entry) === canonical) return true;
  }

  if (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test') {
    const parsed = new URL(origin);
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
