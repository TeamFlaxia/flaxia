// Deployment-config guards.
//
// `wrangler d1 migrations apply <db>` targets the LOCAL database unless
// --remote is passed, and it still reports success. A migrate:prod script
// without the flag therefore applies nothing to production: migration 0096
// (PDF attachments) shipped that way, and every PDF post on production then
// failed with a 500 because post_attachments.kind still had the pre-0096
// CHECK allowlist. No test or build step can see that, because the test
// suites run against a local database with migrations already applied — so
// the flag is asserted here instead.
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const PKG_URL = new URL('../package.json', import.meta.url);
const DEPLOYMENT_DOC_URL = new URL('../docs/deployment.md', import.meta.url);
const SETUP_DOC_URL = new URL('../docs/setup.md', import.meta.url);

async function script(name: string): Promise<string> {
  const pkg = JSON.parse(await readFile(PKG_URL, 'utf8')) as { scripts: Record<string, string> };
  const value = pkg.scripts[name];
  assert.ok(value, `package.json is missing the ${name} script`);
  return value;
}

test('migrate:prod applies to the remote database', async () => {
  const value = await script('migrate:prod');
  assert.match(value, /wrangler d1 migrations apply flaxia\b/);
  assert.match(
    value,
    /--remote\b/,
    'migrate:prod must pass --remote, otherwise wrangler applies to the local database and production stays behind',
  );
});

test('migrate:local stays on the local database', async () => {
  const value = await script('migrate:local');
  assert.match(value, /wrangler d1 migrations apply flaxia\b/);
  assert.match(value, /--local\b/);
  assert.doesNotMatch(value, /--remote\b/, 'migrate:local must never touch production');
});

test('removed status worker scripts are not advertised as runnable', async () => {
  const pkg = JSON.parse(await readFile(PKG_URL, 'utf8')) as { scripts: Record<string, string> };
  for (const name of ['deploy:status', 'dev:status', 'migrate:status', 'migrate:status:local']) {
    assert.equal(pkg.scripts[name], undefined, `${name} must stay removed until the status worker is restored`);
  }
  const doc = await readFile(DEPLOYMENT_DOC_URL, 'utf8');
  assert.doesNotMatch(doc, /npm run (?:deploy|dev|migrate):status(?::local)?\b/);
});

test('deployment docs run migrate:prod and verify no migrations are pending', async () => {
  const doc = await readFile(DEPLOYMENT_DOC_URL, 'utf8');
  assert.match(doc, /npm run migrate:prod/);
  // The verification step is the whole point: applying is not the failure mode,
  // applying to the wrong database is.
  assert.match(doc, /npx wrangler d1 migrations list flaxia --remote/);
});

test('setup docs point the migration steps at the npm scripts', async () => {
  const doc = await readFile(SETUP_DOC_URL, 'utf8');
  assert.match(doc, /npm run migrate:local/);
  assert.match(doc, /npm run migrate:prod/);
  assert.doesNotMatch(
    doc,
    /pnpm migrate/,
    'AGENTS.md pins npm as the documented package manager — keep the migration steps on npm run',
  );
});

