import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SessionLog, THEIA_SESSION_FORMAT_VERSION, type TheiaSessionSnapshot } from '../src/lib/theia/events.ts';
import {
  ACTIVE_THREAD_STORAGE_KEY,
  createBrowserTheiaSessionStore,
  createDebouncedSessionWriter,
  createIndexedDbTheiaSessionStore,
  createMemoryTheiaSessionStore,
  getStoredActiveThreadId,
  parseStoredSnapshot,
  setStoredActiveThreadId,
  type TheiaSessionStore,
  type TheiaThreadMeta,
} from '../src/lib/theia/session-store.ts';

function makeLog(text = 'Hello Theia'): SessionLog {
  const log = new SessionLog({ now: () => 100 });
  log.append({ type: 'turn/start', turnId: 'turn-1' });
  log.append({ type: 'user/message', text });
  log.append({ type: 'turn/end', turnId: 'turn-1', reason: 'completed' });
  return log;
}

function deferredMeta(id: string, overrides: Partial<TheiaThreadMeta> = {}): TheiaThreadMeta {
  return {
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    ...overrides,
  };
}

describe('InMemoryTheiaSessionStore', () => {
  it('creates, lists, saves and reloads snapshots', async () => {
    let now = 1000;
    const store = createMemoryTheiaSessionStore({ now: () => now });
    const created = await store.create({ title: '  First thread  ' });
    assert.equal(created.title, 'First thread');
    assert.equal(created.archived, false);
    assert.deepEqual(await store.load(created.id), {
      formatVersion: THEIA_SESSION_FORMAT_VERSION,
      events: [],
    });

    const log = makeLog('What is in /home?');
    now = 2000;
    await store.save(created.id, log);
    const loaded = await store.load(created.id);
    assert.equal(loaded?.formatVersion, THEIA_SESSION_FORMAT_VERSION);
    assert.equal(loaded?.events.length, 3);
    assert.equal(loaded?.events[1]?.type, 'user/message');

    const meta = await store.get(created.id);
    assert.equal(meta?.updatedAt, 2000);
    assert.equal(meta?.preview, 'What is in /home?');
    const listed = await store.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, created.id);
  });

  it('sorts threads by most recently updated and filters archived', async () => {
    const store = createMemoryTheiaSessionStore({ now: () => 5000 });
    const first = await store.create({ title: 'Older', now: 100 });
    const second = await store.create({ title: 'Newer', now: 200 });
    let listed = await store.list();
    assert.deepEqual(
      listed.map((thread) => thread.id),
      [second.id, first.id],
    );
    await store.save(first.id, new SessionLog());
    listed = await store.list();
    assert.equal(listed[0]?.id, first.id);

    await store.archive(second.id, true);
    assert.equal(
      (await store.list({ includeArchived: false })).some((t) => t.id === second.id),
      false,
    );
    assert.equal(
      (await store.list({ includeArchived: true })).some((t) => t.id === second.id),
      true,
    );
    assert.equal((await store.archive(second.id, false))?.archived, false);
    assert.equal(
      (await store.list({ includeArchived: false })).some((t) => t.id === second.id),
      true,
    );
  });

  it('renames, forks independently, exports and deletes', async () => {
    let now = 3000;
    const store = createMemoryTheiaSessionStore({ now: () => now });
    const created = await store.create({ title: 'Original' });
    await store.save(created.id, makeLog('fork me'));
    assert.equal((await store.rename(created.id, 'Renamed'))?.title, 'Renamed');
    assert.equal((await store.rename(created.id, '   '))?.title, 'Renamed');
    assert.equal(await store.rename('missing', 'Nope'), null);

    now = 4000;
    const forked = await store.fork(created.id);
    assert.ok(forked);
    assert.notEqual(forked.id, created.id);
    assert.equal(forked.title, 'Renamed (copy)');
    const originalSnapshot = await store.load(created.id);
    assert.deepEqual(await store.load(forked.id), originalSnapshot);

    const forkLog = SessionLog.fromSnapshot(await store.load(forked.id));
    forkLog.append({ type: 'user/message', text: 'only fork changes' });
    await store.save(forked.id, forkLog);
    assert.equal((await store.load(created.id))?.events.length, 3);
    assert.equal((await store.load(forked.id))?.events.length, 4);

    const exported = await store.export(created.id);
    assert.ok(exported);
    assert.equal(exported.meta.id, created.id);
    assert.equal(exported.snapshot.events.length, 3);

    assert.equal(await store.fork('missing'), null);
    assert.equal(await store.delete(created.id), true);
    assert.equal(await store.get(created.id), null);
    assert.equal(await store.load(created.id), null);
    assert.equal(await store.export(created.id), null);
    assert.equal(await store.delete(created.id), false);
    assert.equal((await store.get(forked.id))?.title, 'Renamed (copy)');
  });

  it('validates snapshots on save and returns load null when absent', async () => {
    const store = createMemoryTheiaSessionStore({ now: () => 1 });
    const created = await store.create();
    const invalid = { formatVersion: 2, events: [] } as unknown as TheiaSessionSnapshot;
    await assert.rejects(() => store.save(created.id, invalid), /Unsupported Theia session format/);
    assert.equal(await store.load('unknown-thread'), null);
    assert.equal(await store.get('unknown-thread'), null);
    assert.equal(await store.rename('unknown-thread', 'x'), null);
    assert.equal(await store.archive('unknown-thread'), null);
  });

  it('quarantines corrupt snapshots instead of crashing', async () => {
    const store = createMemoryTheiaSessionStore({
      now: () => 900,
      initial: {
        sessions: [
          deferredMeta('bad-json', { title: 'Broken JSON' }),
          deferredMeta('bad-version', { title: 'Old version' }),
          deferredMeta('good', { title: 'Good' }),
        ],
        snapshots: {
          'bad-json': '{not json',
          'bad-version': JSON.stringify({ formatVersion: 99, events: [] }),
          good: JSON.stringify({
            formatVersion: THEIA_SESSION_FORMAT_VERSION,
            events: [{ seq: 1, at: 1, type: 'user/message', text: 'still here' }],
          }),
        },
      },
    });
    assert.equal(await store.load('bad-json'), null);
    assert.equal(await store.load('bad-version'), null);
    assert.equal(store.quarantinedCount(), 2);
    const good = await store.load('good');
    assert.equal(good?.events.length, 1);
    assert.equal(good?.events[0]?.type === 'user/message' ? good.events[0].text : '', 'still here');
    // Metadata survives so the user can still see/rename/delete the thread.
    assert.equal((await store.get('bad-json'))?.title, 'Broken JSON');
  });
});

