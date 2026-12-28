// E2EE cross-device sync for Theia chat threads (docs/theia.md, docs/e2ee.md).
//
// Threads are encrypted locally before leaving the browser: a thread snapshot
// plus its title/timestamps is serialized and sealed with encryptVaultItem()
// under the current VK. The server stores only `item_key_wrapped` + `payload`
// bound to the thread id (AAD) and `vk_version`; it never sees titles or
// events and never decrypts. This module is pure enough to test with a fake
// fetch and a custom session store; the *WithVault helpers read the in-memory
// vault key from src/lib/vault/session.ts and skip gracefully while locked.
//
// Merge policy (documented in docs/theia.md):
// - local-only threads upload; remote-only threads download and are saved
//   locally with their original metadata;
// - when both exist, latest-write-wins by client `updatedAt` (ms): a newer
//   remote is adopted, otherwise the local copy is uploaded;
// - if both sides changed since the last sync, the losing copy is preserved
//   as an archived local duplicate ("Conflict copy: …") and the conflict is
//   counted — a local fork is never silently dropped;
// - a stale `vk_version` (409 vault_key_changed or a remote row with another
//   version) stops the sync with status `stale` so the UI can ask the user to
//   unlock the vault again instead of overwriting with an old key.
//
// This module is the public facade: metadata/fetch/merge helpers live in the
// sibling thread-sync-* modules.
import { isValidTheiaThreadId, THEIA_SYNC_API_PATH, THEIA_SYNC_FORMAT_VERSION } from '../../../shared/theia-sync.ts';
import { decryptVaultItem, encryptVaultItem, isValidWrappedKey } from '../../../shared/vault/primitives.ts';
import { getVaultKey, getVaultKeyVersion } from '../vault/session.ts';
import { SessionLog, type TheiaSessionSnapshot } from './events.ts';
import type { TheiaSessionStore, TheiaThreadMeta } from './session-store-shared.ts';
import { errorCode, listRemoteSessions, putRemoteSession, readJson, safeFetch, toFetch } from './thread-sync-fetch.ts';
import { runSyncTheiaThreads, type TheiaSyncEngineDeps } from './thread-sync-merge.ts';
import { createLocalStorageSyncMetaStore, createMemorySyncMetaStore } from './thread-sync-meta.ts';
import type {
  TheiaPushThreadOptions,
  TheiaPushThreadResult,
  TheiaSyncEnvelope,
  TheiaSyncMeta,
  TheiaSyncMetaStore,
  TheiaSyncPlaintext,
  TheiaSyncRuntimeOptions,
  TheiaSyncStatus,
  TheiaSyncThreadsOptions,
  TheiaSyncThreadsResult,
} from './thread-sync-types.ts';

export type {
  TheiaPushThreadOptions,
  TheiaPushThreadResult,
  TheiaSyncEnvelope,
  TheiaSyncMeta,
  TheiaSyncMetaStore,
  TheiaSyncPlaintext,
  TheiaSyncRuntimeOptions,
  TheiaSyncStatus,
  TheiaSyncThreadsOptions,
  TheiaSyncThreadsResult,
};
export { createLocalStorageSyncMetaStore, createMemorySyncMetaStore };

function validatePlaintext(value: unknown, threadId: string): TheiaSyncPlaintext {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid Theia session payload');
  }
  const parsed = value as Record<string, unknown>;
  if (parsed.format !== THEIA_SYNC_FORMAT_VERSION) throw new Error('Unsupported Theia session format');
  if (parsed.id !== threadId) throw new Error('Theia session id mismatch');
  if (typeof parsed.title !== 'string' || parsed.title.length > 200) throw new Error('Invalid Theia session title');
  if (typeof parsed.createdAt !== 'number' || !Number.isFinite(parsed.createdAt)) {
    throw new Error('Invalid Theia session timestamps');
  }
  if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) {
    throw new Error('Invalid Theia session timestamps');
  }
  if (typeof parsed.archived !== 'boolean') throw new Error('Invalid Theia session metadata');
  if (parsed.preview !== undefined && typeof parsed.preview !== 'string') {
    throw new Error('Invalid Theia session metadata');
  }
  const snapshot = SessionLog.fromSnapshot(parsed.snapshot).toSnapshot();
  return {
    format: THEIA_SYNC_FORMAT_VERSION,
    id: threadId,
    title: parsed.title,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    archived: parsed.archived,
    ...(typeof parsed.preview === 'string' && parsed.preview ? { preview: parsed.preview } : {}),
    snapshot,
  };
}

/** Encrypt one thread locally. The thread id is the item id and AES-GCM AAD. */
export async function encryptTheiaThread(
  vk: Uint8Array,
  threadId: string,
  data: { meta: TheiaThreadMeta; snapshot: TheiaSessionSnapshot },
  vkVersion: number,
): Promise<TheiaSyncEnvelope> {
  if (!isValidTheiaThreadId(threadId)) throw new Error('Invalid Theia thread id');
  const snapshot = SessionLog.fromSnapshot(data.snapshot).toSnapshot();
  const plaintext: TheiaSyncPlaintext = {
    format: THEIA_SYNC_FORMAT_VERSION,
    id: threadId,
    title: data.meta.title,
    createdAt: data.meta.createdAt,
    updatedAt: data.meta.updatedAt,
    archived: data.meta.archived,
    ...(data.meta.preview ? { preview: data.meta.preview } : {}),
    snapshot,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(plaintext));
  try {
    const encrypted = await encryptVaultItem(vk, threadId, bytes);
    return {
      item_key_wrapped: encrypted.item_key_wrapped,
      payload: encrypted.payload,
      vk_version: vkVersion,
    };
  } finally {
    bytes.fill(0);
  }
}

