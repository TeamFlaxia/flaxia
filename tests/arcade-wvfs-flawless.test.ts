// Arcade + WVFS sandboxed execution must not break on cross-origin policy.
// sandboxed `null` origin + no `allow-same-origin` + no-cors requests need
// CORP + CORS + nosniff; `postMessage` target must not be `sandboxOrigin` to a
// `null`-origin receiving window. `allow-same-origin` must stay banned.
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
const env = {
  BUCKET: {
    async head() {
      return null;
    },
    async get() {
      return null;
    },
  },
  DB: {
    prepare() {
      return {
        bind() {
          return {
            async first() {
              return null;
            },
          };
        },
      };
    },
  },
  CACHE: { get: async () => null },
} as never;

test('sandbox-worker emits Cross-Origin-Resource-Policy + CORS + nosniff (ORB-safe)', async () => {
  const res = await worker.fetch(new Request('http://sandbox.local/'), env, execution);
  assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('sandboxed game frame keeps allow-scripts, never adds allow-same-origin', async () => {
  // `allow-same-origin` is permanently banned; `allow-scripts` must remain so JS runs.
  const src = await import('node:fs').then((m) =>
    m.readFileSync(new URL('../src/components/SandboxFrame.ts', import.meta.url), 'utf8'),
  );
  assert.match(src, /allow-scripts/);
  assert.doesNotMatch(src, /allow-same-origin/);
});
