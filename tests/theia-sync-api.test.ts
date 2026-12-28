// Encrypted Theia session API (docs/theia.md §10, docs/e2ee.md).
//
// Server tests require the local test server on port 8788: `npm run dev:test`.
// The roundtrip decrypts in the test process with the vault key, proving the
// API stores and returns only opaque client-encrypted blobs.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { THEIA_SYNC_MAX_PAYLOAD_CHARS } from '../shared/theia-sync.ts';
import {
  createVaultEnvelope,
  decryptVaultItem,
  encryptVaultItem,
  type VaultItemCiphertext,
} from '../shared/vault/primitives.ts';
import { BASE_URL, createSrpProof, resetDb, seedUserAndLogin } from './helpers/setup.ts';

const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PASSWORD = 'password123';
const THREAD_ID = 'th_33333333-3333-3333-3333-333333333333';

function headers(cookie: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Cookie: cookie };
}

async function enableVault(cookie: string): Promise<Uint8Array> {
  const { envelope, vk } = await createVaultEnvelope(PASSWORD, PHRASE);
  const proof = await createSrpProof(cookie, PASSWORD);
  assert.ok(proof);
  const res = await fetch(`${BASE_URL}/api/vault/keys`, {
    method: 'POST',
    headers: headers(cookie),
    body: JSON.stringify({ current_srp: proof, ...envelope }),
  });
  assert.equal(res.status, 201);
  return vk;
}

async function encryptRow(vk: Uint8Array, id: string, plaintext: string) {
  const encrypted = await encryptVaultItem(vk, id, new TextEncoder().encode(plaintext));
  return encrypted;
}

function putBody(encrypted: VaultItemCiphertext, vkVersion: number, baseUpdatedAt?: string) {
  return {
    item_key_wrapped: encrypted.item_key_wrapped,
    payload: encrypted.payload,
    vk_version: vkVersion,
    ...(baseUpdatedAt ? { base_updated_at: baseUpdatedAt } : {}),
  };
}

