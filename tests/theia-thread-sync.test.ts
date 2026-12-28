// Pure unit tests for E2EE Theia thread sync (docs/theia.md §10, docs/e2ee.md).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isValidTheiaSessionKeyEntry,
  isValidTheiaSessionKeyInventory,
  isValidTheiaSyncRow,
  isValidTheiaThreadId,
  THEIA_SYNC_MAX_PAYLOAD_CHARS,
  type TheiaSyncServerRow,
} from '../shared/theia-sync.ts';
import { generateVaultKey } from '../shared/vault/primitives.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import { createMemoryTheiaSessionStore } from '../src/lib/theia/session-store.ts';
import {
  createMemorySyncMetaStore,
  decryptTheiaThread,
  deleteRemoteTheiaThread,
  encryptTheiaThread,
  pushTheiaThread,
  syncTheiaThreads,
} from '../src/lib/theia/thread-sync.ts';

const THREAD_A = 'th_11111111-1111-1111-1111-111111111111';
const THREAD_B = 'th_22222222-2222-2222-2222-222222222222';

function makeLog(text: string, at = 100): SessionLog {
  const log = new SessionLog({ now: () => at });
  log.append({ type: 'turn/start', turnId: 'turn-1' });
  log.append({ type: 'user/message', text });
  log.append({ type: 'turn/end', turnId: 'turn-1', reason: 'completed' });
  return log;
}

function createFakeServer(vaultVersion = 1) {
  const rows = new Map<string, TheiaSyncServerRow>();
  let requests = 0;
  let tick = 0;
  const clock = Date.UTC(2026, 0, 1);
  const nextIso = () => new Date(clock + ++tick * 1000).toISOString();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    requests++;
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, 'http://localhost');
    const prefix = '/api/theia/sessions';
    if (!url.pathname.startsWith(prefix)) return new Response('not found', { status: 404 });
    const rest = url.pathname.slice(prefix.length);
    const method = (init.method ?? 'GET').toUpperCase();

    if (method === 'GET' && rest === '') {
      return json({ sessions: [...rows.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) });
    }
    if (method === 'GET' && rest.startsWith('/')) {
      const id = decodeURIComponent(rest.slice(1));
      const row = rows.get(id);
      return row ? json({ session: row }) : json({ error: 'Theia session not found' }, 404);
    }
    if (method === 'PUT' && rest.startsWith('/')) {
      const id = decodeURIComponent(rest.slice(1));
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      if (body.vk_version !== vaultVersion) return json({ error: 'vault_key_changed' }, 409);
      const existing = rows.get(id);
      if (existing && typeof body.base_updated_at === 'string' && existing.updated_at > body.base_updated_at) {
        return json({ error: 'conflict', updated_at: existing.updated_at }, 409);
      }
      const updatedAt = nextIso();
      rows.set(id, {
        id,
        item_key_wrapped: body.item_key_wrapped as string,
        payload: body.payload as string,
        vk_version: body.vk_version as number,
        created_at: existing?.created_at ?? updatedAt,
        updated_at: updatedAt,
      });
      return json({ ok: true, id, vk_version: body.vk_version, updated_at: updatedAt });
    }
    if (method === 'DELETE' && rest.startsWith('/')) {
      const id = decodeURIComponent(rest.slice(1));
      const version = Number(url.searchParams.get('vk_version'));
      if (version !== vaultVersion) return json({ error: 'vault_key_changed' }, 409);
      const removed = rows.delete(id);
      return removed ? json({ ok: true }) : json({ error: 'Theia session not found' }, 404);
    }
    return new Response('method not allowed', { status: 405 });
  }) as typeof fetch;

  return {
    fetchImpl,
    rows,
    get requests() {
      return requests;
    },
  };
}

async function seedRow(
  server: ReturnType<typeof createFakeServer>,
  vk: Uint8Array,
  id: string,
  title: string,
  text: string,
  updatedAt: number,
  options: { vkVersion?: number; archived?: boolean } = {},
) {
  const snapshot = makeLog(text, updatedAt).toSnapshot();
  const envelope = await encryptTheiaThread(
    vk,
    id,
    {
      meta: { id, title, createdAt: updatedAt - 100, updatedAt, archived: options.archived ?? false },
      snapshot,
    },
    options.vkVersion ?? 1,
  );
  const iso = new Date(updatedAt).toISOString();
  const row: TheiaSyncServerRow = {
    id,
    item_key_wrapped: envelope.item_key_wrapped,
    payload: envelope.payload,
    vk_version: envelope.vk_version,
    created_at: iso,
    updated_at: iso,
  };
  server.rows.set(id, row);
  return row;
}

