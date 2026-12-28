// Vault key storage API (docs/e2ee.md).
//
// The invariant under test: the server stores wrapped blobs, and no password
// change can strand one. Every path that would leave `wrapped_vk` derived from
// a password the user no longer has must fail before it writes.
import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import {
  createVaultEnvelope,
  DEFAULT_VAULT_KDF_PARAMS,
  decryptVaultItem,
  encodeB64,
  encryptVaultItem,
  generateVaultSalt,
  rewrapItemKeyForVaultKey,
  rewrapVaultKeyForPassword,
  unlockVaultWithPassword,
} from '../shared/vault/primitives.ts';
import { BASE_URL, createSrpProof, loginUser, resetDb, seedUserAndLogin, srpVerifierPayload } from './helpers/setup.ts';

const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PASSWORD = 'password123';
const NEW_PASSWORD = 'brandnewpass1';

function headers(cookie: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Cookie: cookie };
}

function getKeys(cookie: string): Promise<Response> {
  return fetch(`${BASE_URL}/api/vault/keys`, { headers: headers(cookie) });
}

async function enableVault(
  cookie: string,
  password: string,
): Promise<{ res: Response; vk: Uint8Array; envelope: Awaited<ReturnType<typeof createVaultEnvelope>>['envelope'] }> {
  const { envelope, vk } = await createVaultEnvelope(password, PHRASE);
  const proof = await createSrpProof(cookie, password);
  assert.ok(proof, 'should be able to prove the current password');
  const res = await fetch(`${BASE_URL}/api/vault/keys`, {
    method: 'POST',
    headers: headers(cookie),
    body: JSON.stringify({ current_srp: proof, ...envelope }),
  });
  return { res, vk, envelope };
}

async function changePassword(
  cookie: string,
  proofPassword: string,
  newPassword: string,
  vaultFields?: { salt: string; kdf_params: unknown; wrapped_vk: string; vk_version?: unknown },
): Promise<Response> {
  const proof = await createSrpProof(cookie, proofPassword);
  assert.ok(proof, 'should be able to prove the current password');
  return fetch(`${BASE_URL}/api/users/me/password`, {
    method: 'PATCH',
    headers: headers(cookie),
    body: JSON.stringify({
      ...(await srpVerifierPayload(newPassword)),
      current_srp: proof,
      ...(vaultFields ? { vault_kek: { vk_version: 1, ...vaultFields } } : {}),
    }),
  });
}

describe('GET /api/vault/keys', () => {
  beforeEach(resetDb);

  it('rejects unauthenticated requests → 401', async () => {
    const res = await fetch(`${BASE_URL}/api/vault/keys`);
    assert.equal(res.status, 401);
  });

  it('reports enabled: false before the vault exists → 200', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const res = await getKeys(cookie);
    assert.equal(res.status, 200);
    const data = (await res.json()) as { enabled: boolean };
    assert.equal(data.enabled, false);
  });
});

describe('POST /api/vault/keys', () => {
  beforeEach(resetDb);

  it('rejects an envelope without a password proof → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const res = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify(envelope),
    });
    assert.equal(res.status, 400);
  });

  it('rejects a wrong-password proof → 401', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, 'wrongpassword');
    assert.ok(proof);
    const res = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ current_srp: proof, ...envelope }),
    });
    assert.equal(res.status, 401);
  });

  it('rejects malformed key material → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, PASSWORD);
    const res = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ current_srp: proof, ...envelope, wrapped_vk: 'not-a-wrapped-key' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects a cheap KDF → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, PASSWORD);
    const res = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({
        current_srp: proof,
        ...envelope,
        kdf_params: { alg: 'PBKDF2-SHA256', iterations: 1000 },
      }),
    });
    assert.equal(res.status, 400);
  });

  it('stores an envelope and returns it on read → 201', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope, vk } = await createVaultEnvelope(PASSWORD, PHRASE);

    const created = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ current_srp: await createSrpProof(cookie, PASSWORD), ...envelope }),
    });
    assert.equal(created.status, 201);

    const read = (await (await getKeys(cookie)).json()) as {
      enabled: boolean;
      salt: string;
      recovery_salt: string;
      kdf_params: unknown;
      wrapped_vk: string;
      recovery_blob: string;
      vk_version: number;
    };
    assert.equal(read.enabled, true);
    assert.equal(read.salt, envelope.salt);
    assert.equal(read.recovery_blob, envelope.recovery_blob);
    assert.equal(read.vk_version, 1);

    // The bytes round-trip unchanged, so the client can still open its own vault.
    const reopened = await unlockVaultWithPassword(PASSWORD, read as never);
    assert.deepEqual(reopened, vk);
  });

  it('refuses to overwrite an existing vault → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    assert.equal((await enableVault(cookie, PASSWORD)).res.status, 201);
    const second = await enableVault(cookie, PASSWORD);
    assert.equal(second.res.status, 409);
  });
});