test('CSP script-src stays explicit (no unsafe-eval, no scheme allowlist)', async () => {
  // SvelteKit generates the policy per request; the directives live in the
  // `csp` block of vite.config.ts.
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const cspBlock = config.slice(config.indexOf('csp: {'), config.indexOf('}),', config.indexOf('csp: {')));
  assert.ok(cspBlock, 'vite.config.ts must configure SvelteKit CSP');
  assert.match(cspBlock, /mode: 'hash'/);
  const scriptSrc = cspBlock.slice(
    cspBlock.indexOf("'script-src': ["),
    cspBlock.indexOf('],', cspBlock.indexOf("'script-src': [")),
  );
  assert.doesNotMatch(scriptSrc, /'unsafe-inline'/, 'inline scripts must be nonce/hash-authorized');
  assert.doesNotMatch(scriptSrc, /'unsafe-eval'/, 'eval-compiled scripts must not run in the app origin');
  assert.match(scriptSrc, /inlineScriptHash\(/, 'fixed iframe bootstrap scripts need hash sources');
  assert.ok(scriptSrc.includes("'wasm-unsafe-eval'"), 'Ruffle needs WebAssembly compilation');
  assert.ok(scriptSrc.includes('blob:'), 'game assets may load from sandboxed blob URLs');
  assert.doesNotMatch(
    scriptSrc,
    /(?:^|\s)https:(?:\s|,|$)/,
    'a bare https: scheme lets any host run scripts — allowlist hosts instead',
  );
  assert.match(cspBlock, /'script-src-attr': \['none'\]/, 'inline event handler attributes must be blocked');
  for (const host of ['https://cdn.jsdelivr.net', 'https://unpkg.com', 'https://static.cloudflareinsights.com']) {
    assert.ok(scriptSrc.includes(host), `script-src must keep ${host} (runtime-loaded libs)`);
  }
  const headers = await readFile(new URL('../_headers', import.meta.url), 'utf8');
  // A site-wide static CSP would intersect the per-request nonce policy, but
  // static documents that bypass the worker still need one of their own.
  const staticCspPaths = [...headers.matchAll(/^(\S+)\s*\n\s*Content-Security-Policy:/gm)].map((m) => m[1]);
  assert.ok(!staticCspPaths.includes('/*'), 'a static /* CSP would intersect the nonce policy');
  for (const path of staticCspPaths) {
    assert.match(
      path,
      /^\/(?:sandbox\/\*|404\.html|export-popup(?:\.html)?)$/,
      `static CSP is only for worker-bypassing assets, got ${path}`,
    );
  }
});

test('bundles stay within budget (initial entry + total JS)', async (t) => {
  // Every CI job that runs `npm run build` has the SvelteKit client output.
  // `dist/` is produced by `npm run build:native`, which platform-ui never
  // runs, so check the SSR output first and only then the native output.
  const candidates = [
    new URL('../.svelte-kit/output/client/_app/immutable/', import.meta.url),
    new URL('../dist/_app/immutable/', import.meta.url),
  ];
  let immutable: URL | undefined;
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory()) {
        immutable = candidate;
        break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (!immutable) {
    t.skip('no SvelteKit client JS built (run npm run build first)');
    return;
  }

  // SvelteKit emits entry/start + entry/app instead of Vite's main-*.js. Both
  // are fetched on the first page load; chunks/ and nodes/ hold lazy routes.
  async function sizes(dir: URL): Promise<{ entry: number; total: number }> {
    let entry = 0;
    let total = 0;
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = new URL(`${item.name}${item.isDirectory() ? '/' : ''}`, dir);
      if (item.isDirectory()) {
        const nested = await sizes(path);
        entry += nested.entry;
        total += nested.total;
      } else if (item.name.endsWith('.js')) {
        const size = (await stat(path)).size;
        total += size;
        if (dir.pathname.endsWith('/entry/')) entry += size;
      }
    }
    return { entry, total };
  }

  const { entry, total } = await sizes(immutable);
  assert.ok(entry > 0, `expected a client entry bundle under ${immutable.pathname}`);
  assert.ok(entry <= 200 * 1024, `initial entry grew past budget: ${entry} bytes`);
  // The budget counts lazy chunks too. MapLibre (engine + worker) is only
  // fetched when /maps opens, but it is still part of the shipped client JS.
  // omt-router adds the tile-graph A* fallback for /maps outside packed cities
  // (~606 KB minified / ~189 KB gzip), so the ceiling moved from 5 to 5.5 MiB.
  // Theia's OpenUI React island (@openuidev/intelligent-ui-library +
  // react/react-dom 19, ~2.8 MB minified) shipped with it in the same way:
  // entry stays ~12 KB and React loads only when a chat renders an openui
  // block, but the lazy chunks are shipped, so the ceiling moved to 8.5 MiB.
  assert.ok(total <= 8.5 * 1024 * 1024, `total client JS grew past budget: ${total} bytes`);
});

test('every env binding used in code exists in wrangler.toml (prod parity)', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const wrangler = await readFile(join(root, 'wrangler.toml'), 'utf8');
  const declared = new Set<string>();
  for (const m of wrangler.matchAll(/(?:binding|queue)\s*=\s*"([A-Z][A-Z0-9_]*)"/g)) declared.add(m[1]);
  for (const m of wrangler.matchAll(/(?:^|[\s[])name\s*=\s*"([A-Z][A-Z0-9_]*)"/gm)) declared.add(m[1]);
  for (const m of wrangler.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)\s*=/gm)) declared.add(m[1]);
  for (const m of wrangler.matchAll(/secret put ([A-Z][A-Z0-9_]*)/g)) declared.add(m[1]);

  // Test-only or gracefully-optional bindings: absent in production on purpose.
  const knownOptional = new Map<string, string>([
    ['DB_TEST', 'used only by the /api/test/reset helper'],
    ['HF_TOKEN', 'dataset export skips HuggingFace upload without it'],
    ['HF_REPO', 'dataset export skips HuggingFace upload without it'],
    ['EXPORT_BUCKET', 'dataset export artifact falls back when unset'],
    ['EXPORT_KV', 'dataset export artifact falls back when unset'],
    ['CROWD_NODE_ORIGINS', 'file-source CORS origins are optional for same-origin nodes'],
    ['VECTORIZE_WEB', 'web embeddings stay disabled until a dedicated index is created'],
    ['AUTH_AUTHORITY_MODE', 'opt-in only after the documented authentication migration'],
    ['AUTH_UI_ORIGIN', 'login UI origin defaults to https://auth.flaxia.app'],
    [
      'AP_ALLOWED_PRIVATE_PEERS',
      'only the federation test peer may be private; the variable is inert outside test and development',
    ],
    [
      'AP_DIRECT_DELIVERY',
      'only the federation test delivers without a queue; the variable is inert outside test and development',
    ],
  ]);

  async function walk(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
      if (e.isDirectory()) out.push(...(await walk(join(dir, e.name))));
      else if (e.name.endsWith('.ts')) out.push(join(dir, e.name));
    }
    return out;
  }
  const envNameConsts = new Map<string, string>();
  const used = new Map<string, Set<string>>();
  for (const f of await walk('functions')) {
    const src = await readFile(join(root, f), 'utf8');
    for (const m of src.matchAll(/export const ([A-Z][A-Z0-9_]*_ENV)\s*=\s*'([A-Z][A-Z0-9_]*)'/g)) {
      envNameConsts.set(m[1], m[2]);
    }
    const keys = new Set<string>();
    for (const m of src.matchAll(/(?:^|[^\w$.])(?:c\.env|env)\.([A-Z][A-Z0-9_]*)/g)) keys.add(m[1]);
    for (const m of src.matchAll(/env\[([A-Z][A-Z0-9_]*)\]/g)) {
      keys.add(envNameConsts.get(m[1]) ?? m[1]);
    }
    if (keys.size > 0) used.set(f, keys);
  }
  const missing: string[] = [];
  for (const [f, keys] of used) {
    for (const k of keys) {
      if (!declared.has(k) && !knownOptional.has(k)) missing.push(`${f}: ${k}`);
    }
  }
  assert.deepEqual(missing, [], 'env bindings used in code but missing from wrangler.toml');

  // DB_TEST must stay confined to the test-reset helper.
  const dbTestUsers = [...used].filter(([, keys]) => keys.has('DB_TEST')).map(([f]) => f);
  assert.deepEqual(dbTestUsers, ['functions/api/routes/tests.ts'], 'DB_TEST leaked outside the test helper');
});

