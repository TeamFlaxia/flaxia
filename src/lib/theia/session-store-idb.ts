// IndexedDB implementation of the Theia session store (fail-soft).
import { SessionLog, THEIA_SESSION_FORMAT_VERSION, type TheiaSessionSnapshot } from './events.ts';
import { createMemoryTheiaSessionStore } from './session-store-memory.ts';
import {
  buildMeta,
  type CreateTheiaThreadInput,
  cloneMeta,
  createThreadId,
  emptySnapshotJson,
  eventRecordId,
  type ForkTheiaThreadOptions,
  normalizeCreateTitle,
  parseStoredSnapshot,
  type StoredEventRecord,
  serializeSnapshot,
  sortThreads,
  THEIA_EVENTS_STORE,
  THEIA_SESSIONS_STORE,
  THEIA_STORE_DB_NAME,
  THEIA_STORE_DB_VERSION,
  type TheiaSaveMetaOptions,
  type TheiaSessionStore,
  type TheiaThreadExportData,
  type TheiaThreadMeta,
} from './session-store-shared.ts';
import { deriveThreadPreview, suggestForkTitle } from './thread-export.ts';

export interface IndexedDbTheiaSessionStoreOptions {
  dbName?: string;
  factory?: IDBFactory | null;
  now?: () => number;
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class IndexedDbTheiaSessionStore implements TheiaSessionStore {
  readonly #dbName: string;
  readonly #factory: IDBFactory | null;
  readonly #now: () => number;
  #dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(options: IndexedDbTheiaSessionStoreOptions = {}) {
    this.#dbName = options.dbName ?? THEIA_STORE_DB_NAME;
    this.#factory =
      options.factory !== undefined ? options.factory : typeof indexedDB !== 'undefined' ? indexedDB : null;
    this.#now = options.now ?? Date.now;
  }

  #open(): Promise<IDBDatabase | null> {
    if (!this.#dbPromise) this.#dbPromise = this.#openDb();
    return this.#dbPromise;
  }

