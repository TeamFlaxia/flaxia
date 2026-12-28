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

import {
  isValidBaseUpdatedAt,
  isValidTheiaSyncRow,
  isValidTheiaThreadId,
  THEIA_SYNC_API_PATH,
  THEIA_SYNC_FORMAT_VERSION,
  THEIA_SYNC_MAX_PAYLOAD_CHARS,
  type TheiaSyncServerRow,
} from '../../../shared/theia-sync.ts';
import { decryptVaultItem, encryptVaultItem, isValidWrappedKey } from '../../../shared/vault/primitives.ts';
import { getVaultKey, getVaultKeyVersion } from '../vault/session.ts';
import { SessionLog, type TheiaSessionSnapshot } from './events.ts';
import type { TheiaSessionStore, TheiaThreadMeta } from './session-store.ts';

export interface TheiaSyncPlaintext {
  format: typeof THEIA_SYNC_FORMAT_VERSION;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  preview?: string;
  snapshot: TheiaSessionSnapshot;
}

export interface TheiaSyncEnvelope {
  item_key_wrapped: string;
  payload: string;
  vk_version: number;
}

export type TheiaSyncStatus = 'locked' | 'syncing' | 'synced' | 'offline' | 'stale' | 'too_large' | 'error';

export interface TheiaSyncMeta {
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  serverUpdatedAt: string;
}

export interface TheiaSyncMetaStore {
  get(threadId: string): TheiaSyncMeta | null;
  set(threadId: string, meta: TheiaSyncMeta): void;
  delete(threadId: string): void;
}

export function createMemorySyncMetaStore(): TheiaSyncMetaStore {
  const entries = new Map<string, TheiaSyncMeta>();
  return {
    get: (id) => {
      const value = entries.get(id);
      return value ? { ...value } : null;
    },
    set: (id, meta) => {
      entries.set(id, { ...meta });
    },
    delete: (id) => {
      entries.delete(id);
    },
  };
}

function isSyncMeta(value: unknown): value is TheiaSyncMeta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta.localUpdatedAt === 'number' &&
    Number.isFinite(meta.localUpdatedAt) &&
    typeof meta.remoteUpdatedAt === 'number' &&
    Number.isFinite(meta.remoteUpdatedAt) &&
    typeof meta.serverUpdatedAt === 'string'
  );
}

/** Non-sensitive timestamps only (thread id + sync times); never thread content. */
export function createLocalStorageSyncMetaStore(userId: string, storage?: Storage | null): TheiaSyncMetaStore {
  const backing = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!backing) return createMemorySyncMetaStore();
  const storageKey = `flaxia.theia.sync:${userId}`;
  const memory = createMemorySyncMetaStore();
  const knownIds = new Set<string>();
  let loaded = false;

  const persist = (): void => {
    try {
      const snapshot: Record<string, TheiaSyncMeta> = {};
      for (const id of knownIds) {
        const meta = memory.get(id);
        if (meta) snapshot[id] = meta;
      }
      backing.setItem(storageKey, JSON.stringify(snapshot));
    } catch {
      // Private mode or quota: sync metadata stays in memory.
    }
  };
  const load = (): void => {
    if (loaded) return;
    loaded = true;
    try {
      const raw = backing.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (isValidTheiaThreadId(id) && isSyncMeta(value)) {
          knownIds.add(id);
          memory.set(id, value);
        }
      }
    } catch {
      // Corrupt or blocked storage: sync metadata starts empty.
    }
  };
  load();

  return {
    get: (id) => {
      load();
      return memory.get(id);
    },
    set: (id, meta) => {
      load();
      knownIds.add(id);
      memory.set(id, meta);
      persist();
    },
    delete: (id) => {
      load();
      memory.delete(id);
      knownIds.delete(id);
      persist();
    },
  };
}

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

type SafeFetchResult = { ok: true; response: Response } | { ok: false; status: 'offline' };

function toFetch(fetchImpl?: typeof fetch): typeof fetch {
  if (fetchImpl) return fetchImpl;
  return (input, init) => fetch(input, init);
}

