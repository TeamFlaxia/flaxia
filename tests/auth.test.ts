import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import { computeVerifier, generateSalt } from '../src/lib/srp.ts';
import { BASE_URL, loginUser, registerUser, resetDb, seedLegacyUser, seedUserAndLogin } from './helpers/setup.ts';

function b64(b: Uint8Array): string {
  return Buffer.from(b).toString('base64');
}

describe('POST /api/auth/register', () => {
  beforeEach(resetDb);

  it('registers successfully', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
    // The session is delivered as an HttpOnly cookie (never exposed to JS).
    const cookie = res.headers.get('set-cookie') ?? '';
    assert.ok(cookie.includes('session='), 'response should set a session cookie');
  });

  it('rejects duplicate email → 409', async () => {
    await registerUser({ email: 'a@test.com', password: 'password123', username: 'usera', display_name: 'User A' });
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'userb',
      display_name: 'User B',
    });
    assert.equal(res.status, 409);
  });

  it('rejects duplicate username (case-insensitive) → 409', async () => {
    await registerUser({ email: 'a@test.com', password: 'password123', username: 'usera', display_name: 'User A' });
    const res = await registerUser({
      email: 'b@test.com',
      password: 'password123',
      username: 'UserA',
      display_name: 'User B',
    });
    assert.equal(res.status, 409);
  });

  it('rejects plaintext registration (no SRP verifier) → 400', async () => {
    // Registration is SRP-only: the server must never receive a password, so
    // a body carrying one instead of a verifier is refused outright.
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'a@test.com',
        password: 'password123',
        username: 'usera',
        display_name: 'User A',
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /SRP verifier/);
  });

  it('rejects an unknown srp_kdf → 400', async () => {
    // The KDF id is an allowlist, not a passthrough: a client must not be able
    // to register an account whose verifier is cheap to dictionary-attack.
    const salt = generateSalt();
    const verifier = await computeVerifier('password123', salt, 'sha256-v1');
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'a@test.com',
        username: 'usera',
        display_name: 'User A',
        srp_salt: b64(salt),
        srp_verifier: b64(verifier),
        srp_group: '2048',
        srp_kdf: 'pbkdf2-1-v2',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects a verifier of the wrong length → 400', async () => {
    const salt = generateSalt();
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'a@test.com',
        username: 'usera',
        display_name: 'User A',
        srp_salt: b64(salt),
        srp_verifier: b64(new Uint8Array(32)),
        srp_group: '2048',
        srp_kdf: 'pbkdf2-600k-v2',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects invalid username characters → 400', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'user a!',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('registers without email → 201', async () => {
    const res = await registerUser({
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });

  it('rejects missing SRP verifier → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@test.com', username: 'usera', display_name: 'User A' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects missing username → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@test.com', password: 'password123', display_name: 'User A' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects missing display_name → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@test.com', password: 'password123', username: 'usera' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects missing all fields → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
  });

  it('rejects empty email → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: '', password: 'password123', username: 'usera', display_name: 'User A' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects email without @ symbol → 400', async () => {
    const res = await registerUser({
      email: 'invalid-email',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('rejects email without domain → 400', async () => {
    const res = await registerUser({
      email: 'user@',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('rejects email without TLD → 400', async () => {
    const res = await registerUser({
      email: 'user@domain',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('rejects email with spaces → 400', async () => {
    const res = await registerUser({
      email: 'user @test.com',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('rejects username longer than 20 chars → 400', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'a'.repeat(21),
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('accepts username of exactly 20 chars → 201', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'a'.repeat(20),
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });

  it('rejects empty username → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@test.com', password: 'password123', username: '', display_name: 'User A' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects username with Japanese characters → 400', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'ユーザー名',
      display_name: 'User A',
    });
    assert.equal(res.status, 400);
  });

  it('accepts username with underscores → 201', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'user_name',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });

  it('accepts username starting with underscore → 201', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: '_username',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });

  it('rejects display_name longer than 50 chars → 400', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'usera',
      display_name: 'a'.repeat(51),
    });
    assert.equal(res.status, 400);
  });

  it('accepts display_name of exactly 50 chars → 201', async () => {
    const res = await registerUser({
      email: 'a@test.com',
      password: 'password123',
      username: 'usera',
      display_name: 'a'.repeat(50),
    });
    assert.equal(res.status, 201);
  });

  it('accepts email with subdomain → 201', async () => {
    const res = await registerUser({
      email: 'user@sub.example.com',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });

  it('accepts email with plus addressing → 201', async () => {
    const res = await registerUser({
      email: 'user+tag@example.com',
      password: 'password123',
      username: 'usera',
      display_name: 'User A',
    });
    assert.equal(res.status, 201);
  });
});

describe('POST /api/auth/login', () => {
  beforeEach(async () => {
    await resetDb();
    await registerUser({ email: 'a@test.com', password: 'password123', username: 'usera', display_name: 'User A' });
  });

  it('logs in successfully and returns session cookie', async () => {
    const { res, cookie } = await loginUser('a@test.com', 'password123');
    assert.equal(res.status, 200);
    assert.ok(cookie.length > 0);
  });

  it('logs in with a username instead of an email', async () => {
    const { res, cookie } = await loginUser('usera', 'password123');
    assert.equal(res.status, 200);
    assert.ok(cookie.length > 0);
  });

  it('rejects unknown email → 401', async () => {
    const { res } = await loginUser('nobody@test.com', 'password123');
    assert.equal(res.status, 401);
  });

  it('rejects wrong password → 401', async () => {
    const { res } = await loginUser('a@test.com', 'wrongpass');
    assert.equal(res.status, 401);
  });

  it('rejects missing email → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'password123' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects missing password → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@test.com' }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects empty body → 400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
  });

  it('still admits a pre-SRP account through the deprecated plaintext path', async () => {
    // This route exists only for accounts that predate SRP and must keep
    // working until the cutoff (see the note on POST /api/auth/login).
    await seedLegacyUser('legacy@test.com', 'legacy-password-1', 'legacypw');
    const { res } = await loginUser('legacy@test.com', 'legacy-password-1');
    assert.equal(res.status, 200);
  });

  it('rejects a wrong password on the deprecated plaintext path → 401', async () => {
    await seedLegacyUser('legacy2@test.com', 'legacy-password-2', 'legacypw2');
    const { res } = await loginUser('legacy2@test.com', 'not-the-password');
    assert.equal(res.status, 401);
  });
});

describe('SRP migration hardening', () => {
  beforeEach(resetDb);

  it('does not replace an existing SRP verifier without a proof → 400', async () => {
    const { cookie } = await seedUserAndLogin('1');
    const salt = generateSalt();
    const verifier = await computeVerifier('attacker-password-1', salt, 'pbkdf2-600k-v2');
    const res = await fetch(`${BASE_URL}/api/auth/upgrade-srp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE_URL },
      body: JSON.stringify({
        srp_salt: b64(salt),
        srp_verifier: b64(verifier),
        srp_group: '2048',
        srp_kdf: 'pbkdf2-600k-v2',
      }),
    });
    assert.equal(res.status, 400);

    const stillOriginal = await loginUser('user1@test.com', 'password123');
    assert.equal(stillOriginal.res.status, 200);
  });

  it('refuses a legacy upgrade from an ordinary SRP session without proof → 400', async () => {
    const { cookie } = await seedUserAndLogin('ordinary');
    const salt = generateSalt();
    const verifier = await computeVerifier('ordinary-new-password', salt, 'pbkdf2-600k-v2');
    const res = await fetch(`${BASE_URL}/api/auth/upgrade-srp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE_URL },
      body: JSON.stringify({
        srp_salt: b64(salt),
        srp_verifier: b64(verifier),
        srp_group: '2048',
        srp_kdf: 'pbkdf2-600k-v2',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('rejects verifier swaps using a stolen legacy-upgrade session without the password', async () => {
    await seedLegacyUser('legacy-stolen@test.com', 'legacy-password-9', 'legacystolen');
    const { cookie } = await loginUser('legacy-stolen@test.com', 'legacy-password-9');
    const salt = generateSalt();
    const verifier = await computeVerifier('attacker-password', salt, 'pbkdf2-600k-v2');
    const payload = {
      srp_salt: b64(salt),
      srp_verifier: b64(verifier),
      srp_group: '2048',
      srp_kdf: 'pbkdf2-600k-v2',
    };
    for (const extra of [{}, { legacy_password: 'wrong-password' }]) {
      const res = await fetch(`${BASE_URL}/api/auth/upgrade-srp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE_URL },
        body: JSON.stringify({ ...payload, ...extra }),
      });
      assert.equal(res.status, 401);
    }
    const { res } = await loginUser('legacy-stolen@test.com', 'legacy-password-9');
    assert.equal(res.status, 200);
  });

  it('deletes the legacy hash when a pre-SRP account migrates', async () => {
    await seedLegacyUser('legacy-migrate@test.com', 'legacy-password-3', 'legacymig');
    const { cookie } = await loginUser('legacy-migrate@test.com', 'legacy-password-3');
    const salt = generateSalt();
    const verifier = await computeVerifier('legacy-password-3', salt, 'pbkdf2-600k-v2');
    const migrated = await fetch(`${BASE_URL}/api/auth/upgrade-srp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE_URL },
      body: JSON.stringify({
        srp_salt: b64(salt),
        srp_verifier: b64(verifier),
        srp_group: '2048',
        srp_kdf: 'pbkdf2-600k-v2',
        legacy_password: 'legacy-password-3',
      }),
    });
    assert.equal(migrated.status, 200);

    const legacyAgain = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'legacy-migrate@test.com', password: 'legacy-password-3' }),
    });
    assert.equal(legacyAgain.status, 401);
  });
});

describe('POST /api/auth/logout', () => {
  beforeEach(async () => {
    await resetDb();
    await registerUser({ email: 'a@test.com', password: 'password123', username: 'usera', display_name: 'User A' });
  });

  it('logs out successfully', async () => {
    const { cookie } = await loginUser('a@test.com', 'password123');
    const res = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(res.status, 200);

    // The logout request populates the session cache before deleting the D1
    // row. Reusing the old cookie must fail immediately, even while that cache
    // entry would otherwise still be live.
    const afterLogout = await fetch(`${BASE_URL}/api/me`, { headers: { Cookie: cookie } });
    assert.equal(afterLogout.status, 401, 'a logged-out session must not authenticate from stale KV cache');
  });

  // Logout always succeeds and clears the cookie: a dead/expired session must
  // not 401 before the clear runs, or the client keeps sending it forever.
  it('clears the cookie even without a session → 200', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/logout`, { method: 'POST' });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes('Max-Age=0'), 'logout must expire the session cookie');
  });

  it('clears the cookie for an invalid session → 200', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: 'session=invalid-session-token' },
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes('Max-Age=0'), 'logout must expire the session cookie');
  });
});
