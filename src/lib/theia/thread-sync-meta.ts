// Non-sensitive sync metadata stores (thread id + timestamps only).
import { isValidTheiaThreadId } from '../../../shared/theia-sync.ts';
import type { TheiaSyncMeta, TheiaSyncMetaStore } from './thread-sync-types.ts';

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
