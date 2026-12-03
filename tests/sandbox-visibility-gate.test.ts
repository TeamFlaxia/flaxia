import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.')
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const { default: worker } = await import('../src/sandbox-worker.ts');

const execution = { waitUntil() {}, passThroughOnException() {} } as ExecutionContext;
const scanCache = { get: async () => null } as unknown as KVNamespace;

/**
 * The sandbox origin has no session context, so `serveWvfsFile` must only
 * resolve keys for publicly visible posts (`public`/`unlisted`, published,
 * not hidden). Everything else must 404 even when the R2 object exists.
 *
 * The D1 mock cannot execute WHERE clauses, so the filter itself is asserted
 * against the prepared SQL and the row answers simulate what D1 would return
 * for that filtered query.
 */
function envWithDb(
  postAnswer: Record<string, unknown> | null,
  adRow: Record<string, unknown> | null,
  options?: { throwOnPosts?: boolean },
) {
  const statements: string[] = [];
  const bucket = {
    async head(key: string) {
      return key === `zip/visibility-game.zip` || key === `html/visibility-game.html` ? { etag: 'archive-1' } : null;
    },
    async get(key: string) {
      if (key !== 'wvfs/visibility-game/index.html') return null;
      return {
        etag: 'archive-1',
        customMetadata: { 'wvfs-source-key': 'zip/visibility-game.zip', 'wvfs-source-etag': 'archive-1' },
        text: async () => '<html><head></head><body>game</body></html>',
      };
    },
  } as unknown as R2Bucket;
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      return {
        bind(..._args: unknown[]) {
          return {
            async first() {
              if (options?.throwOnPosts && sql.includes('FROM posts')) throw new Error('d1 unavailable');
              if (sql.includes('FROM posts')) return postAnswer;
              if (sql.includes('FROM ads')) return adRow;
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { env: { BUCKET: bucket, DB: db, CACHE: scanCache }, statements };
}

async function run(env: { BUCKET: R2Bucket; DB: D1Database; CACHE: KVNamespace }, version?: string) {
  const url = new URL('https://sandbox.example/api/wvfs-zip/visibility-game/index.html');
  if (version) url.searchParams.set('v', version);
  return worker.fetch(
    new Request(url, { headers: { Referer: 'https://sandbox.example/api/wvfs-zip/visibility-game/' } }),
    env,
    execution,
  );
}

test('the posts lookup filters on visibility, hidden and published status', async () => {
  const { env, statements } = envWithDb({ payload_key: 'zip/visibility-game.zip', visibility: 'public' }, null);
  await run(env);
  const postsSql = statements.find((sql) => sql.includes('FROM posts'));
  assert.ok(postsSql, 'posts query must be prepared');
  assert.match(postsSql, /hidden = 0/);
  assert.match(postsSql, /status = 'published'/);
  assert.match(postsSql, /visibility IN \('public', 'unlisted'\) OR visibility IS NULL/);
});

test('private, hidden and draft posts resolve to no row and are not served', async () => {
  // Simulate D1 answering "no row" for the filtered posts query.
  const { env } = envWithDb(null, null);
  const response = await run(env);
  assert.equal(response.status, 404);
});

test('public and unlisted posts still resolve through payload_key', async () => {
  for (const visibility of ['public', 'unlisted']) {
    const { env } = envWithDb({ payload_key: 'zip/visibility-game.zip', visibility }, null);
    const response = await run(env);
    assert.equal(response.status, 200, visibility);
  }
});

test('explicit version requests are gated on post visibility too', async () => {
  const { env } = envWithDb(null, null);
  const response = await run(env, 'abc123');
  assert.equal(response.status, 404);
});

test('active ad payloads keep resolving when the posts row is private or missing', async () => {
  const { env } = envWithDb(null, { payload_key: 'zip/visibility-game.zip' });
  const response = await run(env);
  assert.equal(response.status, 200);
});

test('a D1 outage preserves the legacy fail-open resolution', async () => {
  const { env } = envWithDb(null, null, { throwOnPosts: true });
  const response = await run(env);
  assert.equal(response.status, 200);
});

test('no DB binding preserves the legacy fallback behavior', async () => {
  const { env } = envWithDb(null, null);
  const response = await worker.fetch(
    new Request('https://sandbox.example/api/wvfs-zip/visibility-game/index.html', {
      headers: { Referer: 'https://sandbox.example/api/wvfs-zip/visibility-game/' },
    }),
    { BUCKET: env.BUCKET, DB: undefined as unknown as D1Database, CACHE: scanCache },
    execution,
  );
  assert.equal(response.status, 200);
});