describe('PUT /api/vault/keys — envelope rotation', () => {
  beforeEach(resetDb);

  it('bumps vk_version and refuses a stale client → 409', async () => {
    const { cookie } = await seedUserAndLogin('1');
    assert.equal((await enableVault(cookie, PASSWORD)).res.status, 201);

    const fresh = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, PASSWORD);
    const stale = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        current_srp: proof,
        ...fresh.envelope,
        vk_version: 99,
        theia_session_keys: [],
      }),
    });
    assert.equal(stale.status, 409);

    const current = (await (await getKeys(cookie)).json()) as { vk_version: number };
    const updated = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        current_srp: await createSrpProof(cookie, PASSWORD),
        ...fresh.envelope,
        vk_version: current.vk_version,
        theia_session_keys: [],
      }),
    });
    assert.equal(updated.status, 200);

    const after = (await (await getKeys(cookie)).json()) as { vk_version: number };
    assert.equal(after.vk_version, current.vk_version + 1);
  });

  it('requires the complete Theia session inventory and rewraps it atomically', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const enabled = await enableVault(cookie, PASSWORD);
    assert.equal(enabled.res.status, 201);
    const threadId = 'th_55555555-5555-5555-5555-555555555555';
    const threadPlaintext = 'Rotate my Theia thread';
    const encrypted = await encryptVaultItem(enabled.vk, threadId, new TextEncoder().encode(threadPlaintext));
    const seeded = await fetch(`${BASE_URL}/api/theia/sessions/${threadId}`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        item_key_wrapped: encrypted.item_key_wrapped,
        payload: encrypted.payload,
        vk_version: 1,
      }),
    });
    assert.equal(seeded.status, 200);

    const rotated = await createVaultEnvelope(PASSWORD, PHRASE);
    const newWrap = await rewrapItemKeyForVaultKey(enabled.vk, rotated.vk, threadId, encrypted.item_key_wrapped);
    const rotateBody = async (theiaKeys: unknown, include = true) => {
      const body: Record<string, unknown> = {
        current_srp: await createSrpProof(cookie, PASSWORD),
        ...rotated.envelope,
        vk_version: 1,
      };
      if (include) body.theia_session_keys = theiaKeys;
      return fetch(`${BASE_URL}/api/vault/keys`, {
        method: 'PUT',
        headers: headers(cookie),
        body: JSON.stringify(body),
      });
    };

    // Missing or incomplete inventory rejects without touching the envelope or rows.
    assert.equal((await rotateBody(undefined, false)).status, 400);
    const incomplete = await rotateBody([]);
    assert.equal(incomplete.status, 409);
    const afterRejected = (await (await getKeys(cookie)).json()) as {
      vk_version: number;
      wrapped_vk: string;
    };
    assert.equal(afterRejected.vk_version, 1);
    assert.equal(afterRejected.wrapped_vk, enabled.envelope.wrapped_vk);
    const sessionAfterRejected = (await (
      await fetch(`${BASE_URL}/api/theia/sessions?keys=1`, { headers: headers(cookie) })
    ).json()) as { sessions: Array<{ item_key_wrapped: string; vk_version: number }> };
    assert.deepEqual(
      sessionAfterRejected.sessions.map((row) => [row.item_key_wrapped, row.vk_version]),
      [[encrypted.item_key_wrapped, 1]],
      'a rejected rotation must not advance or rewrap Theia session rows',
    );

    // Malformed entries are shape errors; a stale previous wrap is a conflict.
    const malformed = await rotateBody([null]);
    assert.equal(malformed.status, 400);
    const staleWrap = await rewrapItemKeyForVaultKey(
      enabled.vk,
      rotated.vk,
      threadId,
      (await encryptVaultItem(enabled.vk, threadId, new TextEncoder().encode('other'))).item_key_wrapped,
    );
    const stale = await rotateBody([{ id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: staleWrap }]);
    assert.equal(stale.status, 409);

    const updated = await rotateBody([
      { id: threadId, item_key_wrapped: newWrap, item_key_wrapped_before: encrypted.item_key_wrapped },
    ]);
    assert.equal(updated.status, 200);
    const sessionAfter = (await (
      await fetch(`${BASE_URL}/api/theia/sessions/${threadId}`, { headers: headers(cookie) })
    ).json()) as { session: { item_key_wrapped: string; payload: string; vk_version: number } };
    assert.equal(sessionAfter.session.vk_version, 2);
    assert.equal(sessionAfter.session.item_key_wrapped, newWrap);
    assert.equal(sessionAfter.session.payload, encrypted.payload, 'payloads are never rewritten');
    const decrypted = await decryptVaultItem(
      rotated.vk,
      threadId,
      sessionAfter.session.item_key_wrapped,
      sessionAfter.session.payload,
    );
    assert.equal(new TextDecoder().decode(decrypted), threadPlaintext);
  });
});