describe('Theia thread encryption', () => {
  it('round-trips title and events with thread-id AAD and hides plaintext on the wire', async () => {
    const vk = generateVaultKey();
    const id = THREAD_A;
    const snapshot = makeLog('Top secret message', 200).toSnapshot();
    const meta = { id, title: 'Top secret title', createdAt: 150, updatedAt: 200, archived: false };
    const envelope = await encryptTheiaThread(vk, id, { meta, snapshot }, 3);
    assert.equal(envelope.vk_version, 3);
    assert.ok(!envelope.payload.includes('Top secret'));
    assert.ok(!envelope.item_key_wrapped.includes('Top secret'));
    assert.ok(!envelope.payload.includes('message'));

    const plaintext = await decryptTheiaThread(vk, id, envelope);
    assert.equal(plaintext.format, 1);
    assert.equal(plaintext.id, id);
    assert.equal(plaintext.title, 'Top secret title');
    assert.deepEqual(plaintext.snapshot, snapshot);
    assert.equal(plaintext.updatedAt, 200);

    const otherKey = generateVaultKey();
    await assert.rejects(() => decryptTheiaThread(otherKey, id, envelope));
    await assert.rejects(() => decryptTheiaThread(vk, THREAD_B, envelope));
  });

  it('validates thread ids and server row shapes', () => {
    assert.equal(isValidTheiaThreadId(THREAD_A), true);
    assert.equal(isValidTheiaThreadId('short'), false);
    assert.equal(isValidTheiaThreadId('th_../bad'), false);
    assert.equal(isValidTheiaThreadId(42), false);

    const good: TheiaSyncServerRow = {
      id: THREAD_A,
      item_key_wrapped: 'AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA',
      payload: 'AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA',
      vk_version: 1,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    assert.equal(isValidTheiaSyncRow(good), true);
    assert.equal(isValidTheiaSyncRow({ ...good, payload: 'not-wrapped' }), false);
    assert.equal(isValidTheiaSyncRow({ ...good, id: 'bad id' }), false);
    assert.equal(isValidTheiaSyncRow({ ...good, vk_version: 0 }), false);
    assert.equal(
      isValidTheiaSyncRow({ ...good, payload: `AAAAAAAAAAAAAAAA.${'A'.repeat(THEIA_SYNC_MAX_PAYLOAD_CHARS)}` }),
      false,
    );
    assert.equal(
      isValidTheiaSyncRow({
        ...good,
        payload: `AAAAAAAAAAAAAAAA.${'A'.repeat(Math.floor((THEIA_SYNC_MAX_PAYLOAD_CHARS - 17) / 4) * 4)}`,
      }),
      true,
      'a row at the D1-safe cap is valid',
    );

    const entry = {
      id: THREAD_A,
      item_key_wrapped: good.item_key_wrapped,
      item_key_wrapped_before: good.item_key_wrapped,
    };
    assert.equal(isValidTheiaSessionKeyEntry(entry), true);
    assert.equal(isValidTheiaSessionKeyEntry({ ...entry, id: 'bad' }), false);
    assert.equal(isValidTheiaSessionKeyEntry({ ...entry, item_key_wrapped: 'nope' }), false);
    assert.equal(isValidTheiaSessionKeyInventory([entry]), true);
    assert.equal(isValidTheiaSessionKeyInventory([entry, entry]), false, 'duplicate ids are rejected');
    assert.equal(isValidTheiaSessionKeyInventory([null]), false);
    assert.equal(isValidTheiaSessionKeyInventory('not-an-array'), false);
  });

  it('handles a 413 too-large response without crashing or looping', async () => {
    const vk = generateVaultKey();
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('hello'), now: 1000 });
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(raw, 'http://localhost');
      if ((init.method ?? 'GET').toUpperCase() === 'GET' && url.pathname === '/api/theia/sessions') {
        return new Response(JSON.stringify({ sessions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'payload_too_large' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const sync = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl });
    assert.equal(sync.status, 'too_large');
    assert.equal(sync.uploaded, 0);
    assert.equal((await store.get(THREAD_A))?.title, 'Local');
    const push = await pushTheiaThread({ store, threadId: THREAD_A, vk, vkVersion: 1, fetchImpl });
    assert.equal(push.status, 'too_large');
    assert.equal((await store.get(THREAD_A))?.title, 'Local');
  });

  it('reports error and keeps local content when the server response is malformed', async () => {
    const vk = generateVaultKey();
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('hello'), now: 1000 });
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ sessions: [{ id: THREAD_A }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const result = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl });
    assert.equal(result.status, 'error');
    assert.equal(result.uploaded, 0);
    assert.equal((await store.get(THREAD_A))?.title, 'Local');
  });
});

