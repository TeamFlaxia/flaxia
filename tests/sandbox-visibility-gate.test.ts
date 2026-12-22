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
  if (version) url.searchParams.set('version', version);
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

test('a D1 outage fails closed instead of serving an unresolved post', async () => {
  const { env } = envWithDb(null, null, { throwOnPosts: true });
  const response = await run(env);
  assert.equal(response.status, 404);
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

/**
 * The main-origin `/api/wvfs-zip/:postId/*` alias gates before redirecting
 * (serveWvfsZipAlias in functions/lib/post-visibility.ts). A minimal Context
 * stub is enough: the handler only reads `req.param`, `env.DB`, and calls
 * `json`/`redirect`.
 */
async function runAlias(db: D1Database | undefined, path = '/api/wvfs-zip/visibility-game/index.html') {
  const { serveWvfsZipAlias } = await import('../functions/lib/post-visibility.ts');
  const response = await serveWvfsZipAlias({
    req: { param: () => path.split('/')[4], path },
    env: { DB: db },
    json: (data: unknown, status: number) => new Response(JSON.stringify(data), { status }),
    redirect: (url: string, status: number) => new Response(null, { status, headers: { Location: url } }),
  } as never);
  return response;
}

function aliasDb(postRow: unknown, adRow: unknown): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM posts')) return postRow;
              if (sql.includes('FROM ads')) return adRow;
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

test('the main-origin alias redirects visible posts with a 302', async () => {
  const response = await runAlias(aliasDb({ 1: 1 }, null));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), 'https://sandbox.flaxia.app/api/wvfs-zip/visibility-game/index.html');
});

test('the main-origin alias 404s private posts that are not active zip ads', async () => {
  const response = await runAlias(aliasDb(null, null));
  assert.equal(response.status, 404);
});

test('the main-origin alias stays a redirect for active zip ad ids', async () => {
  const response = await runAlias(aliasDb(null, { 1: 1 }));
  assert.equal(response.status, 302);
});

test('a D1 outage keeps the legacy fail-open redirect on the alias', async () => {
  const throwingDb = {
    prepare() {
      return {
        bind: () => ({
          first: async () => {
            throw new Error('d1 unavailable');
          },
        }),
      };
    },
  } as unknown as D1Database;
  const response = await runAlias(throwingDb);
  assert.equal(response.status, 302);
});
