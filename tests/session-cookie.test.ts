// Session cookie security invariants. The session cookie is HttpOnly + Secure
// + SameSite + Path=/; SameSite=Lax lets same-site top-level navigations and
// ordinary external links still send it (so SSR can resolve the signed-in
// viewer) while cross-site subrequests remain protected. CSRF on state-changing
// routes is enforced separately by Origin checks in functions/api/helpers.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearSessionCookie, setSessionCookie } from '../functions/lib/auth.ts';

function setCookieOf(response: Response): string {
  const value = response.headers.get('Set-Cookie');
  assert.ok(value, 'a Set-Cookie header must be emitted');
  return value;
}

test('setSessionCookie keeps HttpOnly, Secure, SameSite=Lax, Path=/, 7-day Max-Age', () => {
  const response = new Response(null);
  setSessionCookie(response, 'token-123');
  const cookie = setCookieOf(response);

  assert.match(cookie, /^session=token-123;/);
  assert.match(cookie, /;\s*HttpOnly(;|$)/);
  assert.match(cookie, /;\s*Secure(;|$)/);
  assert.match(cookie, /;\s*SameSite=Lax(;|$)/);
  assert.match(cookie, /;\s*Path=\/(;|$)/);
  assert.match(cookie, /;\s*Max-Age=604800(;|$)/);
  assert.doesNotMatch(cookie, /SameSite=Strict/);
});

test('clearSessionCookie clears with matching attributes and Max-Age=0', () => {
  const response = new Response(null);
  clearSessionCookie(response);
  const cookie = setCookieOf(response);

  assert.match(cookie, /^session=;/);
  assert.match(cookie, /;\s*HttpOnly(;|$)/);
  assert.match(cookie, /;\s*Secure(;|$)/);
  assert.match(cookie, /;\s*SameSite=Lax(;|$)/);
  assert.match(cookie, /;\s*Path=\/(;|$)/);
  assert.match(cookie, /;\s*Max-Age=0(;|$)/);
});