describe('Theia thread sync merge policy', () => {
  it('uploads local-only threads and skips unchanged ones on the next pass', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    const metaStore = createMemorySyncMetaStore();
    const created = await store.create({
      id: THREAD_A,
      title: 'Local title',
      snapshot: makeLog('Local body'),
      now: 1000,
    });
    assert.equal(created.id, THREAD_A);

    const first = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: server.fetchImpl, metaStore });
    assert.equal(first.status, 'synced');
    assert.equal(first.uploaded, 1);
    assert.equal(first.downloaded, 0);
    const row = server.rows.get(THREAD_A);
    assert.ok(row);
    assert.equal(row.vk_version, 1);
    assert.ok(!row.payload.includes('Local title'));
    const decrypted = await decryptTheiaThread(vk, THREAD_A, row);
    assert.equal(decrypted.title, 'Local title');
    assert.equal(decrypted.snapshot.events[1]?.type, 'user/message');

    const requestsBefore = server.requests;
    const second = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: server.fetchImpl, metaStore });
    assert.equal(second.status, 'synced');
    assert.equal(second.uploaded, 0);
    assert.equal(second.downloaded, 0);
    assert.equal(second.skipped, 1);
    assert.equal(server.requests, requestsBefore + 1, 'only the GET list should run');
  });

  it('downloads remote-only threads preserving title, timestamps and archive flag', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 9999 });
    const metaStore = createMemorySyncMetaStore();
    await seedRow(server, vk, THREAD_A, 'Remote title', 'Remote hello', 5000, { archived: true });

    const result = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: server.fetchImpl, metaStore });
    assert.equal(result.status, 'synced');
    assert.equal(result.downloaded, 1);
    assert.deepEqual(result.changedIds, [THREAD_A]);
    const meta = await store.get(THREAD_A);
    assert.equal(meta?.title, 'Remote title');
    assert.equal(meta?.updatedAt, 5000);
    assert.equal(meta?.createdAt, 4900);
    assert.equal(meta?.archived, true);
    const snapshot = await store.load(THREAD_A);
    assert.equal(snapshot?.events[1]?.type, 'user/message');
  });

  it('prefers a newer local copy on conflict and archives the remote loser', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 3000 });
    const metaStore = createMemorySyncMetaStore();
    await store.create({ id: THREAD_A, title: 'Local title', snapshot: makeLog('Local body', 3000), now: 3000 });
    await seedRow(server, vk, THREAD_A, 'Remote title', 'Remote body', 2000);
    metaStore.set(THREAD_A, {
      localUpdatedAt: 1000,
      remoteUpdatedAt: 1000,
      serverUpdatedAt: server.rows.get(THREAD_A)?.updated_at ?? '',
    });

    const result = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: server.fetchImpl, metaStore });
    assert.equal(result.status, 'synced');
    assert.equal(result.uploaded, 1);
    assert.equal(result.downloaded, 0);
    assert.equal(result.conflicts, 1);

    const serverRow = server.rows.get(THREAD_A);
    assert.ok(serverRow);
    const decrypted = await decryptTheiaThread(vk, THREAD_A, serverRow);
    assert.equal(decrypted.title, 'Local title');
    const all = await store.list({ includeArchived: true });
    const copy = all.find((thread) => thread.id !== THREAD_A);
    assert.ok(copy);
    assert.equal(copy.archived, true);
    assert.match(copy.title, /^Conflict copy: Remote title/);
    const copySnapshot = await store.load(copy.id);
    assert.equal((copySnapshot?.events[1] as { text?: string } | undefined)?.text, 'Remote body');
  });

  it('adopts a newer remote copy on conflict and archives the local loser', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 2000 });
    const metaStore = createMemorySyncMetaStore();
    await store.create({ id: THREAD_A, title: 'Local title', snapshot: makeLog('Local body', 2000), now: 2000 });
    await seedRow(server, vk, THREAD_A, 'Remote title', 'Remote body', 4000);
    metaStore.set(THREAD_A, {
      localUpdatedAt: 1000,
      remoteUpdatedAt: 1000,
      serverUpdatedAt: server.rows.get(THREAD_A)?.updated_at ?? '',
    });

    const result = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: server.fetchImpl, metaStore });
    assert.equal(result.status, 'synced');
    assert.equal(result.downloaded, 1);
    assert.equal(result.uploaded, 0);
    assert.equal(result.conflicts, 1);
    const meta = await store.get(THREAD_A);
    assert.equal(meta?.title, 'Remote title');
    assert.equal(meta?.updatedAt, 4000);
    const snapshot = await store.load(THREAD_A);
    assert.equal((snapshot?.events[1] as { text?: string } | undefined)?.text, 'Remote body');

    const all = await store.list({ includeArchived: true });
    const copy = all.find((thread) => thread.id !== THREAD_A);
    assert.ok(copy);
    assert.equal(copy.archived, true);
    assert.match(copy.title, /^Conflict copy: Local title/);
    const copySnapshot = await store.load(copy.id);
    assert.equal((copySnapshot?.events[1] as { text?: string } | undefined)?.text, 'Local body');
  });

  it('skips network calls entirely while the vault is locked', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('Local body'), now: 1000 });
    const locked = await syncTheiaThreads({ store, vk: null, vkVersion: null, fetchImpl: server.fetchImpl });
    assert.equal(locked.status, 'locked');
    assert.equal(locked.uploaded, 0);
    assert.equal(server.requests, 0);
    const missingVersion = await syncTheiaThreads({ store, vk, vkVersion: null, fetchImpl: server.fetchImpl });
    assert.equal(missingVersion.status, 'locked');
    assert.equal(server.requests, 0);
  });

  it('surfaces stale state instead of uploading with a stale vk_version', async () => {
    const vk = generateVaultKey();
    const staleRowsServer = createFakeServer(2);
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('Local body'), now: 1000 });
    await seedRow(staleRowsServer, vk, THREAD_A, 'Remote', 'Remote body', 2000, { vkVersion: 2 });
    const staleRow = await syncTheiaThreads({
      store,
      vk,
      vkVersion: 1,
      fetchImpl: staleRowsServer.fetchImpl,
    });
    assert.equal(staleRow.status, 'stale');
    assert.equal(staleRow.uploaded, 0);
    assert.equal(staleRow.downloaded, 0);
    assert.ok(!staleRow.changedIds.includes(THREAD_A));

    const rotatedServer = createFakeServer(2);
    const rotated = await syncTheiaThreads({
      store,
      vk,
      vkVersion: 1,
      fetchImpl: rotatedServer.fetchImpl,
    });
    assert.equal(rotated.status, 'stale');
    assert.equal(rotatedServer.rows.size, 0);

    const push = await pushTheiaThread({
      store,
      threadId: THREAD_A,
      vk,
      vkVersion: 1,
      fetchImpl: rotatedServer.fetchImpl,
    });
    assert.equal(push.status, 'stale');
  });

  it('reports offline when fetch rejects and keeps local threads', async () => {
    const vk = generateVaultKey();
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('Local body'), now: 1000 });
    const offlineFetch = (async () => {
      throw new TypeError('network down');
    }) as typeof fetch;
    const result = await syncTheiaThreads({ store, vk, vkVersion: 1, fetchImpl: offlineFetch });
    assert.equal(result.status, 'offline');
    assert.equal((await store.get(THREAD_A))?.title, 'Local');
  });
});