describe('password change with a vault', () => {
  beforeEach(resetDb);

  it('rejects a stale re-wrap after another device rotates the vault', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const enabled = await enableVault(cookie, PASSWORD);
    assert.equal(enabled.res.status, 201);
    const salt = generateVaultSalt();
    const staleWrapped = await rewrapVaultKeyForPassword(enabled.vk, NEW_PASSWORD, salt, DEFAULT_VAULT_KDF_PARAMS);

    const rotated = await createVaultEnvelope(PASSWORD, PHRASE);
    const rotation = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'PUT',
      headers: headers(cookie),
      body: JSON.stringify({
        ...rotated.envelope,
        current_srp: await createSrpProof(cookie, PASSWORD),
        theia_session_keys: [],
      }),
    });
    assert.equal(rotation.status, 200);
    const response = await changePassword(cookie, PASSWORD, NEW_PASSWORD, {
      salt: encodeB64(salt),
      kdf_params: DEFAULT_VAULT_KDF_PARAMS,
      wrapped_vk: staleWrapped,
      vk_version: 1,
    });
    assert.equal(response.status, 409, 'a stale envelope must never replace the new VK');
    const keys = (await (await getKeys(cookie)).json()) as Parameters<typeof unlockVaultWithPassword>[1];
    assert.deepEqual(await unlockVaultWithPassword(PASSWORD, keys), rotated.vk);
    assert.equal((await loginUser('user1@test.com', PASSWORD)).res.status, 200);
    assert.equal((await loginUser('user1@test.com', NEW_PASSWORD)).res.status, 401);
  });

  it('refuses to change the password without re-wrapping the vault → 409', async () => {
    // Otherwise the stored wrapped_vk would keep expecting the old password.
    const { cookie } = await seedUserAndLogin('1');
    assert.equal((await enableVault(cookie, PASSWORD)).res.status, 201);

    const res = await changePassword(cookie, PASSWORD, NEW_PASSWORD);
    assert.equal(res.status, 409);
    const data = (await res.json()) as { error?: string };
    assert.equal(data.error, 'vault_rewrap_required');

    // Nothing was written: the old password still unlocks both login and vault.
    const login = await loginUser('user1@test.com', PASSWORD);
    assert.equal(login.res.status, 200);
    const keys = (await (await getKeys(cookie)).json()) as {
      salt: string;
      kdf_params: Parameters<typeof unlockVaultWithPassword>[1]['kdf_params'];
      wrapped_vk: string;
    };
    assert.ok(await unlockVaultWithPassword(PASSWORD, keys), 'old password must still open the vault');
  });

  it('requires a positive integer version when re-wrapping for a password change', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope, res } = await enableVault(cookie, PASSWORD);
    assert.equal(res.status, 201);
    for (const version of [undefined, null, 0, 1.5, '1']) {
      const response = await changePassword(cookie, PASSWORD, NEW_PASSWORD, {
        salt: envelope.salt,
        kdf_params: envelope.kdf_params,
        wrapped_vk: envelope.wrapped_vk,
        vk_version: version,
      });
      assert.equal(response.status, 400, `invalid version: ${String(version)}`);
    }
    assert.equal((await loginUser('user1@test.com', PASSWORD)).res.status, 200);
  });

  it('rejects a malformed re-wrap → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    assert.equal((await enableVault(cookie, PASSWORD)).res.status, 201);
    const res = await changePassword(cookie, PASSWORD, NEW_PASSWORD, {
      salt: encodeB64(generateVaultSalt()),
      kdf_params: { alg: 'PBKDF2-SHA256', iterations: 1000 },
      wrapped_vk: 'bogus',
    });
    assert.equal(res.status, 400);
  });

  it('rejects re-wrapping a vault that does not exist → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const salt = encodeB64(generateVaultSalt());
    const res = await changePassword(cookie, PASSWORD, NEW_PASSWORD, {
      salt,
      kdf_params: DEFAULT_VAULT_KDF_PARAMS,
      wrapped_vk: `${salt}.${salt}`,
    });
    assert.equal(res.status, 400);
  });

  it('swaps login and vault keys together → 200', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const enabled = await enableVault(cookie, PASSWORD);
    assert.equal(enabled.res.status, 201);
    const before = (await (await getKeys(cookie)).json()) as { wrapped_vk: string };

    // The client holds both passwords during the change, so it re-wraps here.
    const salt = generateVaultSalt();
    const wrapped = await rewrapVaultKeyForPassword(enabled.vk, NEW_PASSWORD, salt, DEFAULT_VAULT_KDF_PARAMS);
    const res = await changePassword(cookie, PASSWORD, NEW_PASSWORD, {
      salt: encodeB64(salt),
      kdf_params: DEFAULT_VAULT_KDF_PARAMS,
      wrapped_vk: wrapped,
    });
    assert.equal(res.status, 200);

    const after = (await (await getKeys(cookie)).json()) as {
      salt: string;
      kdf_params: Parameters<typeof unlockVaultWithPassword>[1]['kdf_params'];
      wrapped_vk: string;
    };
    assert.notEqual(after.wrapped_vk, before.wrapped_vk);
    assert.deepEqual(
      await unlockVaultWithPassword(NEW_PASSWORD, after),
      enabled.vk,
      'the vault must open with the new password',
    );
    await assert.rejects(unlockVaultWithPassword(PASSWORD, after), 'the old password must stop opening it');

    const oldLogin = await loginUser('user1@test.com', PASSWORD);
    assert.equal(oldLogin.res.status, 401, 'old password must stop working');
    const newLogin = await loginUser('user1@test.com', NEW_PASSWORD);
    assert.equal(newLogin.res.status, 200, 'new password must work');
  });
});

