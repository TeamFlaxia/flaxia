// In-memory implementation of the Theia session store for tests and non-IDB browsers.
import { SessionLog, type TheiaSessionSnapshot } from './events.ts';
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
  serializeSnapshot,
  sortThreads,
  type TheiaSaveMetaOptions,
  type TheiaSessionStore,
  type TheiaThreadExportData,
  type TheiaThreadMeta,
} from './session-store-shared.ts';
import { deriveThreadPreview, suggestForkTitle } from './thread-export.ts';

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