async function safeFetch(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<SafeFetchResult> {
  try {
    const response = await fetchImpl(url, { credentials: 'include', ...init });
    return { ok: true, response };
  } catch {
    return { ok: false, status: 'offline' };
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorCode(data: unknown): string {
  if (typeof data !== 'object' || data === null) return '';
  const error = (data as { error?: unknown }).error;
  return typeof error === 'string' ? error : '';
}

type ListOutcome = { ok: true; rows: TheiaSyncServerRow[] } | { ok: false; status: 'offline' | 'error' };

async function listRemoteSessions(fetchImpl: typeof fetch): Promise<ListOutcome> {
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

type PutOutcome =
  | { ok: true; updated_at: string }
  | {
      ok: false;
      status: 'offline' | 'stale' | 'conflict' | 'too_large' | 'error';
      updated_at?: string;
    };

async function putRemoteSession(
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

export interface TheiaSyncThreadsOptions {
  store: TheiaSessionStore;
  vk: Uint8Array | null;
  vkVersion: number | null;
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
}

export interface TheiaSyncThreadsResult {
  status: TheiaSyncStatus;
  uploaded: number;
  downloaded: number;
  conflicts: number;
  skipped: number;
  changedIds: string[];
}

function emptyResult(status: TheiaSyncStatus): TheiaSyncThreadsResult {
  return { status, uploaded: 0, downloaded: 0, conflicts: 0, skipped: 0, changedIds: [] };
}

function conflictCopyTitle(title: string): string {
  const base = title.trim() || 'Chat';
  return `Conflict copy: ${base}`.slice(0, 120);
}

async function archiveConflictCopy(
  store: TheiaSessionStore,
  title: string,
  snapshot: TheiaSessionSnapshot,
): Promise<void> {
  try {
    const copy = await store.create({ title: conflictCopyTitle(title), snapshot });
    await store.archive(copy.id, true);
  } catch {
    // Best-effort preservation; the winning copy still lands.
  }
}

async function saveRemoteLocally(
  store: TheiaSessionStore,
  threadId: string,
  plaintext: TheiaSyncPlaintext,
  existed: boolean,
): Promise<void> {
  if (!existed) {
    await store.create({
      id: threadId,
      title: plaintext.title,
      snapshot: plaintext.snapshot,
      now: plaintext.createdAt,
    });
  }
  await store.save(threadId, plaintext.snapshot, {
    title: plaintext.title,
    createdAt: plaintext.createdAt,
    updatedAt: plaintext.updatedAt,
    archived: plaintext.archived,
  });
}

/**
 * Run one full sync pass. Never throws for network or corrupt-remote errors:
 * the caller gets a status to render while local persistence keeps working.
 */
export async function syncTheiaThreads(options: TheiaSyncThreadsOptions): Promise<TheiaSyncThreadsResult> {
  const { store, vk, vkVersion } = options;
  if (!vk || !vkVersion || !Number.isInteger(vkVersion) || vkVersion < 1) {
    return emptyResult('locked');
  }
  const fetchImpl = toFetch(options.fetchImpl);
  const metaStore = options.metaStore ?? createMemorySyncMetaStore();

  const listed = await listRemoteSessions(fetchImpl);
  if (!listed.ok) return emptyResult(listed.status);
  const rows = listed.rows;
  if (rows.some((row) => row.vk_version !== vkVersion)) {
    return emptyResult('stale');
  }

  const localList = await store.list({ includeArchived: true });
  const localById = new Map(localList.map((meta) => [meta.id, meta]));
  const remoteById = new Map(rows.map((row) => [row.id, row]));
  const result = emptyResult('synced');
  let hadError = false;
  let tooLarge = false;

  const decryptRow = (row: TheiaSyncServerRow): Promise<TheiaSyncPlaintext> =>
    decryptTheiaThread(vk, row.id, { item_key_wrapped: row.item_key_wrapped, payload: row.payload });

  for (const meta of localList) {
    const id = meta.id;
    if (!isValidTheiaThreadId(id)) {
      result.skipped++;
      continue;
    }
    const row = remoteById.get(id);
    if (!row) {
      const snapshot = await store.load(id);
      if (!snapshot) {
        result.skipped++;
        hadError = true;
        continue;
      }
      let envelope: TheiaSyncEnvelope;
      try {
        envelope = await encryptTheiaThread(vk, id, { meta, snapshot }, vkVersion);
      } catch {
        result.skipped++;
        hadError = true;
        continue;
      }
      const last = metaStore.get(id);
      const outcome = await putRemoteSession(fetchImpl, id, envelope, last?.serverUpdatedAt);
      if (outcome.ok) {
        result.uploaded++;
        metaStore.set(id, {
          localUpdatedAt: meta.updatedAt,
          remoteUpdatedAt: meta.updatedAt,
          serverUpdatedAt: outcome.updated_at,
        });
        continue;
      }
      if (outcome.status === 'stale') return { ...result, status: 'stale' };
      if (outcome.status === 'offline') return { ...result, status: 'offline' };
      if (outcome.status === 'too_large') {
        result.skipped++;
        tooLarge = true;
        continue;
      }
      if (outcome.status === 'conflict') {
        result.conflicts++;
        result.skipped++;
        continue;
      }
      result.skipped++;
      hadError = true;
      continue;
    }

    let remotePlain: TheiaSyncPlaintext;
    try {
      remotePlain = await decryptRow(row);
    } catch {
      // Tampered or undecryptable remote row: keep local content untouched.
      result.skipped++;
      hadError = true;
      continue;
    }
    const last = metaStore.get(id);
    const localModified = !last || meta.updatedAt !== last.localUpdatedAt;
    const remoteChanged = !last || remotePlain.updatedAt !== last.remoteUpdatedAt;

    if (meta.updatedAt === remotePlain.updatedAt) {
      result.skipped++;
      metaStore.set(id, {
        localUpdatedAt: meta.updatedAt,
        remoteUpdatedAt: remotePlain.updatedAt,
        serverUpdatedAt: row.updated_at,
      });
      continue;
    }

    const conflict = localModified && remoteChanged;
    const remoteWins = remotePlain.updatedAt > meta.updatedAt;
    if (conflict) {
      result.conflicts++;
      const loserSnapshot = remoteWins ? await store.load(id) : remotePlain.snapshot;
      const loserTitle = remoteWins ? meta.title : remotePlain.title;
      if (loserSnapshot) await archiveConflictCopy(store, loserTitle, loserSnapshot);
    }

    if (remoteWins) {
      try {
        await saveRemoteLocally(store, id, remotePlain, true);
      } catch {
        result.skipped++;
        hadError = true;
        continue;
      }
      result.downloaded++;
      result.changedIds.push(id);
      metaStore.set(id, {
        localUpdatedAt: remotePlain.updatedAt,
        remoteUpdatedAt: remotePlain.updatedAt,
        serverUpdatedAt: row.updated_at,
      });
      continue;
    }

    const localSnapshot = await store.load(id);
    if (!localSnapshot) {
      result.skipped++;
      hadError = true;
      continue;
    }
    let envelope: TheiaSyncEnvelope;
    try {
      envelope = await encryptTheiaThread(vk, id, { meta, snapshot: localSnapshot }, vkVersion);
    } catch {
      result.skipped++;
      hadError = true;
      continue;
    }
    const outcome = await putRemoteSession(fetchImpl, id, envelope, row.updated_at);
    if (outcome.ok) {
      result.uploaded++;
      metaStore.set(id, {
        localUpdatedAt: meta.updatedAt,
        remoteUpdatedAt: meta.updatedAt,
        serverUpdatedAt: outcome.updated_at,
      });
      continue;
    }
    if (outcome.status === 'stale') return { ...result, status: 'stale' };
    if (outcome.status === 'offline') return { ...result, status: 'offline' };
    if (outcome.status === 'too_large') {
      result.skipped++;
      tooLarge = true;
      continue;
    }
    if (outcome.status === 'conflict') {
      result.conflicts++;
      result.skipped++;
      continue;
    }
    result.skipped++;
    hadError = true;
  }

  for (const row of rows) {
    if (localById.has(row.id)) continue;
    let plaintext: TheiaSyncPlaintext;
    try {
      plaintext = await decryptRow(row);
    } catch {
      result.skipped++;
      hadError = true;
      continue;
    }
    try {
      await saveRemoteLocally(store, row.id, plaintext, false);
    } catch {
      result.skipped++;
      hadError = true;
      continue;
    }
    result.downloaded++;
    result.changedIds.push(row.id);
    metaStore.set(row.id, {
      localUpdatedAt: plaintext.updatedAt,
      remoteUpdatedAt: plaintext.updatedAt,
      serverUpdatedAt: row.updated_at,
    });
  }

  result.status = tooLarge ? 'too_large' : hadError ? 'error' : 'synced';
  return result;
}

export interface TheiaPushThreadOptions {
  store: TheiaSessionStore;
  threadId: string;
  vk: Uint8Array | null;
  vkVersion: number | null;
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
  snapshot?: TheiaSessionSnapshot;
}

export interface TheiaPushThreadResult {
  status: 'locked' | 'synced' | 'stale' | 'offline' | 'too_large' | 'error';
  conflict?: boolean;
  updated_at?: string | null;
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

export interface TheiaSyncRuntimeOptions {
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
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
