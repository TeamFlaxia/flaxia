// QR device pairing API (docs/e2ee.md).
//
// This exercises the whole handshake over HTTP exactly as two real browsers
// would run it — joiner creates a pairing and polls, approver wraps VK under
// the ECDH secret — plus every way the exchange can be refused.
import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import {
  createVaultEnvelope,
  decryptVaultItem,
  encodeB64,
  encryptVaultItem,
  generateVaultKey,
  generateVaultSalt,
  rewrapItemKeyForVaultKey,
  rewrapVaultKeyForPassword,
  rewrapVaultKeyForRecovery,
} from '../shared/vault/primitives.ts';
import {
  buildPairingUri,
  generateEphemeralKeyPair,
  parsePairingUri,
  unwrapVaultKeyForPairing,
  wrapVaultKeyForPairing,
} from '../src/lib/vault/pairing.ts';
import { BASE_URL, createSrpProof, resetDb, seedUserAndLogin } from './helpers/setup.ts';

const PASSWORD = 'password123';
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

function headers(cookie: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Cookie: cookie };
}

async function enableVault(cookie: string, deviceId?: string): Promise<{ vk: Uint8Array }> {
  const { envelope, vk } = await createVaultEnvelope(PASSWORD, PHRASE);
  const proof = await createSrpProof(cookie, PASSWORD);
  assert.ok(proof, 'should be able to prove the current password');
  const res = await fetch(`${BASE_URL}/api/vault/keys`, {
    method: 'POST',
    headers: headers(cookie),
    body: JSON.stringify({
      current_srp: proof,
      ...envelope,
      ...(deviceId ? { device_id: deviceId, device_label: 'Current test device' } : {}),
    }),
  });
  assert.equal(res.status, 201);
  return { vk };
}

interface CreateBody {
  label?: unknown;
  peer_pub?: unknown;
  ttl_seconds?: unknown;
}

function createPairing(cookie: string, body: CreateBody): Promise<Response> {
  return fetch(`${BASE_URL}/api/vault/devices`, {
    method: 'POST',
    headers: headers(cookie),
    body: JSON.stringify(body),
  });
}

function getPairing(cookie: string, id: string): Promise<Response> {
  return fetch(`${BASE_URL}/api/vault/devices/${id}`, { headers: headers(cookie) });
}