describe('Theia single-thread push and delete helpers', () => {
  it('pushes one thread, detects a base_updated_at conflict and deletes with vk_version', async () => {
    const vk = generateVaultKey();
    const server = createFakeServer(1);
    const store = createMemoryTheiaSessionStore({ now: () => 1000 });
    const metaStore = createMemorySyncMetaStore();
    await store.create({ id: THREAD_A, title: 'Local', snapshot: makeLog('Local body'), now: 1000 });

    const pushed = await pushTheiaThread({
      store,
      threadId: THREAD_A,
      vk,
      vkVersion: 1,
      fetchImpl: server.fetchImpl,
      metaStore,
    });
    assert.equal(pushed.status, 'synced');
    assert.ok(server.rows.has(THREAD_A));

    const row = server.rows.get(THREAD_A);
    assert.ok(row);
    row.updated_at = '2099-01-01T00:00:00.000Z';
    metaStore.set(THREAD_A, {
      localUpdatedAt: 1000,
      remoteUpdatedAt: 1000,
      serverUpdatedAt: '2000-01-01T00:00:00.000Z',
    });
    const conflicted = await pushTheiaThread({
      store,
      threadId: THREAD_A,
      vk,
      vkVersion: 1,
      fetchImpl: server.fetchImpl,
      metaStore,
    });
    assert.equal(conflicted.status, 'error');
    assert.equal(conflicted.conflict, true);

    const staleDelete = await deleteRemoteTheiaThread(THREAD_A, 2, server.fetchImpl);
    assert.equal(staleDelete.status, 'stale');
    assert.ok(server.rows.has(THREAD_A));
    const deleted = await deleteRemoteTheiaThread(THREAD_A, 1, server.fetchImpl);
    assert.equal(deleted.status, 'synced');
    assert.ok(!server.rows.has(THREAD_A));
    const missing = await deleteRemoteTheiaThread(THREAD_A, 1, server.fetchImpl);
    assert.equal(missing.status, 'synced');
  });
});
