// OGP regression tests: every route that owns its social head must emit the
// required Open Graph properties, and og:image must keep the R2 key path
// intact so /api/images/* can resolve it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { ogImageUrl } from '../src/lib/og-image.ts';

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

// Routes/components that render their own OGP head instead of the layout default.
const OGP_OWNERS = [
  'src/routes/+layout.svelte',
  'src/routes/thread/[id]/+page.svelte',
  'src/routes/users/[username]/+page.svelte',
  'src/routes/arcade/+page.svelte',
  'src/routes/arcade/[id]/+page.svelte',
  'src/lib/svelte/DocsPage.svelte',
  'src/lib/svelte/LegalPage.svelte',
  'src/lib/svelte/AboutUsPage.svelte',
  'src/lib/svelte/DownloadPage.svelte',
];

test('og:image keeps the R2 key path intact', () => {
  assert.equal(ogImageUrl('https://flaxia.app', 'gif/abc.png'), 'https://flaxia.app/api/images/gif/abc.png');
  assert.equal(ogImageUrl('https://flaxia.app', 'avatars/u1.webp'), 'https://flaxia.app/api/images/avatars/u1.webp');
  assert.doesNotMatch(ogImageUrl('https://flaxia.app', 'gif/abc.png'), /%2F/i);
});

test('every route that owns its head emits og:type and og:image', async () => {
  for (const path of OGP_OWNERS) {
    const source = await read(path);
    assert.match(source, /property="og:type"/, `${path} must emit og:type`);
    assert.match(source, /property="og:image"/, `${path} must emit og:image`);
  }
});

test('each OGP owner emits the full Open Graph and Twitter set exactly once', async () => {
  const properties = ['og:type', 'og:title', 'og:description', 'og:url', 'og:image'];
  const names = ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'];
  for (const path of OGP_OWNERS) {
    const source = await read(path);
    for (const property of properties) {
      const count = source.match(new RegExp(`property="${property}"`, 'g'))?.length ?? 0;
      assert.equal(count, 1, `${path} must emit ${property} exactly once`);
    }
    for (const name of names) {
      const count = source.match(new RegExp(`name="${name}"`, 'g'))?.length ?? 0;
      assert.equal(count, 1, `${path} must emit ${name} exactly once`);
    }
  }
});

test('og:type matches the page kind', async () => {
  const expected: Record<string, string> = {
    'src/routes/+layout.svelte': 'website',
    'src/routes/thread/[id]/+page.svelte': 'article',
    'src/routes/users/[username]/+page.svelte': 'profile',
    'src/routes/arcade/+page.svelte': 'website',
    'src/routes/arcade/[id]/+page.svelte': 'article',
    'src/lib/svelte/DocsPage.svelte': 'article',
    'src/lib/svelte/LegalPage.svelte': 'article',
    'src/lib/svelte/AboutUsPage.svelte': 'website',
    'src/lib/svelte/DownloadPage.svelte': 'website',
  };
  for (const [path, type] of Object.entries(expected)) {
    const source = await read(path);
    assert.match(source, new RegExp(`property="og:type"\\s+content="${type}"`), `${path} must use og:type ${type}`);
  }
});

test('og:image never percent-encodes the whole media key', async () => {
  for (const path of OGP_OWNERS) {
    const source = await read(path);
    assert.doesNotMatch(source, /api\/images\/\$\{encodeURIComponent/, `${path} must not encode the whole R2 key`);
  }
});

test('post OGP falls back to the logo, never to the author avatar', async () => {
  const source = await read('src/routes/thread/[id]/+page.svelte');
  const block = source.match(/const ogImage = \$derived\.by\(\(\) => \{([\s\S]*?)\n\}\);/)?.[1] ?? '';
  assert.ok(block, 'thread page must define its og:image');
  assert.match(block, /DEFAULT_OG_IMAGE/, 'a post without image media must share the logo card');
  assert.doesNotMatch(block, /avatar_key/, 'an avatar must not be blown up into the share card');
});

test('app.html carries the static site-wide social tags without a title', async () => {
  const source = await read('src/app.html');
  assert.match(source, /property="og:site_name"/);
  assert.match(source, /name="twitter:site"/);
  assert.doesNotMatch(source, /property="og:title"/);
});