describe('parseStoredSnapshot', () => {
  it('accepts valid snapshots and rejects malformed or wrong-version data', () => {
    const valid = JSON.stringify({
      formatVersion: THEIA_SESSION_FORMAT_VERSION,
      events: [
        { seq: 1, at: 10, type: 'user/message', text: 'hi' },
        { seq: 2, at: 11, type: 'assistant/message', text: 'hello' },
      ],
    });
    const parsed = parseStoredSnapshot(valid);
    assert.equal(parsed?.events.length, 2);
    assert.equal(parseStoredSnapshot('not-json'), null);
    assert.equal(parseStoredSnapshot(JSON.stringify({ formatVersion: 2, events: [] })), null);
    assert.equal(
      parseStoredSnapshot(
        JSON.stringify({
          formatVersion: THEIA_SESSION_FORMAT_VERSION,
          events: [
            { seq: 2, at: 1, type: 'user/message', text: 'a' },
            { seq: 1, at: 2, type: 'user/message', text: 'b' },
          ],
        }),
      ),
      null,
    );
  });
});

describe('IndexedDbTheiaSessionStore fail-soft', () => {
  it('returns empty reads and no-op writes when IndexedDB is unavailable', async () => {
    const store = createIndexedDbTheiaSessionStore({ factory: null });
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.get('x'), null);
    assert.equal(await store.load('x'), null);
    await store.save('x', makeLog());
    const created = await store.create({ title: 'Offline' });
    assert.equal(created.id.length > 0, true);
    assert.equal(await store.get(created.id), null);
    assert.equal(await store.rename(created.id, 'Nope'), null);
    assert.equal(await store.archive(created.id, true), null);
    assert.equal(await store.delete(created.id), false);
    assert.equal(await store.fork(created.id), null);
    assert.equal(await store.export(created.id), null);
  });

  it('createBrowserTheiaSessionStore falls back to in-memory storage', async () => {
    const store = createBrowserTheiaSessionStore({ factory: null, now: () => 10 });
    const created = await store.create({ title: 'Memory fallback' });
    await store.save(created.id, makeLog('persists in memory only'));
    assert.equal((await store.list()).length, 1);
    assert.equal((await store.load(created.id))?.events.length, 3);
  });
});