test('cutover enables Auth authority in production and keeps local modes explicit', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const wrangler = await readFile(join(root, 'wrangler.toml'), 'utf8');
  assert.match(wrangler, /^\s*AUTH_AUTHORITY_MODE\s*=\s*"flaxia-auth"\s*$/m);

  const pkg = JSON.parse(await readFile(PKG_URL, 'utf8')) as { scripts: Record<string, string> };

  // `dev`, `dev:hot`, and `dev:guest` go through scripts/dev.mjs, which wires
  // the local flaxia-auth worker for the default flow and AUTH_AUTHORITY_MODE=off
  // for guests.
  for (const name of ['dev', 'dev:hot', 'dev:guest']) {
    assert.match(pkg.scripts[name], /node scripts\/dev\.mjs/, `${name} must use the dev orchestrator`);
  }
  const dev = await readFile(join(root, 'scripts/dev.mjs'), 'utf8');
  assert.match(dev, /AUTH_AUTHORITY_MODE=flaxia-auth/, 'default dev must use the local Auth worker');
  assert.match(dev, /AUTH_AUTHORITY_MODE=off/, 'guest dev must stay in legacy mode');

  // These scripts start only Flaxia, so they must not depend on a local Auth worker.
  for (const name of ['dev:api', 'dev:all', 'dev:test']) {
    assert.match(pkg.scripts[name], /AUTH_AUTHORITY_MODE=off/, `${name} must stay in legacy mode locally`);
  }
});

test('Cloudflare Pages serves postbuild static files without hitting the worker', async (t) => {
  const routesFile = new URL('../.svelte-kit/cloudflare/_routes.json', import.meta.url);
  let raw: string;
  try {
    raw = await readFile(routesFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      t.skip('skip: adapter-cloudflare output not built (run npm run build first)');
      return;
    }
    throw error;
  }
  const routes = JSON.parse(raw) as { exclude?: string[] };
  for (const pattern of ['/crowd/*', '/export-popup.html', '/export-popup', '/docs/index.json', '/404.html']) {
    assert.ok(routes.exclude?.includes(pattern), `_routes.json must exclude ${pattern} from the worker`);
  }
});

test('the AP queue worker has a single compatibility date', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const workerToml = await readFile(join(root, 'wrangler.worker.toml'), 'utf8');
  const match = workerToml.match(/^\s*compatibility_date\s*=\s*"([^"]+)"/m);
  assert.ok(match, 'wrangler.worker.toml must declare compatibility_date');
  assert.equal(match[1], '2026-06-02');

  // An override on the CLI would make production behave differently from
  // local `wrangler dev`, which is how dev-only federation flags used to leak.
  const deploy = await readFile(join(root, '.github/workflows/deploy.yml'), 'utf8');
  assert.doesNotMatch(deploy, /--compatibility-date/, 'the deploy workflow must not override the toml value');
  const doc = await readFile(DEPLOYMENT_DOC_URL, 'utf8');
  assert.doesNotMatch(doc, /--compatibility-date/, 'the deployment doc must not suggest an override');
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /--compatibility-date/, 'the README must not suggest an override');
});
