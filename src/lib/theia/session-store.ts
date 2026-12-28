// Flaxia Theia session persistence plugin (docs/theia.md).
//
// Stores thread metadata in `sessions` and serialized SessionLog snapshots in
// `session_events` (key = `${threadId}:${formatVersion}`). The IndexedDB
// implementation is fail-soft: unavailable storage yields empty reads and
// no-op writes, and corrupted snapshots are quarantined instead of crashing.
// An in-memory implementation gives tests and non-IDB browsers the same API.
// This module is the public facade: implementations live in the sibling
// session-store-* modules.
import { SessionLog, type TheiaSessionSnapshot } from './events.ts';
import { isSessionLog, type TheiaSessionStore } from './session-store-shared.ts';

export {
  createBrowserTheiaSessionStore,
  createIndexedDbTheiaSessionStore,
  IndexedDbTheiaSessionStore,
  type IndexedDbTheiaSessionStoreOptions,
} from './session-store-idb.ts';
export {
  createMemoryTheiaSessionStore,
  InMemoryTheiaSessionStore,
  type MemoryTheiaSessionStoreOptions,
} from './session-store-memory.ts';
export {
  ACTIVE_THREAD_STORAGE_KEY,
  type CreateTheiaThreadInput,
  type ForkTheiaThreadOptions,
  parseStoredSnapshot,
  THEIA_EVENTS_STORE,
  THEIA_SESSIONS_STORE,
  THEIA_STORE_DB_NAME,
  THEIA_STORE_DB_VERSION,
  type TheiaSaveMetaOptions,
  type TheiaSessionStore,
  type TheiaThreadExportData,
  type TheiaThreadMeta,
} from './session-store-shared.ts';
export {
  DEFAULT_THREAD_TITLE,
  deriveThreadPreview,
  deriveThreadTitle,
  suggestForkTitle,
} from './thread-export.ts';

import { ACTIVE_THREAD_STORAGE_KEY } from './session-store-shared.ts';

// ---------------------------------------------------------------------------
// Active-thread preference (only the id is stored in localStorage)
// ---------------------------------------------------------------------------

export function getStoredActiveThreadId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const value = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function setStoredActiveThreadId(threadId: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (threadId) localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, threadId);
    else localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
  } catch {
    // Private-mode storage failures are non-fatal.
  }
}

// ---------------------------------------------------------------------------
// Debounced snapshot writer
// ---------------------------------------------------------------------------

export interface DebouncedSessionWriterOptions {
  delayMs?: number;
  onError?: (error: unknown) => void;
}

export interface DebouncedSessionWriter {
  queue(threadId: string, snapshot: TheiaSessionSnapshot | SessionLog): void;
  hasPending(threadId?: string): boolean;
  cancel(threadId?: string): void;
  flush(threadId?: string): Promise<void>;
  dispose(): Promise<void>;
}

export function createDebouncedSessionWriter(
  store: TheiaSessionStore,
  options: DebouncedSessionWriterOptions = {},
): DebouncedSessionWriter {
  const delayMs = Math.max(0, Math.floor(options.delayMs ?? 400));
  const pending = new Map<string, TheiaSessionSnapshot>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const armTimer = (): void => {
    clearTimer();
    if (pending.size === 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, delayMs);
  };

  const flush = async (threadId?: string): Promise<void> => {
    const entries: Array<[string, TheiaSessionSnapshot]> = [];
    if (threadId === undefined) {
      clearTimer();
      for (const [id, snapshot] of pending) entries.push([id, snapshot]);
      pending.clear();
    } else {
      const snapshot = pending.get(threadId);
      if (snapshot !== undefined) {
        entries.push([threadId, snapshot]);
        pending.delete(threadId);
      }
      if (pending.size === 0) clearTimer();
    }
    for (const [id, snapshot] of entries) {
      try {
        await store.save(id, snapshot);
      } catch (error) {
        options.onError?.(error);
      }
    }
  };

  return {
    queue(threadId, snapshot) {
      const plain = isSessionLog(snapshot) ? snapshot.toSnapshot() : snapshot;
      pending.set(threadId, plain);
      armTimer();
    },
    hasPending(threadId) {
      return threadId === undefined ? pending.size > 0 : pending.has(threadId);
    },
    cancel(threadId) {
      if (threadId === undefined) {
        pending.clear();
        clearTimer();
        return;
      }
      pending.delete(threadId);
      if (pending.size === 0) clearTimer();
    },
    flush,
    dispose() {
      return flush();
    },
  };
}