  #openDb(): Promise<IDBDatabase | null> {
    const factory = this.#factory;
    if (!factory) return Promise.resolve(null);
    return new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      const finish = (value: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const request = factory.open(this.#dbName, THEIA_STORE_DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(THEIA_SESSIONS_STORE)) {
            db.createObjectStore(THEIA_SESSIONS_STORE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(THEIA_EVENTS_STORE)) {
            db.createObjectStore(THEIA_EVENTS_STORE, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();
          finish(db);
        };
        request.onerror = () => finish(null);
        request.onblocked = () => finish(null);
      } catch {
        finish(null);
      }
    });
  }

  async #readRecord(db: IDBDatabase, key: string): Promise<StoredEventRecord | null> {
    const tx = db.transaction(THEIA_EVENTS_STORE, 'readonly');
    const done = idbTransactionDone(tx);
    done.catch(() => undefined);
    const req = tx.objectStore(THEIA_EVENTS_STORE).get(key) as IDBRequest<StoredEventRecord | undefined>;
    const record = await idbRequest(req);
    await done;
    return record ?? null;
  }

  async #readAllRecords(db: IDBDatabase): Promise<StoredEventRecord[]> {
    const tx = db.transaction(THEIA_EVENTS_STORE, 'readonly');
    const done = idbTransactionDone(tx);
    done.catch(() => undefined);
    const req = tx.objectStore(THEIA_EVENTS_STORE).getAll() as IDBRequest<StoredEventRecord[]>;
    const records = await idbRequest(req);
    await done;
    return Array.isArray(records) ? records : [];
  }

  async #putMeta(db: IDBDatabase, meta: TheiaThreadMeta): Promise<boolean> {
    const tx = db.transaction(THEIA_SESSIONS_STORE, 'readwrite');
    const done = idbTransactionDone(tx);
    done.catch(() => undefined);
    tx.objectStore(THEIA_SESSIONS_STORE).put(meta);
    await done;
    return true;
  }

  async list(options: { includeArchived?: boolean } = {}): Promise<TheiaThreadMeta[]> {
    const includeArchived = options.includeArchived ?? true;
    try {
      const db = await this.#open();
      if (!db) return [];
      const tx = db.transaction(THEIA_SESSIONS_STORE, 'readonly');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      const req = tx.objectStore(THEIA_SESSIONS_STORE).getAll() as IDBRequest<TheiaThreadMeta[]>;
      const rows = await idbRequest(req);
      await done;
      return sortThreads(
        (Array.isArray(rows) ? rows : []).filter((meta) => includeArchived || !meta.archived).map(cloneMeta),
      );
    } catch {
      return [];
    }
  }

  async get(threadId: string): Promise<TheiaThreadMeta | null> {
    try {
      const db = await this.#open();
      if (!db) return null;
      const tx = db.transaction(THEIA_SESSIONS_STORE, 'readonly');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      const req = tx.objectStore(THEIA_SESSIONS_STORE).get(threadId) as IDBRequest<TheiaThreadMeta | undefined>;
      const meta = await idbRequest(req);
      await done;
      return meta ? cloneMeta(meta) : null;
    } catch {
      return null;
    }
  }

  async create(input: CreateTheiaThreadInput = {}): Promise<TheiaThreadMeta> {
    const now = input.now ?? this.#now();
    const id = input.id ?? createThreadId(now);
    const snapshotJson = input.snapshot !== undefined ? serializeSnapshot(input.snapshot) : emptySnapshotJson();
    const parsed = parseStoredSnapshot(snapshotJson);
    if (!parsed) throw new Error('Invalid Theia session snapshot');
    const preview = deriveThreadPreview(parsed.events);
    const meta: TheiaThreadMeta = {
      id,
      title: normalizeCreateTitle(input.title),
      createdAt: now,
      updatedAt: now,
      archived: false,
      ...(preview ? { preview } : {}),
    };
    try {
      const db = await this.#open();
      if (!db) return cloneMeta(meta);
      const tx = db.transaction([THEIA_SESSIONS_STORE, THEIA_EVENTS_STORE], 'readwrite');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      tx.objectStore(THEIA_SESSIONS_STORE).put(meta);
      const record: StoredEventRecord = {
        id: eventRecordId(id),
        threadId: id,
        formatVersion: THEIA_SESSION_FORMAT_VERSION,
        snapshot: snapshotJson,
      };
      tx.objectStore(THEIA_EVENTS_STORE).put(record);
      await done;
    } catch {
      // Fail-soft: return the meta even when storage is unavailable or full.
    }
    return cloneMeta(meta);
  }

  async load(threadId: string): Promise<TheiaSessionSnapshot | null> {
    try {
      const db = await this.#open();
      if (!db) return null;
      let record = await this.#readRecord(db, eventRecordId(threadId));
      if (!record) {
        const all = await this.#readAllRecords(db);
        record = all.find((candidate) => !candidate.quarantined && candidate.threadId === threadId) ?? null;
      }
      if (!record) return null;
      const parsed = parseStoredSnapshot(record.snapshot);
      if (parsed) return parsed;
      await this.#quarantine(db, record);
      return null;
    } catch {
      return null;
    }
  }

  async #quarantine(db: IDBDatabase, record: StoredEventRecord): Promise<void> {
    try {
      const now = this.#now();
      const tx = db.transaction(THEIA_EVENTS_STORE, 'readwrite');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      const store = tx.objectStore(THEIA_EVENTS_STORE);
      store.delete(record.id);
      store.put({
        id: `quarantine:${record.id}:${now}`,
        threadId: '',
        formatVersion: record.formatVersion,
        snapshot: record.snapshot,
        quarantined: true,
        originalId: record.id,
        quarantinedAt: now,
      } satisfies StoredEventRecord);
      await done;
    } catch {
      // Losing the quarantine copy must never break loading the rest.
    }
  }

  async save(
    threadId: string,
    snapshot: TheiaSessionSnapshot | SessionLog,
    options: TheiaSaveMetaOptions = {},
  ): Promise<void> {
    try {
      const snapshotJson = serializeSnapshot(snapshot);
      const parsed = parseStoredSnapshot(snapshotJson);
      if (!parsed) return;
      const db = await this.#open();
      if (!db) return;
      const existing = await this.get(threadId);
      const now = this.#now();
      const meta = buildMeta(existing, threadId, parsed.events, now, options);
      const tx = db.transaction([THEIA_SESSIONS_STORE, THEIA_EVENTS_STORE], 'readwrite');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      tx.objectStore(THEIA_SESSIONS_STORE).put(meta);
      const record: StoredEventRecord = {
        id: eventRecordId(threadId),
        threadId,
        formatVersion: THEIA_SESSION_FORMAT_VERSION,
        snapshot: snapshotJson,
      };
      tx.objectStore(THEIA_EVENTS_STORE).put(record);
      await done;
    } catch {
      // Fail-soft: quota or unavailable IDB drops the write.
    }
  }

  async rename(threadId: string, title: string): Promise<TheiaThreadMeta | null> {
    const trimmed = title.trim();
    const existing = await this.get(threadId);
    if (!existing) return null;
    if (!trimmed) return existing;
    const next: TheiaThreadMeta = { ...existing, title: trimmed };
    try {
      const db = await this.#open();
      if (!db) return null;
      return (await this.#putMeta(db, next)) ? cloneMeta(next) : null;
    } catch {
      return null;
    }
  }

  async archive(threadId: string, archived = true): Promise<TheiaThreadMeta | null> {
    const existing = await this.get(threadId);
    if (!existing) return null;
    const next: TheiaThreadMeta = { ...existing, archived };
    try {
      const db = await this.#open();
      if (!db) return null;
      return (await this.#putMeta(db, next)) ? cloneMeta(next) : null;
    } catch {
      return null;
    }
  }

  async delete(threadId: string): Promise<boolean> {
    const existing = await this.get(threadId);
    if (!existing) return false;
    try {
      const db = await this.#open();
      if (!db) return false;
      const tx = db.transaction([THEIA_SESSIONS_STORE, THEIA_EVENTS_STORE], 'readwrite');
      const done = idbTransactionDone(tx);
      done.catch(() => undefined);
      tx.objectStore(THEIA_SESSIONS_STORE).delete(threadId);
      tx.objectStore(THEIA_EVENTS_STORE).delete(eventRecordId(threadId));
      await done;
      return true;
    } catch {
      return false;
    }
  }

  async fork(threadId: string, options: ForkTheiaThreadOptions = {}): Promise<TheiaThreadMeta | null> {
    const source = await this.get(threadId);
    if (!source) return null;
    const snapshot = await this.load(threadId);
    if (!snapshot) return null;
    const now = options.now ?? this.#now();
    const meta = await this.create({
      id: options.id,
      title: options.title ?? suggestForkTitle(source.title),
      snapshot,
      now,
    });
    return meta;
  }

  async export(threadId: string): Promise<TheiaThreadExportData | null> {
    const meta = await this.get(threadId);
    if (!meta) return null;
    const snapshot = await this.load(threadId);
    if (!snapshot) return null;
    return { meta, snapshot };
  }
}

export function createIndexedDbTheiaSessionStore(
  options: IndexedDbTheiaSessionStoreOptions = {},
): IndexedDbTheiaSessionStore {
  return new IndexedDbTheiaSessionStore(options);
}

/** Pick IndexedDB in browsers, falling back to the in-memory plugin. */
export function createBrowserTheiaSessionStore(options: IndexedDbTheiaSessionStoreOptions = {}): TheiaSessionStore {
  const factory = options.factory !== undefined ? options.factory : typeof indexedDB !== 'undefined' ? indexedDB : null;
  if (!factory) return createMemoryTheiaSessionStore({ now: options.now });
  return createIndexedDbTheiaSessionStore({ ...options, factory });
}