describe('Debounced session writer', () => {
  function stubStore(saves: Array<{ id: string; snapshot: TheiaSessionSnapshot }>): TheiaSessionStore {
    return {
      list: async () => [],
      get: async () => null,
      create: async () => {
        throw new Error('create unused in writer test');
      },
      load: async () => null,
      save: async (id, snapshot) => {
        saves.push({
          id,
          snapshot: snapshot instanceof SessionLog ? snapshot.toSnapshot() : snapshot,
        });
      },
      rename: async () => null,
      archive: async () => null,
      delete: async () => false,
      fork: async () => null,
      export: async () => null,
    };
  }

  it('coalesces repeated queued snapshots and flushes on demand', async () => {
    const saves: Array<{ id: string; snapshot: TheiaSessionSnapshot }> = [];
    const writer = createDebouncedSessionWriter(stubStore(saves), { delayMs: 1000 });
    const log = new SessionLog({ now: () => 1 });
    log.append({ type: 'user/message', text: 'first' });
    writer.queue('thread-a', log);
    log.append({ type: 'assistant/message', text: 'second' });
    writer.queue('thread-a', log);
    assert.equal(writer.hasPending('thread-a'), true);
    await writer.flush('thread-a');
    assert.equal(saves.length, 1);
    assert.equal(saves[0]?.id, 'thread-a');
    assert.equal(saves[0]?.snapshot.events.length, 2);
    assert.equal(writer.hasPending(), false);
  });

  it('debounces automatically and supports cancel', async () => {
    const saves: Array<{ id: string; snapshot: TheiaSessionSnapshot }> = [];
    const writer = createDebouncedSessionWriter(stubStore(saves), { delayMs: 5 });
    const log = makeLog('auto save');
    writer.queue('thread-b', log);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(saves.length, 1);

    writer.queue('thread-b', log);
    assert.equal(writer.hasPending('thread-b'), true);
    writer.cancel('thread-b');
    assert.equal(writer.hasPending('thread-b'), false);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(saves.length, 1);
  });
});

// Minimal in-process fake IndexedDB to exercise the real IDB plugin path.
class FakeRequest<T = unknown> {
  result: T | undefined = undefined;
  error: Error | null = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
  onblocked: (() => void) | null = null;
}

class FakeObjectStore {
  readonly #tx: FakeTransaction;
  readonly #data: Map<string, unknown>;
  readonly #keyPath: string;

  constructor(tx: FakeTransaction, data: Map<string, unknown>, keyPath: string) {
    this.#tx = tx;
    this.#data = data;
    this.#keyPath = keyPath;
  }

  #request<T>(run: (resolve: (value: T) => void) => void): FakeRequest<T> {
    const request = new FakeRequest<T>();
    this.#tx.begin();
    queueMicrotask(() => {
      run((value) => {
        request.result = value;
        request.onsuccess?.();
        this.#tx.finish();
      });
    });
    return request;
  }

  get(key: unknown): FakeRequest<unknown> {
    return this.#request((resolve) => resolve(this.#data.get(String(key))));
  }

  getAll(): FakeRequest<unknown[]> {
    return this.#request((resolve) => resolve([...this.#data.values()]));
  }

  put(value: unknown): FakeRequest<string> {
    return this.#request((resolve) => {
      const record = value as Record<string, unknown>;
      const key = String(record[this.#keyPath] ?? '');
      this.#data.set(key, structuredClone(value));
      resolve(key);
    });
  }

  delete(key: unknown): FakeRequest<undefined> {
    return this.#request((resolve) => {
      this.#data.delete(String(key));
      resolve(undefined);
    });
  }
}

class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: Error | null = null;
  #pending = 0;
  #completed = false;
  #scheduled = false;
  readonly #db: FakeDb;

  constructor(db: FakeDb) {
    this.#db = db;
  }

  begin(): void {
    this.#pending += 1;
  }

  finish(): void {
    this.#pending = Math.max(0, this.#pending - 1);
    this.#scheduleCheck();
  }

  #scheduleCheck(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#completed || this.#pending > 0) return;
      this.#completed = true;
      this.oncomplete?.();
    });
  }

  objectStore(name: string): FakeObjectStore {
    const data = this.#db.stores.get(name);
    if (!data) throw new Error(`Unknown store: ${name}`);
    return new FakeObjectStore(this, data, this.#db.keyPaths.get(name) ?? 'id');
  }
}