function approve(cookie: string, id: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/api/vault/devices/${id}/approve`, {
    method: 'POST',
    headers: headers(cookie),
    body: JSON.stringify(body),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('POST /api/vault/devices/self — first password unlock registers this device', () => {
  beforeEach(resetDb);

  it('refuses before the vault exists → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const res = await fetch(`${BASE_URL}/api/vault/devices/self`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ id: `self_${'a'.repeat(20)}`, label: 'Chrome on Linux' }),
    });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error?: string }).error, 'vault_not_enabled');
  });

  it('is idempotent and validates the device id and label', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie); // no device self-registration on POST /keys here
    const id = `self_${'b'.repeat(20)}`;

    for (const body of [
      { id: 'short', label: 'Chrome' },
      { id, label: '' },
      { id, label: 'x'.repeat(41) },
    ]) {
      const invalid = await fetch(`${BASE_URL}/api/vault/devices/self`, {
        method: 'POST',
        headers: headers(cookie),
        body: JSON.stringify(body),
      });
      assert.equal(invalid.status, 400, JSON.stringify(body));
    }

    const registered = await fetch(`${BASE_URL}/api/vault/devices/self`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ id, label: 'Chrome on Linux' }),
    });
    assert.equal(registered.status, 201);
    assert.deepEqual(await registered.json(), { ok: true, id });

    const again = await fetch(`${BASE_URL}/api/vault/devices/self`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ id, label: 'Chrome on Linux' }),
    });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { ok: true, id });

    const list = (await (await fetch(`${BASE_URL}/api/vault/devices`, { headers: headers(cookie) })).json()) as {
      devices: Array<{ id: string; state: string }>;
    };
    assert.equal(list.devices.filter((device) => device.id === id && device.state === 'active').length, 1);
  });
});

describe('POST /api/vault/devices — joiner starts pairing', () => {
  beforeEach(resetDb);

  it('refuses to add a device to a vault that does not exist → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const joiner = generateEphemeralKeyPair();
    const res = await createPairing(cookie, { label: 'Second laptop', peer_pub: encodeB64(joiner.publicKey) });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error?: string }).error, 'vault_not_enabled');
  });

  it('rejects malformed public keys and labels → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const pub = encodeB64(joiner.publicKey);

    for (const body of [
      { label: 'ok', peer_pub: 'not-base64!!' },
      { label: 'ok', peer_pub: encodeB64(new Uint8Array(16)) },
      { label: '', peer_pub: pub },
      { label: 'x'.repeat(41), peer_pub: pub },
      { peer_pub: pub },
    ]) {
      const res = await createPairing(cookie, body);
      assert.equal(res.status, 400, `should reject ${JSON.stringify(body).slice(0, 60)}`);
    }
  });

  it('issues an id, an expiry, and a scannable QR payload → 201', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();

    const res = await createPairing(cookie, { label: 'Phone', peer_pub: encodeB64(joiner.publicKey) });
    assert.equal(res.status, 201);
    const data = (await res.json()) as { id: string; expires_at: string };

    // The QR the joiner displays carries only id + public key, and both parse.
    const uri = buildPairingUri(data.id, joiner.publicKey);
    const parsed = parsePairingUri(uri);
    assert.ok(parsed);
    assert.equal(parsed.pairingId, data.id);

    const drift = Date.parse(data.expires_at) - Date.now();
    assert.ok(drift > 9 * 60_000 && drift < 11 * 60_000, `default TTL should be ~10 minutes, got ${drift}ms`);
  });

  it('clamps ttl_seconds into the 1–600s window → 201', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie);
    const pub = encodeB64(generateEphemeralKeyPair().publicKey);
    const cases: Array<[unknown, number]> = [
      [0, 1], // clamped up — a 0s QR would be dead on arrival
      [-30, 1], // negative → floor
      [2.9, 2], // floored to 2s; inside the window, so only the floor applies
      [1e6, 600], // clamped down — an unclamped row would outlive revocation logic
      ['abc', 600], // non-number → default (a direct Math.floor would yield NaN)
      [null, 600],
    ];
    for (const [ttl, expected] of cases) {
      const res = await createPairing(cookie, { label: 'T', peer_pub: pub, ttl_seconds: ttl });
      assert.equal(res.status, 201, `ttl_seconds=${String(ttl)}`);
      const { expires_at } = (await res.json()) as { expires_at: string };
      const drift = Date.parse(expires_at) - Date.now();
      assert.ok(
        Math.abs(drift - expected * 1000) < 750,
        `ttl_seconds=${String(ttl)} → ${drift}ms, expected ~${expected * 1000}ms`,
      );
    }
  });

  it('caps active devices at 10 → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie); // no self-registration, so we start at 0 active
    // The server cannot interpret the blob, only its shape — enough to approve.
    const wellFormedDummy = `${encodeB64(new Uint8Array(12))}.${encodeB64(new Uint8Array(32))}`;

    for (let i = 0; i < 10; i++) {
      const joiner = generateEphemeralKeyPair();
      const created = await createPairing(cookie, { label: `Device ${i}`, peer_pub: encodeB64(joiner.publicKey) });
      assert.equal(created.status, 201, `pairing ${i} must fit under the cap`);
      const { id } = (await created.json()) as { id: string };
      const approver = generateEphemeralKeyPair();
      const approved = await approve(cookie, id, {
        peer_pub: encodeB64(joiner.publicKey),
        approved_pub: encodeB64(approver.publicKey),
        wrapped_vk: wellFormedDummy,
        vk_version: 1,
      });
      assert.equal(approved.status, 200, `approval ${i} must count towards the cap`);
    }

    const overflow = await createPairing(cookie, {
      label: 'One too many',
      peer_pub: encodeB64(generateEphemeralKeyPair().publicKey),
    });
    assert.equal(overflow.status, 409, 'the 11th active device must be refused');
    assert.equal(((await overflow.json()) as { error?: string }).error, 'Device limit reached');
  });
});

describe('POST /api/vault/devices/:id/approve — approver hands over VK', () => {
  beforeEach(resetDb);

  it('carries VK from an existing device to a new one', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);

    // Joiner side: ephemeral key, shows the QR.
    const joiner = generateEphemeralKeyPair();
    const created = await createPairing(cookie, { label: 'Second laptop', peer_pub: encodeB64(joiner.publicKey) });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };

    const pending = (await (await getPairing(cookie, id)).json()) as { state: string; expires_at: string };
    assert.equal(pending.state, 'pending');
    assert.ok(!('wrapped_vk' in pending) || !pending.wrapped_vk, 'a pending row hands over nothing');

    // Approver side: scans the QR, wraps VK under the shared secret.
    const approver = generateEphemeralKeyPair();
    const wrapped = await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id);
    const approved = await approve(cookie, id, {
      peer_pub: encodeB64(joiner.publicKey),
      approved_pub: encodeB64(approver.publicKey),
      wrapped_vk: wrapped,
      vk_version: 1,
    });
    assert.equal(approved.status, 200);

    // Joiner polls, then opens the envelope with its own ephemeral secret.
    const done = (await (await getPairing(cookie, id)).json()) as {
      state: string;
      approved_pub: string;
      wrapped_vk: string;
    };
    assert.equal(done.state, 'active');
    const recovered = await unwrapVaultKeyForPairing(
      done.wrapped_vk,
      joiner.secretKey,
      Uint8Array.from(Buffer.from(done.approved_pub, 'base64')),
      id,
    );
    assert.deepEqual(recovered, vk, 'the new device must end up with the same vault key');

    // ...and the QR itself still parses back to what the joiner published.
    const reparsed = parsePairingUri(buildPairingUri(id, joiner.publicKey));
    assert.ok(reparsed && reparsed.pairingId === id);
  });

  it('rejects a stale vk_version without activating the pairing → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'Stale approver', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as { id: string };
    const approver = generateEphemeralKeyPair();
    const wrapped_vk = await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id);
    const base = {
      peer_pub: encodeB64(joiner.publicKey),
      approved_pub: encodeB64(approver.publicKey),
      wrapped_vk,
    };

    // Missing or non-positive versions are shape errors, not stale conflicts.
    for (const vk_version of [undefined, 0, -1, 1.5, '1']) {
      const res = await approve(cookie, id, { ...base, ...(vk_version === undefined ? {} : { vk_version }) });
      assert.equal(res.status, 400, `vk_version=${String(vk_version)}`);
    }

    // The session holds VK v1, but the server already expects another version.
    const stale = await approve(cookie, id, { ...base, vk_version: 2 });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { error?: string }).error, 'pairing_stale_key');
    const pending = (await (await getPairing(cookie, id)).json()) as { state: string };
    assert.equal(pending.state, 'pending', 'refusing a stale key must not activate the pairing');

    // The correct version still succeeds afterwards.
    const fresh = await approve(cookie, id, { ...base, vk_version: 1 });
    assert.equal(fresh.status, 200);
  });

  it('cannot be replayed → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'A', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as {
      id: string;
    };

    const approver = generateEphemeralKeyPair();
    const body = {
      peer_pub: encodeB64(joiner.publicKey),
      approved_pub: encodeB64(approver.publicKey),
      wrapped_vk: await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id),
      vk_version: 1,
    };
    assert.equal((await approve(cookie, id, body)).status, 200);

    // Approving again would overwrite the joiner's copy with a key it cannot open.
    const second = await approve(cookie, id, body);
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error?: string }).error, 'pairing_already_used');
  });

  it('refuses unknown pairings and malformed envelopes → 404/400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);

    const stranger = generateEphemeralKeyPair();
    // Well-formed blob on an id nobody created: the shape check passes, the
    // lookup must then fail (handlers validate before touching the database).
    const wellFormedDummy = `${encodeB64(new Uint8Array(12))}.${encodeB64(new Uint8Array(32))}`;
    const unknown = await approve(cookie, 'fffffffffffffffffffff', {
      peer_pub: encodeB64(stranger.publicKey),
      approved_pub: encodeB64(stranger.publicKey),
      wrapped_vk: wellFormedDummy,
      vk_version: 1,
    });
    assert.equal(unknown.status, 404);

    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'B', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as {
      id: string;
    };
    assert.equal(
      (
        await approve(cookie, id, {
          peer_pub: encodeB64(joiner.publicKey),
          approved_pub: 'nope',
          wrapped_vk: 'x.y',
          vk_version: 1,
        })
      ).status,
      400,
    );

    const wrongPeer = await approve(cookie, id, {
      peer_pub: encodeB64(generateEphemeralKeyPair().publicKey),
      approved_pub: encodeB64(generateEphemeralKeyPair().publicKey),
      wrapped_vk: wellFormedDummy,
      vk_version: 1,
    });
    assert.equal(wrongPeer.status, 403, 'a session alone must not approve a QR without its peer key');

    const approver = generateEphemeralKeyPair();
    const blob = await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id);
    assert.equal(
      (
        await approve(cookie, id, {
          peer_pub: encodeB64(joiner.publicKey),
          approved_pub: encodeB64(approver.publicKey),
          wrapped_vk: `${blob}.extra`,
          vk_version: 1,
        })
      ).status,
      400,
      'blob must be exactly base64(iv).base64(ct)',
    );
  });

  it('an expired QR stops working → 410', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();

    const created = await createPairing(cookie, {
      label: 'Abandoned',
      peer_pub: encodeB64(joiner.publicKey),
      ttl_seconds: 1,
    });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };

    await sleep(1300);

    const polled = (await (await getPairing(cookie, id)).json()) as { state: string };
    assert.equal(polled.state, 'expired', 'the joiner must learn its QR died');

    const approver = generateEphemeralKeyPair();
    const res = await approve(cookie, id, {
      peer_pub: encodeB64(joiner.publicKey),
      approved_pub: encodeB64(approver.publicKey),
      wrapped_vk: await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id),
      vk_version: 1,
    });
    assert.equal(res.status, 410, 'a stale QR must not be approvable');
    assert.equal(((await res.json()) as { error?: string }).error, 'pairing_expired');
  });
});

describe('device management', () => {
  beforeEach(resetDb);

  it('requires proof and VK rotation to revoke an active device', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { vk } = await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'Old phone', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as {
      id: string;
    };

    const listBefore = (await (await fetch(`${BASE_URL}/api/vault/devices`, { headers: headers(cookie) })).json()) as {
      devices: Array<{ id: string; state: string; label: string }>;
    };
    assert.equal(listBefore.devices.length, 1);
    assert.equal(listBefore.devices[0].state, 'pending');
    assert.equal(listBefore.devices[0].label, 'Old phone');
    assert.ok(!('wrapped_vk' in listBefore.devices[0]), 'the list must not carry handoff blobs');

    const approver = generateEphemeralKeyPair();
    assert.equal(
      (
        await approve(cookie, id, {
          peer_pub: encodeB64(joiner.publicKey),
          approved_pub: encodeB64(approver.publicKey),
          wrapped_vk: await wrapVaultKeyForPairing(vk, approver.secretKey, joiner.publicKey, id),
          vk_version: 1,
        })
      ).status,
      200,
    );

    const listAfter = (await (await fetch(`${BASE_URL}/api/vault/devices`, { headers: headers(cookie) })).json()) as {
      devices: Array<{ state: string; last_seen_at: string | null }>;
    };
    assert.equal(listAfter.devices[0].state, 'active');
    assert.ok(listAfter.devices[0].last_seen_at, 'approval records when the device was added');

    const removed = await fetch(`${BASE_URL}/api/vault/devices/${id}`, {
      method: 'DELETE',
      headers: headers(cookie),
    });
    assert.equal(removed.status, 403);
    assert.equal((await getPairing(cookie, id)).status, 200, 'active device must survive session-only DELETE');
    assert.equal(
      (await fetch(`${BASE_URL}/api/vault/devices/${id}`, { method: 'DELETE', headers: headers(cookie) })).status,
      403,
      'repeat removal attempts must not revoke an active device',
    );
  });

  it('allows a joiner to cancel only its pending pairing', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'Cancelled QR', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as { id: string };
    assert.equal(
      (await fetch(`${BASE_URL}/api/vault/devices/${id}`, { method: 'DELETE', headers: headers(cookie) })).status,
      200,
    );
    assert.equal((await getPairing(cookie, id)).status, 404);
  });

  it('keeps devices scoped to their owner → 404', async () => {
    const { cookie } = await seedUserAndLogin('1');
    await enableVault(cookie);
    const joiner = generateEphemeralKeyPair();
    const { id } = (await (
      await createPairing(cookie, { label: 'Mine', peer_pub: encodeB64(joiner.publicKey) })
    ).json()) as {
      id: string;
    };

    const other = await seedUserAndLogin('2');
    assert.equal((await getPairing(other.cookie, id)).status, 404);
    assert.equal(
      (
        await fetch(`${BASE_URL}/api/vault/devices/${id}`, {
          method: 'DELETE',
          headers: headers(other.cookie),
        })
      ).status,
      404,
    );
  });
});

describe('POST /api/vault/keys/revoke-device', () => {
  beforeEach(resetDb);

  it('rotates VK and re-wraps item keys instead of only deleting the row', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const currentDeviceId = encodeB64(crypto.getRandomValues(new Uint8Array(16)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const { vk } = await enableVault(cookie, currentDeviceId);
    const joiner = generateEphemeralKeyPair();
    const created = await createPairing(cookie, { label: 'Revoked laptop', peer_pub: encodeB64(joiner.publicKey) });
    const { id } = (await created.json()) as { id: string };

    const itemId = 'review_item_abc123';
    const item = await encryptVaultItem(vk, itemId, new TextEncoder().encode('secret'));
    const seeded = await fetch(`${BASE_URL}/api/test/vault-item`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ item_id: itemId, item_key_wrapped: item.item_key_wrapped, payload: item.payload }),
    });
    assert.equal(seeded.status, 201);

    const oldKeys = (await (await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })).json()) as {
      vk_version: number;
      recovery_salt: string;
      kdf_params: unknown;
      recovery_blob: string;
    };
    const newVk = generateVaultKey();
    const rewrapped = await rewrapItemKeyForVaultKey(vk, newVk, itemId, item.item_key_wrapped);
    const salt = generateVaultSalt();
    const wrapped = await rewrapVaultKeyForPassword(newVk, PASSWORD, salt, {
      alg: 'PBKDF2-SHA256',
      iterations: 600_000,
    });
    const recovery = await rewrapVaultKeyForRecovery(newVk, PHRASE, Buffer.from(oldKeys.recovery_salt, 'base64'), {
      alg: 'PBKDF2-SHA256',
      iterations: 600_000,
    });
    const staleVk = generateVaultKey();
    const staleSalt = generateVaultSalt();
    const staleWrapped = await rewrapVaultKeyForPassword(staleVk, PASSWORD, staleSalt, {
      alg: 'PBKDF2-SHA256',
      iterations: 600_000,
    });
    const staleRecovery = await rewrapVaultKeyForRecovery(
      staleVk,
      PHRASE,
      Buffer.from(oldKeys.recovery_salt, 'base64'),
      { alg: 'PBKDF2-SHA256', iterations: 600_000 },
    );
    const staleRewrapped = await rewrapItemKeyForVaultKey(vk, staleVk, itemId, item.item_key_wrapped);
    const requestBody = {
      current_srp: await createSrpProof(cookie, PASSWORD),
      device_id: id,
      current_device_id: currentDeviceId,
      vk_version: oldKeys.vk_version,
      salt: encodeB64(salt),
      recovery_salt: oldKeys.recovery_salt,
      kdf_params: oldKeys.kdf_params,
      wrapped_vk: wrapped,
      recovery_blob: recovery,
      theia_session_keys: [],
    };
    const incomplete = await fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ ...requestBody, item_keys: [] }),
    });
    assert.equal(incomplete.status, 409, 'the server must reject a rotation that omits an existing item key');
    const unchanged = (await (await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })).json()) as {
      vk_version: number;
    };
    assert.equal(unchanged.vk_version, oldKeys.vk_version, 'an incomplete rotation must not advance the envelope');
    assert.equal((await getPairing(cookie, id)).status, 200, 'an incomplete rotation must not revoke the device');

    const malformedInventory = await fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ ...requestBody, item_keys: [null] }),
    });
    assert.equal(malformedInventory.status, 400, 'malformed item-key entries must be rejected without throwing');

    const changedInventoryProof = await createSrpProof(cookie, PASSWORD);
    assert.ok(changedInventoryProof);
    const changedInventory = await fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({
        ...requestBody,
        current_srp: changedInventoryProof,
        item_keys: [
          {
            item_id: itemId,
            item_key_wrapped: rewrapped,
            // The client read this wrap before another device changed the row.
            item_key_wrapped_before: staleRewrapped,
          },
        ],
      }),
    });
    assert.equal(changedInventory.status, 409, 'a changed item-key snapshot must reject the full rotation');
    const unchangedAfterConflict = (await (
      await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })
    ).json()) as {
      vk_version: number;
    };
    assert.equal(
      unchangedAfterConflict.vk_version,
      oldKeys.vk_version,
      'a stale item-key snapshot must not update the vault envelope',
    );
    assert.equal((await getPairing(cookie, id)).status, 200, 'a stale item-key snapshot must not revoke the device');

    const res = await fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({
        ...requestBody,
        current_srp: await createSrpProof(cookie, PASSWORD),
        item_keys: [
          {
            item_id: itemId,
            item_key_wrapped: rewrapped,
            item_key_wrapped_before: item.item_key_wrapped,
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { vk_version: number }).vk_version, oldKeys.vk_version + 1);

    const after = (await (await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })).json()) as {
      vk_version: number;
    };
    assert.equal(after.vk_version, oldKeys.vk_version + 1, 'the envelope version must advance');
    assert.equal((await getPairing(cookie, id)).status, 404, 'the revoked device row must disappear');
    const body = await decryptVaultItem(newVk, itemId, rewrapped, item.payload);
    assert.equal(new TextDecoder().decode(body), 'secret', 'the item key must move to the new VK');

    const staleProof = await createSrpProof(cookie, PASSWORD);
    assert.ok(staleProof);
    const staleRes = await fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({
        current_srp: staleProof,
        device_id: id,
        current_device_id: currentDeviceId,
        vk_version: oldKeys.vk_version,
        salt: encodeB64(staleSalt),
        recovery_salt: oldKeys.recovery_salt,
        kdf_params: oldKeys.kdf_params,
        wrapped_vk: staleWrapped,
        recovery_blob: staleRecovery,
        item_keys: [
          {
            item_id: itemId,
            item_key_wrapped: staleRewrapped,
            item_key_wrapped_before: item.item_key_wrapped,
          },
        ],
        theia_session_keys: [],
      }),
    });
    assert.equal(staleRes.status, 409, 'a stale rotation must report a version conflict');

    const afterConflict = (await (await fetch(`${BASE_URL}/api/vault/items`, { headers: headers(cookie) })).json()) as {
      items: Array<{ id: string; item_key_wrapped: string; vk_version: number }>;
    };
    assert.deepEqual(
      afterConflict.items.map(({ id: storedId, item_key_wrapped, vk_version }) => ({
        id: storedId,
        item_key_wrapped,
        vk_version,
      })),
      [{ id: itemId, item_key_wrapped: rewrapped, vk_version: oldKeys.vk_version + 1 }],
      'a rejected stale rotation must leave every item key at the committed version',
    );
    const stillReadable = await decryptVaultItem(newVk, itemId, afterConflict.items[0].item_key_wrapped, item.payload);
    assert.equal(new TextDecoder().decode(stillReadable), 'secret');
  });

  it('requires the complete Theia session inventory and rewraps rows atomically', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const currentDeviceId = encodeB64(crypto.getRandomValues(new Uint8Array(16)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const { vk } = await enableVault(cookie, currentDeviceId);
    const joiner = generateEphemeralKeyPair();
    const created = await createPairing(cookie, { label: 'Revoked laptop', peer_pub: encodeB64(joiner.publicKey) });
    const { id } = (await created.json()) as { id: string };
    const threadId = 'th_66666666-6666-6666-6666-666666666666';
    const threadPlaintext = 'Secret Theia thread';
    const thread = await encryptVaultItem(vk, threadId, new TextEncoder().encode(threadPlaintext));
    const putSession = await fetch(`${BASE_URL}/api/theia/sessions/${threadId}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        item_key_wrapped: thread.item_key_wrapped,
        payload: thread.payload,
        vk_version: 1,
      }),
    });
    assert.equal(putSession.status, 200);

    const oldKeys = (await (await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })).json()) as {
      vk_version: number;
      recovery_salt: string;
      kdf_params: unknown;
      recovery_blob: string;
    };
    const newVk = generateVaultKey();
    const newWrap = await rewrapItemKeyForVaultKey(vk, newVk, threadId, thread.item_key_wrapped);
    const salt = generateVaultSalt();
    const wrapped = await rewrapVaultKeyForPassword(newVk, PASSWORD, salt, {
      alg: 'PBKDF2-SHA256',
      iterations: 600_000,
    });
    const recovery = await rewrapVaultKeyForRecovery(newVk, PHRASE, Buffer.from(oldKeys.recovery_salt, 'base64'), {
      alg: 'PBKDF2-SHA256',
      iterations: 600_000,
    });
    const base = {
      device_id: id,
      current_device_id: currentDeviceId,
      vk_version: oldKeys.vk_version,
      salt: encodeB64(salt),
      recovery_salt: oldKeys.recovery_salt,
      kdf_params: oldKeys.kdf_params,
      wrapped_vk: wrapped,
      recovery_blob: recovery,
      item_keys: [],
    };
    const revoke = async (theiaKeys: unknown, include = true) => {
      const body: Record<string, unknown> = {
        current_srp: await createSrpProof(cookie, PASSWORD),
        ...base,
      };
      if (include) body.theia_session_keys = theiaKeys;
      return fetch(`${BASE_URL}/api/vault/keys/revoke-device`, {
        method: 'POST',
        headers: headers(cookie),
        body: JSON.stringify(body),
      });
    };
    const sessionRows = async () =>
      (await (await fetch(`${BASE_URL}/api/theia/sessions?keys=1`, { headers: headers(cookie) })).json()) as {
        sessions: Array<{ id: string; item_key_wrapped: string; vk_version: number }>;
      };
    const assertUnchanged = async (label: string) => {
      const keys = (await (await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) })).json()) as {
        vk_version: number;
      };
      assert.equal(keys.vk_version, oldKeys.vk_version, `${label}: envelope must not advance`);
      assert.equal((await getPairing(cookie, id)).status, 200, `${label}: device must not be revoked`);
      assert.deepEqual(
        (await sessionRows()).sessions.map((row) => [row.id, row.item_key_wrapped, row.vk_version]),
        [[threadId, thread.item_key_wrapped, 1]],
        `${label}: Theia session row must stay untouched`,
      );
    };

    assert.equal((await revoke(undefined, false)).status, 400);
    await assertUnchanged('missing inventory');
    assert.equal((await revoke([])).status, 409);
    await assertUnchanged('incomplete inventory');
    assert.equal((await revoke([null])).status, 400);
    await assertUnchanged('malformed inventory');
    const wrongBefore = await rewrapItemKeyForVaultKey(vk, newVk, threadId, thread.item_key_wrapped);
    assert.equal(
      (
        await revoke([
          { id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: thread.item_key_wrapped },
          { id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: wrongBefore },
        ])
      ).status,
      400,
      'duplicate session ids must be rejected',
    );
    await assertUnchanged('duplicate inventory');
    const staleBefore = await rewrapItemKeyForVaultKey(
      vk,
      newVk,
      threadId,
      (await encryptVaultItem(vk, threadId, new TextEncoder().encode('other'))).item_key_wrapped,
    );
    assert.equal(
      (await revoke([{ id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: staleBefore }])).status,
      409,
      'a stale previous wrap must reject the full rotation',
    );
    await assertUnchanged('stale inventory');

    const res = await revoke([
      { id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: thread.item_key_wrapped },
    ]);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { vk_version: number }).vk_version, oldKeys.vk_version + 1);
    assert.equal((await getPairing(cookie, id)).status, 404, 'the revoked device row must disappear');
    const after = (await sessionRows()).sessions;
    assert.deepEqual(
      after.map((row) => [row.id, row.item_key_wrapped, row.vk_version]),
      [[threadId, newWrap, oldKeys.vk_version + 1]],
      'Theia session wrap and version must advance with the envelope',
    );
    const full = (await (
      await fetch(`${BASE_URL}/api/theia/sessions/${threadId}`, { headers: headers(cookie) })
    ).json()) as { session: { payload: string } };
    const decrypted = await decryptVaultItem(newVk, threadId, newWrap, full.session.payload);
    assert.equal(new TextDecoder().decode(decrypted), threadPlaintext);
  });
});

