// Flaxia Theia session persistence plugin (docs/theia.md).
//
// Stores thread metadata in `sessions` and serialized SessionLog snapshots in
// `session_events` (key = `${threadId}:${formatVersion}`). The IndexedDB
// implementation is fail-soft: unavailable storage yields empty reads and
// no-op writes, and corrupted snapshots are quarantined instead of crashing.
// An in-memory implementation gives tests and non-IDB browsers the same API.
import {
  SessionLog,
  THEIA_SESSION_FORMAT_VERSION,
  type TheiaSessionEvent,
  type TheiaSessionSnapshot,
} from './events.ts';
import { DEFAULT_THREAD_TITLE, deriveThreadPreview, deriveThreadTitle, suggestForkTitle } from './thread-export.ts';

export {
  DEFAULT_THREAD_TITLE,
  deriveThreadPreview,
  deriveThreadTitle,
  suggestForkTitle,
} from './thread-export.ts';

export const THEIA_STORE_DB_NAME = 'flaxia_theia';
export const THEIA_STORE_DB_VERSION = 1;
export const THEIA_SESSIONS_STORE = 'sessions';
export const THEIA_EVENTS_STORE = 'session_events';
export const ACTIVE_THREAD_STORAGE_KEY = 'flaxia.theia.activeThreadId';

export interface TheiaThreadMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  preview?: string;
}

export interface TheiaThreadExportData {
  meta: TheiaThreadMeta;
  snapshot: TheiaSessionSnapshot;
}

export interface CreateTheiaThreadInput {
  id?: string;
  title?: string;
  snapshot?: TheiaSessionSnapshot | SessionLog;
  now?: number;
}

export interface ForkTheiaThreadOptions {
  id?: string;
  title?: string;
  now?: number;
}

/** Optional metadata overrides used when adopting a remote synced thread. */
export interface TheiaSaveMetaOptions {
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  archived?: boolean;
}

export interface TheiaSessionStore {
  list(options?: { includeArchived?: boolean }): Promise<TheiaThreadMeta[]>;
  get(threadId: string): Promise<TheiaThreadMeta | null>;
  create(input?: CreateTheiaThreadInput): Promise<TheiaThreadMeta>;
  load(threadId: string): Promise<TheiaSessionSnapshot | null>;
  save(threadId: string, snapshot: TheiaSessionSnapshot | SessionLog, options?: TheiaSaveMetaOptions): Promise<void>;
  rename(threadId: string, title: string): Promise<TheiaThreadMeta | null>;
  archive(threadId: string, archived?: boolean): Promise<TheiaThreadMeta | null>;
  delete(threadId: string): Promise<boolean>;
  fork(threadId: string, options?: ForkTheiaThreadOptions): Promise<TheiaThreadMeta | null>;
  export(threadId: string): Promise<TheiaThreadExportData | null>;
}

interface StoredEventRecord {
  id: string;
  threadId: string;
  formatVersion: number;
  snapshot: string;
  quarantined?: boolean;
  originalId?: string;
  quarantinedAt?: number;
}

let fallbackIdCounter = 0;

function eventRecordId(threadId: string): string {
  return `${threadId}:${THEIA_SESSION_FORMAT_VERSION}`;
}

