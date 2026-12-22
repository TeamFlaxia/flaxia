import type { Context } from 'hono';

/**
 * Turn a login exception into an honest response.
 *
 * `loginUser` throws `Invalid credentials` for a bad password, but a D1
 * outage or a bug used to be reported as a 401 too, sending users into a
 * pointless password reset. Only that exact error is a 401.
 */
export function loginErrorResponse(c: Context, error: unknown, label: string): Response {
  console.error(label, error);
  if (error instanceof Error && error.message === 'Invalid credentials') {
    return c.json({ error: 'Invalid credentials' }, 401);
  }
  if (error instanceof SyntaxError) return c.json({ error: 'Invalid request body' }, 400);
  return c.json({ error: 'Login failed' }, 500);
}