describe('POST /api/vault/keys — the enabling device registers itself', () => {
  beforeEach(resetDb);

  /** Same id shape device.ts produces: 16 random bytes, base64url, 22 chars. */
  function localDeviceId(): string {
    return encodeB64(crypto.getRandomValues(new Uint8Array(16)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  async function enableAs(cookie: string, extra: Record<string, unknown>): Promise<Response> {
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, PASSWORD);
    assert.ok(proof, 'should be able to prove the current password');
    return fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ current_srp: proof, ...envelope, ...extra }),
    });
  }

  it('creates an active row under the client-chosen id → 201', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const deviceId = localDeviceId();
    const res = await enableAs(cookie, { device_id: deviceId, device_label: 'Chrome on Linux' });
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { device_id?: string }).device_id, deviceId);

    const list = await fetch(`${BASE_URL}/api/vault/devices`, { headers: headers(cookie) });
    const { devices } = (await list.json()) as { devices: Array<{ id: string; label: string; state: string }> };
    assert.equal(devices.length, 1, 'the enabling device must be revocable later (threat T4)');
    assert.equal(devices[0].id, deviceId, 'local record and server row must share one id');
    assert.equal(devices[0].state, 'active');
    assert.equal(devices[0].label, 'Chrome on Linux');
  });

  it('rejects a malformed device id before writing anything → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const res = await enableAs(cookie, { device_id: 'not base64url!!', device_label: 'x' });
    assert.equal(res.status, 400);

    const keys = await fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) });
    assert.equal(((await keys.json()) as { enabled?: boolean }).enabled, false, 'no half-enabled vault');
  });

  it('rejects a missing label when an id is supplied → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const res = await enableAs(cookie, { device_id: localDeviceId() });
    assert.equal(res.status, 400);
  });

  it('still enables when no device fields are sent (older clients) → 201', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const res = await enableAs(cookie, {});
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { device_id?: string | null }).device_id, null);
  });

  it('does not register a device when the vault already exists → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const firstId = localDeviceId();
    assert.equal((await enableAs(cookie, { device_id: firstId, device_label: 'First' })).status, 201);

    // A second enable — possibly another machine — must fail AND leave no
    // trace: the statements batch is never built after the 409, so the
    // rejected device stays unregistered (nothing to revoke, nothing rogue).
    const secondId = localDeviceId();
    const second = await enableAs(cookie, { device_id: secondId, device_label: 'Second' });
    assert.equal(second.status, 409);

    const list = await fetch(`${BASE_URL}/api/vault/devices`, { headers: headers(cookie) });
    const { devices } = (await list.json()) as { devices: Array<{ id: string }> };
    assert.deepEqual(
      devices.map((device) => device.id),
      [firstId],
      'the rejected request must not insert its device row',
    );
  });
});