// Shape checks run before the proof and before any write: a hostile body must
// bounce without consuming a single-use handshake or touching a row.
describe('hostile values against the envelope API', () => {
  beforeEach(resetDb);

  it('rejects salts of the wrong byte length → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);

    for (const bytes of [15, 17]) {
      const res = await fetch(`${BASE_URL}/api/vault/keys`, {
        method: 'POST',
        headers: headers(cookie),
        body: JSON.stringify({ ...envelope, salt: encodeB64(new Uint8Array(bytes)) }),
      });
      assert.equal(res.status, 400, `${bytes}-byte salt`);
      assert.equal(((await res.json()) as { error: string }).error, 'Invalid vault salt');
    }

    const recovery = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ ...envelope, recovery_salt: encodeB64(new Uint8Array(17)) }),
    });
    assert.equal(recovery.status, 400);
    assert.equal(((await recovery.json()) as { error: string }).error, 'Invalid recovery salt');

    const keys = (await (await getKeys(cookie)).json()) as { enabled: boolean };
    assert.equal(keys.enabled, false, 'no row may be created by a rejected body');
  });

  it('rejects absurd or non-integer KDF parameters → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    const hostile: Array<[string, unknown]> = [
      ['above the ceiling', { alg: 'PBKDF2-SHA256', iterations: 10_000_001 }],
      ['integral but absurd (1e15)', { alg: 'PBKDF2-SHA256', iterations: 1e15 }],
      ['fractional', { alg: 'PBKDF2-SHA256', iterations: 600_000.5 }],
      ['stringified', { alg: 'PBKDF2-SHA256', iterations: '600000' }],
      ['iterations missing', { alg: 'PBKDF2-SHA256' }],
      ['kdf_params missing', undefined],
    ];
    for (const [label, kdf_params] of hostile) {
      const res = await fetch(`${BASE_URL}/api/vault/keys`, {
        method: 'POST',
        headers: headers(cookie),
        body: JSON.stringify({ ...envelope, kdf_params }),
      });
      assert.equal(res.status, 400, label);
      assert.equal(((await res.json()) as { error: string }).error, 'Unsupported vault KDF parameters', label);
    }
  });

  it('rejects a JSON overflow iteration count (1e999 → Infinity) → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const { envelope } = await createVaultEnvelope(PASSWORD, PHRASE);
    // JSON.stringify would print a JS-side Infinity as `null`, so send the
    // literal exactly as it appears on the wire: the server's JSON.parse turns
    // 1e999 into Infinity, and the integer check must reject it. Accepting it
    // would store `JSON.stringify(Infinity)` = `null` and brick the vault.
    const raw = JSON.stringify({ ...envelope }).replace('"iterations":600000', '"iterations":1e999');
    assert.ok(raw.includes('1e999'), 'fixture must contain the overflow literal');
    const res = await fetch(`${BASE_URL}/api/vault/keys`, {
      method: 'POST',
      headers: headers(cookie),
      body: raw,
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, 'Unsupported vault KDF parameters');
  });

  it('requires an integer vk_version on rotation → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const enabled = await enableVault(cookie, PASSWORD);
    assert.equal(enabled.res.status, 201);
    const fresh = await createVaultEnvelope(PASSWORD, PHRASE);

    // No proof attached on purpose: the optimistic-lock shape check must fire
    // FIRST, so a malformed version can never consume a reauth handshake —
    // and omitting vk_version entirely can never bypass the conflict check.
    const cases: Array<[string, unknown]> = [
      ['missing', undefined],
      ['stringified', '1'],
      ['fractional', 1.5],
      ['null', null],
    ];
    for (const [label, vk_version] of cases) {
      const body: Record<string, unknown> = { ...fresh.envelope };
      delete body.vk_version; // createVaultEnvelope always emits 1 — drop it for the "missing" case
      if (vk_version !== undefined) body.vk_version = vk_version;
      const res = await fetch(`${BASE_URL}/api/vault/keys`, {
        method: 'PUT',
        headers: headers(cookie),
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, label);
      assert.equal(((await res.json()) as { error: string }).error, 'Invalid vault key version', label);
    }

    const keys = (await (await getKeys(cookie)).json()) as { vk_version: number; wrapped_vk: string };
    assert.equal(keys.vk_version, 1, 'a rejected rotation must not bump the version');
    assert.equal(keys.wrapped_vk, enabled.envelope.wrapped_vk, 'a rejected rotation must not write');
  });

  it('consumes the password proof, so a byte-identical replay fails → 401', async () => {
    const { cookie } = await seedUserAndLogin('1');
    assert.equal((await enableVault(cookie, PASSWORD)).res.status, 201);
    const fresh = await createVaultEnvelope(PASSWORD, PHRASE);
    const proof = await createSrpProof(cookie, PASSWORD);
    assert.ok(proof, 'should be able to prove the current password');
    const body = JSON.stringify({
      current_srp: proof,
      ...fresh.envelope,
      vk_version: 1,
      theia_session_keys: [],
    });

    const first = await fetch(`${BASE_URL}/api/vault/keys`, { method: 'PUT', headers: headers(cookie), body });
    assert.equal(first.status, 200, 'the first use succeeds');

    // The handshake row is deleted on first use. On replay vk_version is stale
    // too (now 2), but the proof is checked first — the error string proves
    // which gate fired.
    const replay = await fetch(`${BASE_URL}/api/vault/keys`, { method: 'PUT', headers: headers(cookie), body });
    assert.equal(replay.status, 401);
    assert.equal(((await replay.json()) as { error: string }).error, 'Current password is incorrect');
  });
});
