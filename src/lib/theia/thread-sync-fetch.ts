// Low-level fetch helpers for the Theia thread sync API (fail-soft).
import {
  isValidBaseUpdatedAt,
  isValidTheiaSyncRow,
  THEIA_SYNC_API_PATH,
  THEIA_SYNC_MAX_PAYLOAD_CHARS,
} from '../../../shared/theia-sync.ts';
import type { ListOutcome, PutOutcome, TheiaSyncEnvelope } from './thread-sync-types.ts';

export type SafeFetchResult = { ok: true; response: Response } | { ok: false; status: 'offline' };

export function toFetch(fetchImpl?: typeof fetch): typeof fetch {
  if (fetchImpl) return fetchImpl;
  return (input, init) => fetch(input, init);
}

export async function safeFetch(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<SafeFetchResult> {
  try {
    const response = await fetchImpl(url, { credentials: 'include', ...init });
    return { ok: true, response };
  } catch {
    return { ok: false, status: 'offline' };
  }
}

export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function errorCode(data: unknown): string {
  if (typeof data !== 'object' || data === null) return '';
  const error = (data as { error?: unknown }).error;
  return typeof error === 'string' ? error : '';
}

export async function listRemoteSessions(fetchImpl: typeof fetch): Promise<ListOutcome> {
  const fetched = await safeFetch(fetchImpl, THEIA_SYNC_API_PATH, { method: 'GET' });
  if (!fetched.ok) return fetched;
  const { response } = fetched;
  if (!response.ok) {
    return { ok: false, status: response.status >= 500 ? 'offline' : 'error' };
  }
  const data = await readJson(response);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, status: 'error' };
  }
  const sessions = (data as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions) || !sessions.every(isValidTheiaSyncRow)) {
    return { ok: false, status: 'error' };
  }
  const ids = new Set(sessions.map((row) => row.id));
  if (ids.size !== sessions.length) return { ok: false, status: 'error' };
  return { ok: true, rows: sessions };
}

export async function putRemoteSession(
  fetchImpl: typeof fetch,
  threadId: string,
  envelope: TheiaSyncEnvelope,
  baseUpdatedAt?: string,
): Promise<PutOutcome> {
  // Mirror the server's D1-safe row cap locally so an oversized thread reports
  // a clear state instead of sending a request that can never succeed.
  if (envelope.payload.length > THEIA_SYNC_MAX_PAYLOAD_CHARS) {
    return { ok: false, status: 'too_large' };
  }
  if (!isValidBaseUpdatedAt(baseUpdatedAt)) baseUpdatedAt = undefined;
  const body: Record<string, unknown> = {
    item_key_wrapped: envelope.item_key_wrapped,
    payload: envelope.payload,
    vk_version: envelope.vk_version,
  };
  if (baseUpdatedAt) body.base_updated_at = baseUpdatedAt;
  const fetched = await safeFetch(fetchImpl, `${THEIA_SYNC_API_PATH}/${encodeURIComponent(threadId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!fetched.ok) return fetched;
  const { response } = fetched;
  if (!response.ok) {
    const data = await readJson(response);
    const code = errorCode(data);
    if (response.status === 413 || code === 'payload_too_large') return { ok: false, status: 'too_large' };
    if (response.status === 409 && code === 'vault_key_changed') return { ok: false, status: 'stale' };
    if (response.status === 409 && code === 'conflict') {
      const updatedAt =
        typeof data === 'object' && data !== null && typeof (data as { updated_at?: unknown }).updated_at === 'string'
          ? (data as { updated_at: string }).updated_at
          : undefined;
      return { ok: false, status: 'conflict', ...(updatedAt ? { updated_at: updatedAt } : {}) };
    }
    return { ok: false, status: response.status >= 500 ? 'offline' : 'error' };
  }
  const data = await readJson(response);
  const updatedAt =
    typeof data === 'object' && data !== null && typeof (data as { updated_at?: unknown }).updated_at === 'string'
      ? (data as { updated_at: string }).updated_at
      : '';
  if (!updatedAt) return { ok: false, status: 'error' };
  return { ok: true, updated_at: updatedAt };
}