class FakeDb {
  readonly stores = new Map<string, Map<string, unknown>>();
  readonly keyPaths = new Map<string, string>();
  readonly objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  };
  onversionchange: (() => void) | null = null;

  createObjectStore(name: string, options: { keyPath?: string } = {}): object {
    if (this.stores.has(name)) throw new Error(`Store exists: ${name}`);
    this.stores.set(name, new Map());
    this.keyPaths.set(name, options.keyPath ?? 'key');
    return {};
  }

  close(): void {}

  transaction(_names: string | string[]): FakeTransaction {
    return new FakeTransaction(this);
  }
}

class FakeFactory {
  readonly databases = new Map<string, FakeDb>();
  readonly versions = new Map<string, number>();

  open(name: string, version = 1): FakeRequest<FakeDb> {
    const request = new FakeRequest<FakeDb>();
    queueMicrotask(() => {
      let db = this.databases.get(name);
      if (!db) {
        db = new FakeDb();
        this.databases.set(name, db);
      }
      const previous = this.versions.get(name) ?? 0;
      request.result = db;
      if (previous < version) {
        this.versions.set(name, version);
        request.onupgradeneeded?.();
      }
      request.onsuccess?.();
    });
    return request;
  }
}

describe('IndexedDbTheiaSessionStore', () => {
  it('persists sessions and snapshots, quarantines corruption and forks', async () => {
    const factory = new FakeFactory();
    let now = 500;
    const store = createIndexedDbTheiaSessionStore({
      factory: factory as unknown as IDBFactory,
      now: () => now,
    });
    const created = await store.create({ title: 'Indexed thread' });
    assert.equal(created.title, 'Indexed thread');
    assert.equal((await store.list()).length, 1);

    const log = makeLog('Indexed prompt');
    now = 700;
    await store.save(created.id, log);
    const loaded = await store.load(created.id);
    assert.equal(loaded?.events.length, 3);
    const meta = await store.get(created.id);
    assert.equal(meta?.updatedAt, 700);
    assert.equal(meta?.preview, 'Indexed prompt');

    assert.equal((await store.rename(created.id, 'Renamed indexed'))?.title, 'Renamed indexed');
    const forked = await store.fork(created.id);
    assert.ok(forked);
    assert.notEqual(forked.id, created.id);
    assert.equal(forked.title, 'Renamed indexed (copy)');
    assert.deepEqual(await store.load(forked.id), loaded);

    await store.archive(created.id, true);
    assert.equal(
      (await store.list({ includeArchived: false })).some((t) => t.id === created.id),
      false,
    );
    const exported = await store.export(created.id);
    assert.equal(exported?.meta.archived, true);
    assert.equal(exported?.snapshot.events.length, 3);

    // Overwrite the stored snapshot with an unsupported version: load quarantines it.
    const db = factory.databases.get('flaxia_theia');
    const eventsData = db?.stores.get('session_events');
    assert.ok(eventsData);
    const key = `${created.id}:${THEIA_SESSION_FORMAT_VERSION}`;
    eventsData.set(key, {
      id: key,
      threadId: created.id,
      formatVersion: THEIA_SESSION_FORMAT_VERSION,
      snapshot: JSON.stringify({ formatVersion: 2, events: [] }),
    });
    assert.equal(await store.load(created.id), null);
    assert.equal(eventsData.has(key), false);
    const quarantined = [...eventsData.values()].some(
      (value) => (value as { quarantined?: boolean }).quarantined === true,
    );
    assert.equal(quarantined, true);
    // Other threads keep loading after one corrupt snapshot is quarantined.
    assert.equal((await store.load(forked.id))?.events.length, 3);

    assert.equal(await store.delete(forked.id), true);
    assert.equal(await store.get(forked.id), null);
    assert.equal(await store.delete(forked.id), false);
  });

  it('keeps active-thread preference in localStorage only as an id', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
          data.set(key, value);
        },
        removeItem: (key: string) => {
          data.delete(key);
        },
      },
    });
    try {
      assert.equal(getStoredActiveThreadId(), null);
      setStoredActiveThreadId('thread-123');
      assert.equal(data.get(ACTIVE_THREAD_STORAGE_KEY), 'thread-123');
      assert.equal(data.size, 1);
      assert.equal(getStoredActiveThreadId(), 'thread-123');
      setStoredActiveThreadId(null);
      assert.equal(getStoredActiveThreadId(), null);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
