import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// Route modules use extensionless imports for the Worker bundler; Node needs
// the same resolver shim the other behavioural API suites use.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    throw error;
  }
}
`),
);

const { accountProfile } = await import('../functions/api/routes/users/account-profile.ts');

type AppEnv = { Bindings: Bindings; Variables: Variables };

const NOW = '2026-11-26T00:00:00.000Z';
const VIEWER: User = {
  id: 'alice',
  email: 'alice@test.com',
  username: 'alice',
  display_name: 'Alice',
  bio: 'Existing bio',
  created_at: NOW,
};

const databases: TestDatabase[] = [];
let db: TestDatabase;

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  db.prepare('DELETE FROM users').run();
  db.prepare(
    `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
     VALUES (?, ?, '', ?, ?, ?, ?)`,
  )
    .bind(VIEWER.id, VIEWER.email, VIEWER.username, VIEWER.display_name, VIEWER.bio, NOW)
    .run();
});

after(() => {
  for (const database of databases) database.close();
});

function envFor(database: TestDatabase): Bindings {
  return {
    DB: database as unknown as Bindings['DB'],
    BASE_URL: 'http://localhost',
  } as unknown as Bindings;
}

function appFor(viewer: User): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('user', viewer);
    await next();
  });
  app.route('/', accountProfile);
  return app;
}

function storedBio(): Promise<string | null> {
  return db
    .prepare('SELECT bio FROM users WHERE id = ?')
    .bind(VIEWER.id)
    .first<{ bio: string | null }>()
    .then((row) => row?.bio ?? null);
}

async function patchMultipart(fields: Record<string, string>): Promise<{ status: number; bio: unknown }> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const response = await appFor(VIEWER).request(
    'http://localhost/users/me',
    { method: 'PATCH', body: form },
    envFor(db),
  );
  const data = (await response.json()) as { user?: { bio?: unknown } };
  return { status: response.status, bio: data.user?.bio };
}

async function patchJson(body: Record<string, unknown>): Promise<{ status: number; bio: unknown }> {
  const response = await appFor(VIEWER).request(
    'http://localhost/users/me',
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    envFor(db),
  );
  const data = (await response.json()) as { user?: { bio?: unknown } };
  return { status: response.status, bio: data.user?.bio };
}

describe('PATCH /api/users/me bio clearing (multipart + JSON)', () => {
  it('clears bio when multipart bio is an empty string', async () => {
    const result = await patchMultipart({ bio: '' });
    assert.equal(result.status, 200);
    assert.equal(result.bio, '');
    assert.equal(await storedBio(), '');
  });

  it('sets bio when multipart bio is a non-empty string', async () => {
    const result = await patchMultipart({ bio: 'New bio' });
    assert.equal(result.status, 200);
    assert.equal(result.bio, 'New bio');
    assert.equal(await storedBio(), 'New bio');
  });

  it('leaves bio unchanged when multipart bio field is absent', async () => {
    const result = await patchMultipart({ display_name: 'Alice Updated' });
    assert.equal(result.status, 200);
    assert.equal(result.bio, 'Existing bio');
    assert.equal(await storedBio(), 'Existing bio');
  });

  it('clears bio when JSON bio is an empty string', async () => {
    const result = await patchJson({ bio: '' });
    assert.equal(result.status, 200);
    assert.equal(result.bio, '');
    assert.equal(await storedBio(), '');
  });

  it('rejects a multipart bio longer than 200 characters', async () => {
    const form = new FormData();
    form.append('bio', 'a'.repeat(201));
    const response = await appFor(VIEWER).request(
      'http://localhost/users/me',
      { method: 'PATCH', body: form },
      envFor(db),
    );
    assert.equal(response.status, 400);
    assert.equal(await storedBio(), 'Existing bio');
  });
});