describe('Theia sessions API', () => {
  beforeEach(resetDb);

  it('requires authentication for every route → 401', async () => {
    const list = await fetch(`${BASE_URL}/api/theia/sessions`);
    assert.equal(list.status, 401);
    const single = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`);
    assert.equal(single.status, 401);
    const put = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(put.status, 401);
    const del = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}?vk_version=1`, { method: 'DELETE' });
    assert.equal(del.status, 401);
  });

  it('stores encrypted rows, lists them, returns opaque metadata and supports optimistic locks', async () => {
    const { cookie } = await seedUserAndLogin('sync1');
    const vk = await enableVault(cookie);
    const plaintext = JSON.stringify({ format: 1, id: THREAD_ID, title: 'Secret title', text: 'Secret message' });
    const encrypted = await encryptRow(vk, THREAD_ID, plaintext);

    const put = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 1)),
    });
    assert.equal(put.status, 200);
    const putData = (await put.json()) as { ok: boolean; updated_at: string };
    assert.equal(putData.ok, true);
    assert.ok(putData.updated_at);

    const list = await fetch(`${BASE_URL}/api/theia/sessions`, { headers: headers(cookie) });
    assert.equal(list.status, 200);
    const listData = (await list.json()) as {
      sessions: Array<{ id: string; item_key_wrapped: string; payload: string; vk_version: number }>;
    };
    assert.equal(listData.sessions.length, 1);
    const row = listData.sessions[0];
    assert.ok(row);
    assert.equal(row.id, THREAD_ID);
    assert.equal(row.vk_version, 1);
    assert.ok(!row.payload.includes('Secret'));
    const decrypted = await decryptVaultItem(vk, THREAD_ID, row.item_key_wrapped, row.payload);
    assert.equal(new TextDecoder().decode(decrypted), plaintext);

    const single = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, { headers: headers(cookie) });
    assert.equal(single.status, 200);
    const singleData = (await single.json()) as { session: { id: string } };
    assert.equal(singleData.session.id, THREAD_ID);

    const inventory = await fetch(`${BASE_URL}/api/theia/sessions?keys=1`, { headers: headers(cookie) });
    assert.equal(inventory.status, 200);
    const inventoryData = (await inventory.json()) as {
      sessions: Array<{ id: string; item_key_wrapped: string; vk_version: number; payload?: string }>;
    };
    assert.equal(inventoryData.sessions.length, 1);
    assert.equal(inventoryData.sessions[0]?.id, THREAD_ID);
    assert.equal(inventoryData.sessions[0]?.item_key_wrapped, encrypted.item_key_wrapped);
    assert.equal(inventoryData.sessions[0]?.vk_version, 1);
    assert.equal(inventoryData.sessions[0]?.payload, undefined, 'inventory omits ciphertext payloads');

    const missing = await fetch(`${BASE_URL}/api/theia/sessions/th_00000000-0000-0000-0000-000000000000`, {
      headers: headers(cookie),
    });
    assert.equal(missing.status, 404);

    // Stale base_updated_at conflicts; the response carries the server timestamp.
    const conflict = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 1, '2000-01-01T00:00:00.000Z')),
    });
    assert.equal(conflict.status, 409);
    const conflictData = (await conflict.json()) as { error: string; updated_at: string };
    assert.equal(conflictData.error, 'conflict');
    assert.equal(conflictData.updated_at, putData.updated_at);

    // Matching base_updated_at succeeds.
    const updated = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 1, putData.updated_at)),
    });
    assert.equal(updated.status, 200);

    // Stale vk_version is rejected.
    const stale = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 2)),
    });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'vault_key_changed');

    // Delete requires the current vk_version.
    const staleDel = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}?vk_version=2`, {
      method: 'DELETE',
      headers: headers(cookie),
    });
    assert.equal(staleDel.status, 409);
    const del = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}?vk_version=1`, {
      method: 'DELETE',
      headers: headers(cookie),
    });
    assert.equal(del.status, 200);
    const after = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, { headers: headers(cookie) });
    assert.equal(after.status, 404);
  });

  it('enforces ownership: other users cannot read, overwrite or delete a row', async () => {
    const owner = await seedUserAndLogin('syncOwner');
    const other = await seedUserAndLogin('syncOther');
    const vk = await enableVault(owner.cookie);
    const otherVk = await enableVault(other.cookie);
    const ownerRow = await encryptRow(vk, THREAD_ID, 'Owner plaintext');
    const otherRow = await encryptRow(otherVk, THREAD_ID, 'Other plaintext');

    const ownPut = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(owner.cookie),
      body: JSON.stringify(putBody(ownerRow, 1)),
    });
    assert.equal(ownPut.status, 200);

    const otherList = await fetch(`${BASE_URL}/api/theia/sessions`, { headers: headers(other.cookie) });
    const otherListData = (await otherList.json()) as { sessions: unknown[] };
    assert.equal(otherListData.sessions.length, 0);

    const otherGet = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, { headers: headers(other.cookie) });
    assert.equal(otherGet.status, 404);

    // Same thread id in another account is a separate row, not an overwrite.
    const otherPut = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(other.cookie),
      body: JSON.stringify(putBody(otherRow, 1)),
    });
    assert.equal(otherPut.status, 200);
    const ownerStill = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      headers: headers(owner.cookie),
    });
    assert.equal(ownerStill.status, 200);
    const ownerSession = ((await ownerStill.json()) as { session: { payload: string } }).session;
    const ownerDecrypted = await decryptVaultItem(vk, THREAD_ID, ownerRow.item_key_wrapped, ownerSession.payload);
    assert.equal(new TextDecoder().decode(ownerDecrypted), 'Owner plaintext');

    // Another account's delete targets only its own row.
    const otherDel = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}?vk_version=1`, {
      method: 'DELETE',
      headers: headers(other.cookie),
    });
    assert.equal(otherDel.status, 200);
    const ownerAfter = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      headers: headers(owner.cookie),
    });
    assert.equal(ownerAfter.status, 200);
  });

  it('rejects malformed ids, payloads and oversized envelopes', async () => {
    const { cookie } = await seedUserAndLogin('syncBad');
    const vk = await enableVault(cookie);
    const encrypted = await encryptRow(vk, THREAD_ID, 'plaintext');

    const badId = await fetch(`${BASE_URL}/api/theia/sessions/bad`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 1)),
    });
    assert.equal(badId.status, 400);

    const badKey = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({ item_key_wrapped: 'nope', payload: encrypted.payload, vk_version: 1 }),
    });
    assert.equal(badKey.status, 400);

    const badPayload = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        item_key_wrapped: encrypted.item_key_wrapped,
        payload: 'not-a-wrapped-payload',
        vk_version: 1,
      }),
    });
    assert.equal(badPayload.status, 400);

    const badVersion = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 0)),
    });
    assert.equal(badVersion.status, 400);

    const badBase = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({ ...putBody(encrypted, 1), base_updated_at: 'not-a-date' }),
    });
    assert.equal(badBase.status, 400);

    const oversizedPayload = `AAAAAAAAAAAAAAAA.${'A'.repeat(THEIA_SYNC_MAX_PAYLOAD_CHARS)}`;
    const oversized = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        item_key_wrapped: encrypted.item_key_wrapped,
        payload: oversizedPayload,
        vk_version: 1,
      }),
    });
    assert.equal(oversized.status, 413);

    // Just under the D1-safe row cap must actually persist in D1 intact.
    const ciphertextChars = Math.floor((THEIA_SYNC_MAX_PAYLOAD_CHARS - 17) / 4) * 4;
    const underCap = `AAAAAAAAAAAAAAAA.${'A'.repeat(ciphertextChars)}`;
    assert.ok(underCap.length <= THEIA_SYNC_MAX_PAYLOAD_CHARS);
    const accepted = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        item_key_wrapped: encrypted.item_key_wrapped,
        payload: underCap,
        vk_version: 1,
      }),
    });
    assert.equal(accepted.status, 200);
    const storedRow = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, { headers: headers(cookie) });
    assert.equal(storedRow.status, 200);
    const storedData = (await storedRow.json()) as { session: { payload: string } };
    assert.equal(storedData.session.payload.length, underCap.length);
    assert.equal(storedData.session.payload, underCap);
  });

  it('returns 404 before vault setup and 409 when the vk_version does not match', async () => {
    const { cookie } = await seedUserAndLogin('syncNoVault');
    const { vk } = await createVaultEnvelope(PASSWORD, PHRASE);
    const encrypted = await encryptRow(vk, THREAD_ID, 'plaintext');
    const noVault = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 1)),
    });
    assert.equal(noVault.status, 404);

    await enableVault(cookie);
    const stale = await fetch(`${BASE_URL}/api/theia/sessions/${THREAD_ID}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify(putBody(encrypted, 3)),
    });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error: string }).error, 'vault_key_changed');
  });
});
