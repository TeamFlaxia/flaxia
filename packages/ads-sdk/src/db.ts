// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/db.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
//
// SHIM NOTE: upstream depends on the `idb` npm package. This repo does not
// depend on `idb`, so this file replaces `openDB` with a tiny IndexedDB helper
// that exposes the same surface the SDK uses (get/put/clear/close on the
// `profile` and `meta` object stores). No new dependency is added.
//
// Also added by the shim: `createMemoryDatabase()`, an in-memory fallback used
// by the demo when IndexedDB is unavailable (private mode, SSR, tests). The
// profile store still encrypts everything it writes; the fallback only changes
// where the ciphertext lives.
// ─────────────────────────────────────────────────────────────────────────────

/** Ciphertext at rest together with the per-record AES-GCM nonce. */
export interface StoredProfileRecord {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export type FlaxiaStoreName = 'profile' | 'meta';

/** The subset of the `idb` database surface the vendored SDK relies on. */
export interface FlaxiaDatabase {
  get(store: FlaxiaStoreName, key: string): Promise<unknown>;
  put(store: FlaxiaStoreName, value: unknown, key: string): Promise<void>;
  clear(store: FlaxiaStoreName): Promise<void>;
  close(): void;
}

export const DB_NAME = 'flaxia';
export const DB_VERSION = 1;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionToPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('profile')) {
        db.createObjectStore('profile');
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the Flaxia database'));
    request.onblocked = () => reject(new Error('The Flaxia database is blocked by another tab'));
  });
}

class IndexedDbDatabase implements FlaxiaDatabase {
  private readonly db: IDBDatabase;

  constructor(db: IDBDatabase) {
    this.db = db;
  }

  async get(store: FlaxiaStoreName, key: string): Promise<unknown> {
    const transaction = this.db.transaction(store, 'readonly');
    return requestToPromise(transaction.objectStore(store).get(key));
  }

  async put(store: FlaxiaStoreName, value: unknown, key: string): Promise<void> {
    const transaction = this.db.transaction(store, 'readwrite');
    transaction.objectStore(store).put(value, key);
    await transactionToPromise(transaction);
  }

  async clear(store: FlaxiaStoreName): Promise<void> {
    const transaction = this.db.transaction(store, 'readwrite');
    transaction.objectStore(store).clear();
    await transactionToPromise(transaction);
  }

  close(): void {
    this.db.close();
  }
}

class MemoryDatabase implements FlaxiaDatabase {
  private readonly stores: Record<FlaxiaStoreName, Map<string, unknown>> = {
    profile: new Map<string, unknown>(),
    meta: new Map<string, unknown>(),
  };

  async get(store: FlaxiaStoreName, key: string): Promise<unknown> {
    return this.stores[store].get(key);
  }

  async put(store: FlaxiaStoreName, value: unknown, key: string): Promise<void> {
    this.stores[store].set(key, value);
  }

  async clear(store: FlaxiaStoreName): Promise<void> {
    this.stores[store].clear();
  }

  close(): void {
    // Nothing to release for the in-memory fallback.
  }
}

/** In-memory fallback mirroring the shim surface. */
export function createMemoryDatabase(): FlaxiaDatabase {
  return new MemoryDatabase();
}

/**
 * Open the on-device database. Both the profile store and the consent store
 * share this schema, so either one can create the object stores on upgrade.
 */
export async function openFlaxiaDB(): Promise<FlaxiaDatabase> {
  return new IndexedDbDatabase(await openDatabase());
}
