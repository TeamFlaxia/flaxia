// Merge engine for full Theia thread sync passes.
import type { TheiaSyncServerRow } from '../../../shared/theia-sync.ts';
import { isValidTheiaThreadId } from '../../../shared/theia-sync.ts';
import type { TheiaSessionSnapshot } from './events.ts';
import type { TheiaSessionStore, TheiaThreadMeta } from './session-store-shared.ts';
import { createMemorySyncMetaStore } from './thread-sync-meta.ts';
import type {
  ListOutcome,
  PutOutcome,
  TheiaSyncEnvelope,
  TheiaSyncPlaintext,
  TheiaSyncStatus,
  TheiaSyncThreadsOptions,
  TheiaSyncThreadsResult,
} from './thread-sync-types.ts';

export interface TheiaSyncEngineDeps {
  encryptTheiaThread: (
    vk: Uint8Array,
    threadId: string,
    data: { meta: TheiaThreadMeta; snapshot: TheiaSessionSnapshot },
    vkVersion: number,
  ) => Promise<TheiaSyncEnvelope>;
  decryptTheiaThread: (
    vk: Uint8Array,
    threadId: string,
    envelope: Pick<TheiaSyncEnvelope, 'item_key_wrapped' | 'payload'>,
  ) => Promise<TheiaSyncPlaintext>;
  toFetch: (fetchImpl?: typeof fetch) => typeof fetch;
  listRemoteSessions: (fetchImpl: typeof fetch) => Promise<ListOutcome>;
  putRemoteSession: (
    fetchImpl: typeof fetch,
    threadId: string,
    envelope: TheiaSyncEnvelope,
    baseUpdatedAt?: string,
  ) => Promise<PutOutcome>;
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
export async function runSyncTheiaThreads(
  options: TheiaSyncThreadsOptions,
  deps: TheiaSyncEngineDeps,
): Promise<TheiaSyncThreadsResult> {
  const { store, vk, vkVersion } = options;
  if (!vk || !vkVersion || !Number.isInteger(vkVersion) || vkVersion < 1) {
    return emptyResult('locked');
  }
  const fetchImpl = deps.toFetch(options.fetchImpl);
  const metaStore = options.metaStore ?? createMemorySyncMetaStore();

  const listed = await deps.listRemoteSessions(fetchImpl);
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
    deps.decryptTheiaThread(vk, row.id, { item_key_wrapped: row.item_key_wrapped, payload: row.payload });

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
        envelope = await deps.encryptTheiaThread(vk, id, { meta, snapshot }, vkVersion);
      } catch {
        result.skipped++;
        hadError = true;
        continue;
      }
      const last = metaStore.get(id);
      const outcome = await deps.putRemoteSession(fetchImpl, id, envelope, last?.serverUpdatedAt);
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
      envelope = await deps.encryptTheiaThread(vk, id, { meta, snapshot: localSnapshot }, vkVersion);
    } catch {
      result.skipped++;
      hadError = true;
      continue;
    }
    const outcome = await deps.putRemoteSession(fetchImpl, id, envelope, row.updated_at);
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
