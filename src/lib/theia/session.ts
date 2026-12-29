// Flaxia Theia session IDs: mandatory session affinity for provider requests
// (docs/theia.md, docs/wisp.md §10). Session IDs are routing identifiers, not
// secrets: never log tickets, keys or request bodies alongside them.

export const THEIA_SESSION_HEADER = 'X-Flaxia-Session';

export const THEIA_AGENT_SESSION_ID = 'theia-agent';

let fallbackSessionId: string | null = null;

function generateFallbackSessionId(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj?.randomUUID) return `${THEIA_AGENT_SESSION_ID}-${cryptoObj.randomUUID()}`;
  return `${THEIA_AGENT_SESSION_ID}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Resolve a non-empty session ID for a Theia provider request. Trims explicit
 * values; when absent or whitespace, returns a stable module-wide fallback so
 * repeated requests in one tab reuse the same routing/cache ID.
 */
export function resolveTheiaSessionId(value?: string | null): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed) return trimmed;
  if (!fallbackSessionId) fallbackSessionId = generateFallbackSessionId();
  return fallbackSessionId;
}

/**
 * Stable, thread-scoped session ID for a Theia chat thread, or the module-wide
 * fallback when no thread exists. Subagent child IDs derive from the parent
 * (`${parent}:subagent:${op}`) in the agent runtime.
 */
export function theiaSessionIdForThread(threadId?: string | null): string {
  const trimmed = typeof threadId === 'string' ? threadId.trim() : '';
  if (trimmed) return `${THEIA_AGENT_SESSION_ID}:${trimmed}`;
  return resolveTheiaSessionId();
}