function createThreadId(now: number): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `th_${cryptoObj.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `th_${now.toString(36)}_${fallbackIdCounter}`;
}

function cloneMeta(meta: TheiaThreadMeta): TheiaThreadMeta {
  return { ...meta };
}

function isSessionLog(value: TheiaSessionSnapshot | SessionLog): value is SessionLog {
  return value instanceof SessionLog;
}

function serializeSnapshot(input: TheiaSessionSnapshot | SessionLog): string {
  const snapshot = isSessionLog(input) ? input.toSnapshot() : input;
  // Source of truth for format validation and event invariants.
  const validated = SessionLog.fromSnapshot(snapshot).toSnapshot();
  return JSON.stringify(validated);
}

function emptySnapshotJson(): string {
  return JSON.stringify({
    formatVersion: THEIA_SESSION_FORMAT_VERSION,
    events: [] satisfies TheiaSessionEvent[],
  });
}

/** Parse and validate a stored snapshot string; returns null when corrupted. */
export function parseStoredSnapshot(raw: unknown): TheiaSessionSnapshot | null {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return SessionLog.fromSnapshot(value).toSnapshot();
  } catch {
    return null;
  }
}

function normalizeCreateTitle(title: string | undefined): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  return trimmed || DEFAULT_THREAD_TITLE;
}

function buildMeta(
  existing: TheiaThreadMeta | null,
  threadId: string,
  events: readonly TheiaSessionEvent[],
  now: number,
  options: TheiaSaveMetaOptions = {},
): TheiaThreadMeta {
  const preview = deriveThreadPreview(events);
  const base = existing ?? {
    id: threadId,
    title: deriveThreadTitle(events, DEFAULT_THREAD_TITLE),
    createdAt: now,
    updatedAt: now,
    archived: false,
  };
  const title = options.title !== undefined ? normalizeCreateTitle(options.title) : base.title;
  return {
    id: base.id,
    title,
    createdAt: options.createdAt ?? base.createdAt,
    updatedAt: options.updatedAt ?? now,
    archived: options.archived ?? base.archived,
    ...(preview ? { preview } : {}),
  };
}

function sortThreads(threads: TheiaThreadMeta[]): TheiaThreadMeta[] {
  return threads.sort((a, b) => b.updatedAt - a.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// In-memory implementation
// ---------------------------------------------------------------------------

export interface MemoryTheiaSessionStoreOptions {
  now?: () => number;
  initial?: {
    sessions?: readonly TheiaThreadMeta[];
    snapshots?: Record<string, string>;
  };
}

export class InMemoryTheiaSessionStore implements TheiaSessionStore {
  readonly #now: () => number;
  readonly #sessions = new Map<string, TheiaThreadMeta>();
  readonly #snapshots = new Map<string, string>();
  readonly #quarantine = new Map<string, string>();

  constructor(options: MemoryTheiaSessionStoreOptions = {}) {
    this.#now = options.now ?? Date.now;
    for (const meta of options.initial?.sessions ?? []) {
      this.#sessions.set(meta.id, cloneMeta(meta));
    }
    for (const [threadId, raw] of Object.entries(options.initial?.snapshots ?? {})) {
      this.#snapshots.set(eventRecordId(threadId), raw);
    }
  }

  async list(options: { includeArchived?: boolean } = {}): Promise<TheiaThreadMeta[]> {
    const includeArchived = options.includeArchived ?? true;
    const entries = [...this.#sessions.values()].filter((meta) => includeArchived || !meta.archived).map(cloneMeta);
    return sortThreads(entries);
  }

  async get(threadId: string): Promise<TheiaThreadMeta | null> {
    const meta = this.#sessions.get(threadId);
    return meta ? cloneMeta(meta) : null;
  }

  async create(input: CreateTheiaThreadInput = {}): Promise<TheiaThreadMeta> {
    const now = input.now ?? this.#now();
    const id = input.id ?? createThreadId(now);
    if (this.#sessions.has(id)) throw new Error(`Theia thread already exists: ${id}`);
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
    this.#sessions.set(id, meta);
    this.#snapshots.set(eventRecordId(id), snapshotJson);
    return cloneMeta(meta);
  }

  async load(threadId: string): Promise<TheiaSessionSnapshot | null> {
    const key = eventRecordId(threadId);
    const raw = this.#snapshots.get(key);
    if (raw === undefined) return null;
    const parsed = parseStoredSnapshot(raw);
    if (!parsed) {
      this.#snapshots.delete(key);
      this.#quarantine.set(`quarantine:${key}:${this.#now()}`, raw);
      return null;
    }
    return parsed;
  }

  async save(
    threadId: string,
    snapshot: TheiaSessionSnapshot | SessionLog,
    options: TheiaSaveMetaOptions = {},
  ): Promise<void> {
    const snapshotJson = serializeSnapshot(snapshot);
    const parsed = parseStoredSnapshot(snapshotJson);
    if (!parsed) throw new Error('Invalid Theia session snapshot');
    const now = this.#now();
    const existing = this.#sessions.get(threadId) ?? null;
    const meta = buildMeta(existing, threadId, parsed.events, now, options);
    this.#sessions.set(threadId, meta);
    this.#snapshots.set(eventRecordId(threadId), snapshotJson);
  }

  async rename(threadId: string, title: string): Promise<TheiaThreadMeta | null> {
    const existing = this.#sessions.get(threadId);
    if (!existing) return null;
    const trimmed = title.trim();
    if (!trimmed) return cloneMeta(existing);
    const next: TheiaThreadMeta = { ...existing, title: trimmed };
    this.#sessions.set(threadId, next);
    return cloneMeta(next);
  }

  async archive(threadId: string, archived = true): Promise<TheiaThreadMeta | null> {
    const existing = this.#sessions.get(threadId);
    if (!existing) return null;
    const next: TheiaThreadMeta = { ...existing, archived };
    this.#sessions.set(threadId, next);
    return cloneMeta(next);
  }

  async delete(threadId: string): Promise<boolean> {
    const existed = this.#sessions.delete(threadId);
    this.#snapshots.delete(eventRecordId(threadId));
    return existed;
  }

  async fork(threadId: string, options: ForkTheiaThreadOptions = {}): Promise<TheiaThreadMeta | null> {
    const source = this.#sessions.get(threadId);
    if (!source) return null;
    const raw = this.#snapshots.get(eventRecordId(threadId));
    if (raw === undefined) return null;
    const parsed = parseStoredSnapshot(raw);
    if (!parsed) {
      await this.load(threadId);
      return null;
    }
    const now = options.now ?? this.#now();
    const id = options.id ?? createThreadId(now);
    if (this.#sessions.has(id)) throw new Error(`Theia thread already exists: ${id}`);
    const preview = deriveThreadPreview(parsed.events);
    const meta: TheiaThreadMeta = {
      id,
      title: normalizeCreateTitle(options.title ?? suggestForkTitle(source.title)),
      createdAt: now,
      updatedAt: now,
      archived: false,
      ...(preview ? { preview } : {}),
    };
    this.#sessions.set(id, meta);
    this.#snapshots.set(eventRecordId(id), JSON.stringify(parsed));
    return cloneMeta(meta);
  }

  async export(threadId: string): Promise<TheiaThreadExportData | null> {
    const meta = this.#sessions.get(threadId);
    if (!meta) return null;
    const snapshot = await this.load(threadId);
    if (!snapshot) return null;
    return { meta: cloneMeta(meta), snapshot };
  }

  /** Test/debug helper: number of snapshots moved aside after failed validation. */
  quarantinedCount(): number {
    return this.#quarantine.size;
  }
}

export function createMemoryTheiaSessionStore(options: MemoryTheiaSessionStoreOptions = {}): InMemoryTheiaSessionStore {
  return new InMemoryTheiaSessionStore(options);
}

// ---------------------------------------------------------------------------
// IndexedDB implementation
// ---------------------------------------------------------------------------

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
