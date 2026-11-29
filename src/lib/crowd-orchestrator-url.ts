/**
 * Orchestrator base URL for the browser Crowd node.
 *
 * Flaxia's host app chooses where its visitors' nodes register/signal, without
 * changing `@flaxia/node`. The value is baked in at build time (Vite `define`),
 * so changing it requires a rebuild/redeploy — it is not a runtime secret.
 */

export const DEFAULT_CROWD_ORCHESTRATOR_URL = 'https://crowd.flaxia.app';

function rejected(reason: string): string {
  // Never echo the configured value: an invalid URL may contain userinfo.
  console.warn(`[crowd] ignoring VITE_CROWD_ORCHESTRATOR_URL (${reason}); using ${DEFAULT_CROWD_ORCHESTRATOR_URL}`);
  return DEFAULT_CROWD_ORCHESTRATOR_URL;
}

/**
 * Validate a configured orchestrator URL and return the base the node uses for
 * `POST /crowd/nodes/register` and `wss:///crowd/signal`.
 *
 * Accepted: HTTPS, no userinfo, no query/hash, default port (443) only.
 * A path prefix is preserved; a trailing `/crowd` is dropped because the node
 * appends the `/crowd/*` routes itself (same rule as the SDK client base URL).
 * Anything else fails closed to {@link DEFAULT_CROWD_ORCHESTRATOR_URL}.
 */
export function resolveCrowdOrchestratorUrl(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw.trim() === '') return DEFAULT_CROWD_ORCHESTRATOR_URL;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return rejected('not a valid URL');
  }
  if (url.protocol !== 'https:') return rejected('HTTPS required');
  if (url.username || url.password) return rejected('userinfo is not allowed');
  if (url.search || url.hash) return rejected('query/hash are not allowed');
  if (url.port && url.port !== '443') return rejected('only port 443 is allowed');
  if (!url.hostname) return rejected('missing hostname');

  let path = url.pathname.replace(/\/+$/, '');
  if (path === '/crowd') path = '';
  return `${url.origin}${path}`;
}

/**
 * Read the build-time value. Vite replaces this exact member expression; the
 * guard keeps the module importable from Node tests that bypass Vite.
 */
export function configuredCrowdOrchestratorUrl(): string | undefined {
  if (typeof import.meta.env === 'undefined') return undefined;
  return import.meta.env.VITE_CROWD_ORCHESTRATOR_URL;
}