/** Decrypt and validate one remote row locally. */
export async function decryptTheiaThread(
  vk: Uint8Array,
  threadId: string,
  envelope: Pick<TheiaSyncEnvelope, 'item_key_wrapped' | 'payload'>,
): Promise<TheiaSyncPlaintext> {
  if (!isValidTheiaThreadId(threadId)) throw new Error('Invalid Theia thread id');
  if (!isValidWrappedKey(envelope.item_key_wrapped) || !isValidWrappedKey(envelope.payload)) {
    throw new Error('Malformed encrypted Theia thread');
  }
  const bytes = await decryptVaultItem(vk, threadId, envelope.item_key_wrapped, envelope.payload);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return validatePlaintext(parsed, threadId);
  } finally {
    bytes.fill(0);
  }
}

const syncEngineDeps: TheiaSyncEngineDeps = {
  encryptTheiaThread,
  decryptTheiaThread,
  toFetch,
  listRemoteSessions,
  putRemoteSession,
};

/**
 * Run one full sync pass. Never throws for network or corrupt-remote errors:
 * the caller gets a status to render while local persistence keeps working.
 */
export function syncTheiaThreads(options: TheiaSyncThreadsOptions): Promise<TheiaSyncThreadsResult> {
  return runSyncTheiaThreads(options, syncEngineDeps);
}

/** Push a single locally saved thread; failures leave local persistence intact. */
export async function pushTheiaThread(options: TheiaPushThreadOptions): Promise<TheiaPushThreadResult> {
  const { store, threadId, vk, vkVersion } = options;
  if (!vk || !vkVersion) return { status: 'locked' };
  if (!isValidTheiaThreadId(threadId)) return { status: 'error' };
  const fetchImpl = toFetch(options.fetchImpl);
  const metaStore = options.metaStore ?? createMemorySyncMetaStore();
  const meta = await store.get(threadId);
  if (!meta) return { status: 'synced', updated_at: null };
  const snapshot = options.snapshot ?? (await store.load(threadId));
  if (!snapshot) return { status: 'error' };
  let envelope: TheiaSyncEnvelope;
  try {
    envelope = await encryptTheiaThread(vk, threadId, { meta, snapshot }, vkVersion);
  } catch {
    return { status: 'error' };
  }
  const last = metaStore.get(threadId);
  const outcome = await putRemoteSession(fetchImpl, threadId, envelope, last?.serverUpdatedAt);
  if (outcome.ok) {
    metaStore.set(threadId, {
      localUpdatedAt: meta.updatedAt,
      remoteUpdatedAt: meta.updatedAt,
      serverUpdatedAt: outcome.updated_at,
    });
    return { status: 'synced', updated_at: outcome.updated_at };
  }
  if (outcome.status === 'stale') return { status: 'stale' };
  if (outcome.status === 'offline') return { status: 'offline' };
  if (outcome.status === 'too_large') return { status: 'too_large' };
  if (outcome.status === 'conflict') {
    return { status: 'error', conflict: true, updated_at: outcome.updated_at ?? null };
  }
  return { status: 'error' };
}

/** Remove the server copy on local thread deletion (best-effort, owner-only). */
export async function deleteRemoteTheiaThread(
  threadId: string,
  vkVersion: number | null,
  fetchImpl?: typeof fetch,
): Promise<{ status: 'locked' | 'synced' | 'stale' | 'offline' | 'error' }> {
  if (!vkVersion) return { status: 'locked' };
  if (!isValidTheiaThreadId(threadId)) return { status: 'error' };
  const safeFetchImpl = toFetch(fetchImpl);
  const url = `${THEIA_SYNC_API_PATH}/${encodeURIComponent(threadId)}?vk_version=${encodeURIComponent(String(vkVersion))}`;
  const fetched = await safeFetch(safeFetchImpl, url, { method: 'DELETE' });
  if (!fetched.ok) return { status: 'offline' };
  const { response } = fetched;
  if (response.ok || response.status === 404) return { status: 'synced' };
  if (response.status === 409) {
    const data = await readJson(response);
    return { status: errorCode(data) === 'vault_key_changed' ? 'stale' : 'error' };
  }
  return { status: response.status >= 500 ? 'offline' : 'error' };
}

/** Full sync using the in-memory vault session; locked vault skips the network. */
export function syncTheiaThreadsWithVault(
  store: TheiaSessionStore,
  options: TheiaSyncRuntimeOptions = {},
): Promise<TheiaSyncThreadsResult> {
  return syncTheiaThreads({
    store,
    vk: getVaultKey(),
    vkVersion: getVaultKeyVersion(),
    ...options,
  });
}

/** Single-thread push using the in-memory vault session. */
export function pushTheiaThreadWithVault(
  store: TheiaSessionStore,
  threadId: string,
  options: TheiaSyncRuntimeOptions = {},
): Promise<TheiaPushThreadResult> {
  return pushTheiaThread({
    store,
    threadId,
    vk: getVaultKey(),
    vkVersion: getVaultKeyVersion(),
    ...options,
  });
}
