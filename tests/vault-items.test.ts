// Vault item listing tolerance and stale device-key recovery (docs/e2ee.md).
//
// Pure unit tests: fetch is stubbed with encrypted rows built from the shared
// vault primitives, so no dev server is required.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { encryptVaultItem, generateVaultKey } from '../shared/vault/primitives.ts';
import { listVaultItems, listVaultItemsSafe, type VaultItemKind } from '../src/lib/vault/items.ts';
import { getVaultKey, getVaultKeySource, lockVault, setVaultKey } from '../src/lib/vault/session.ts';

const KIND: VaultItemKind = 'private_note';

interface StoredItem {
  id: string;
  item_key_wrapped: string;
  payload: string;
  kind: VaultItemKind;
  vk_version: number;
  created_at: string;
  updated_at: string;
}

const priorFetch = globalThis.fetch;
let servedItems: StoredItem[] = [];

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (raw.startsWith('/api/vault/items?kind=')) {
    return new Response(JSON.stringify({ items: servedItems }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch: ${raw}`);
}) as typeof fetch;

beforeEach(() => {
  servedItems = [];
  lockVault();
  setVaultKey(null, null);
});

after(() => {
  globalThis.fetch = priorFetch;
});

async function storedItem(id: string, value: unknown, encryptWith: Uint8Array, version = 1): Promise<StoredItem> {
  const plaintext = new TextEncoder().encode(JSON.stringify({ format: 1, kind: KIND, value }));
  let encrypted: Awaited<ReturnType<typeof encryptVaultItem>>;
  try {
    encrypted = await encryptVaultItem(encryptWith, id, plaintext);
  } finally {
    plaintext.fill(0);
  }
  return {
    id,
    item_key_wrapped: encrypted.item_key_wrapped,
    payload: encrypted.payload,
    kind: KIND,
    vk_version: version,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

test('strict list throws on a corrupted item', async () => {
  const vk = generateVaultKey();
  const staleVk = generateVaultKey();
  setVaultKey(vk, 1, 'password');
  servedItems = [
    await storedItem('good-item-000001', { text: 'ok' }, vk),
    await storedItem('bad-item-0000001', { text: 'stale' }, staleVk),
  ];

  await assert.rejects(() => listVaultItems(KIND), /unable to decrypt vault value/);
  assert.deepEqual(getVaultKey(), vk, 'a per-item failure does not lock a password session');
});

test('tolerant list skips unreadable items and reports their ids', async () => {
  const vk = generateVaultKey();
  const staleVk = generateVaultKey();
  setVaultKey(vk, 1, 'password');
  const good = await storedItem('good-item-000001', { text: 'ok' }, vk);
  const bad = await storedItem('bad-item-0000001', { text: 'stale' }, staleVk);
  servedItems = [good, bad];

  const unreadable: string[] = [];
  const items = await listVaultItems<{ text: string }>(KIND, {
    skipUnreadable: true,
    onUnreadable: (id) => {
      unreadable.push(id);
    },
  });

  assert.deepEqual(items, [{ id: good.id, value: { text: 'ok' } }]);
  assert.deepEqual(unreadable, [bad.id]);
});

test('listVaultItemsSafe returns readable items alongside unreadableIds', async () => {
  const vk = generateVaultKey();
  const staleVk = generateVaultKey();
  setVaultKey(vk, 1, 'password');
  const good = await storedItem('good-item-000001', { text: 'ok' }, vk);
  const bad = await storedItem('bad-item-0000001', { text: 'stale' }, staleVk);
  servedItems = [good, bad];

  const safe = await listVaultItemsSafe<{ text: string }>(KIND);
  assert.deepEqual(safe.items, [{ id: good.id, value: { text: 'ok' } }]);
  assert.deepEqual(safe.unreadableIds, [bad.id]);
});

test('device/paired source with every item failing locks the vault as stale', async () => {
  for (const source of ['device', 'paired'] as const) {
    const vk = generateVaultKey();
    const staleVk = generateVaultKey();
    setVaultKey(vk, 1, source);
    servedItems = [await storedItem('bad-item-0000001', { text: 'stale' }, staleVk)];

    await assert.rejects(
      () => listVaultItems(KIND, { skipUnreadable: true }),
      /Vault key on this device is out of date/,
    );
    assert.equal(getVaultKey(), null, `${source}: stale auto-unlocked key is dropped`);
    assert.equal(getVaultKeySource(), null, `${source}: source resets with lock`);
  }
});

test('device source with one readable item does not lock and surfaces the bad id', async () => {
  const vk = generateVaultKey();
  const staleVk = generateVaultKey();
  setVaultKey(vk, 1, 'device');
  const good = await storedItem('good-item-000001', { text: 'ok' }, vk);
  const bad = await storedItem('bad-item-0000001', { text: 'stale' }, staleVk);
  servedItems = [good, bad];

  const safe = await listVaultItemsSafe<{ text: string }>(KIND);
  assert.deepEqual(safe.items, [{ id: good.id, value: { text: 'ok' } }]);
  assert.deepEqual(safe.unreadableIds, [bad.id]);
  assert.deepEqual(getVaultKey(), vk, 'partial success keeps the device session unlocked');
  assert.equal(getVaultKeySource(), 'device');
});
