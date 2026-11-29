// Behavioural tests for the remote-post text fold. The Svelte component is
// compiled to the client runtime on the fly and mounted in happy-dom so the
// toggle, the accessible state and the visible text are exercised for real.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { foldRemoteText, isRemotePost, REMOTE_TEXT_PREVIEW_LENGTH } from '../shared/post-text.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const loader = `
import { readFileSync } from 'node:fs';
import { compile } from 'file://${ROOT}/node_modules/svelte/src/compiler/index.js';
const CLIENT_SVELTE = 'file://${ROOT}/node_modules/svelte/src/index-client.js';
const STUB_APP = 'data:text/javascript,' + encodeURIComponent([
  "export const goto = async () => {};",
  "export const preloadCode = async () => {};",
  "export const preloadData = async () => {};",
  "export const invalidateAll = async () => {};",
  "export const page = {};",
  "export const browser = false;",
  "export const dev = false;",
  "export const env = {};",
].join('\\n'));
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('$app/')) return { url: STUB_APP, shortCircuit: true };
  if (specifier === 'svelte') return { url: CLIENT_SVELTE, shortCircuit: true };
  if (specifier === 'svelte/legacy') return { url: 'file://${ROOT}/node_modules/svelte/src/legacy/legacy-client.js', shortCircuit: true };
  if (specifier === 'svelte/store') return { url: 'file://${ROOT}/node_modules/svelte/src/store/index-client.js', shortCircuit: true };
  if (specifier === 'svelte/reactivity') return { url: 'file://${ROOT}/node_modules/svelte/src/reactivity/index-client.js', shortCircuit: true };
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('.svelte')) {
    const source = readFileSync(new URL(url), 'utf8');
    const { js } = compile(source, { filename: url, generate: 'client', dev: false });
    return { format: 'module', source: js.code, shortCircuit: true };
  }
  return nextLoad(url, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(loader));

const win = new Window({ url: 'https://flaxia.test/' });
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = win;
globals.document = win.document;
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globals) continue;
  try {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  } catch {}
}
globals.requestAnimationFrame = win.requestAnimationFrame.bind(win);
globals.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
globals.Event = win.Event;
globals.CustomEvent = win.CustomEvent;
globals.MouseEvent = win.MouseEvent;

// The i18n module reads the SSR-inlined locale at import time. Provide the real
// Japanese strings so the assertions cover the translations, not a fallback key.
const ja = JSON.parse(await read('public/locales/ja.json')) as Record<string, string>;
const en = JSON.parse(await read('public/locales/en.json')) as Record<string, string>;
(win as unknown as { __FLAXIA_LOCALE__: unknown }).__FLAXIA_LOCALE__ = {
  locale: 'ja',
  strings: ja,
  fallback: en,
};

const client = (await import(pathToFileURL(join(ROOT, 'node_modules/svelte/src/index-client.js')).href)) as {
  mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
  unmount: (instance: unknown) => void;
};
const { default: PostText } = (await import(pathToFileURL(join(ROOT, 'src/lib/svelte/PostText.svelte')).href)) as {
  default: unknown;
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
// The rich-text pipeline wraps the body in a paragraph, which adds a trailing
// newline to textContent; compare the visible characters, not that wrapper.
const renderedText = (root: Element): string =>
  (root.querySelector('.post-text')?.textContent ?? '').replace(/\n+$/, '');

async function mountText(
  text: string,
  foldRemote: boolean,
  extras: { postId?: string; apObjectId?: string; remoteTextComplete?: boolean } = {},
): Promise<{ root: Element; done: () => void }> {
  const root = win.document.createElement('div');
  win.document.body.append(root);
  const instance = client.mount(PostText, { target: root, props: { text, foldRemote, ...extras } });
  return {
    root,
    done: () => {
      client.unmount(instance);
      root.remove();
    },
  };
}

describe('remote post text fold', () => {
  it('shows only the first 200 characters until the reader expands a remote post', async () => {
    const body = `${'あ'.repeat(200)}${'い'.repeat(120)}`;
    const page = await mountText(body, true);
    try {
      const button = page.root.querySelector('button.post-text-fold-toggle');
      assert.ok(button, 'a long remote post must have a toggle');
      assert.equal(button.getAttribute('type'), 'button');
      assert.equal(button.getAttribute('aria-expanded'), 'false');
      assert.equal(button.textContent?.trim(), ja.post_text_continue);
      assert.equal(renderedText(page.root), 'あ'.repeat(200));

      button.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      assert.equal(renderedText(page.root), body);
      assert.equal(button.getAttribute('aria-expanded'), 'true');
      assert.equal(button.textContent?.trim(), ja.post_text_show_less);

      button.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      assert.equal(renderedText(page.root), 'あ'.repeat(200));
      assert.equal(button.getAttribute('aria-expanded'), 'false');
    } finally {
      page.done();
    }
  });

  it('leaves short remote posts and all local posts on the existing path', async () => {
    for (const [text, foldRemote] of [
      ['short remote note', true],
      [`${'x'.repeat(250)}`, false],
    ] as const) {
      const page = await mountText(text, foldRemote);
      try {
        assert.equal(page.root.querySelector('button.post-text-fold-toggle'), null);
        assert.equal(renderedText(page.root), text);
      } finally {
        page.done();
      }
    }
  });

  it('never renders remote markup as HTML in the folded text', async () => {
    const body = `${'a'.repeat(200)}<script>alert(1)</script>`;
    const page = await mountText(body, true);
    try {
      assert.equal(renderedText(page.root), 'a'.repeat(200));
      assert.equal(page.root.querySelector('script'), null);
      page.root.querySelector('button')?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      assert.equal(page.root.querySelector('script'), null);
      assert.match(renderedText(page.root), /alert\(1\)/);
    } finally {
      page.done();
    }
  });
});

describe('browser-only remote note fetch', () => {
  it('fetches the full Note on expand and never persists it on the server', async () => {
    const objectUrl = 'https://remote.example/users/bob/statuses/1';
    const stored = 'あ'.repeat(200);
    const full = `${stored}${'い'.repeat(120)}`;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ type: 'Note', content: `<p>${full}</p><script>alert(1)</script>` }), {
        status: 200,
        headers: { 'content-type': 'application/activity+json' },
      });
    };
    const page = await mountText(stored, true, { postId: 'remote-fetch-1', apObjectId: objectUrl });
    try {
      const toggle = page.root.querySelector('button.post-text-fold-toggle');
      assert.ok(toggle, 'a fetched-preview post must keep the fold toggle');
      assert.equal(renderedText(page.root), stored, 'the stored preview renders before any fetch');
      assert.equal(calls.length, 0, 'nothing is fetched during SSR/hydration');

      toggle.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      await tick();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, objectUrl);
      const headers = calls[0].init?.headers as Record<string, string>;
      assert.equal(headers.Accept, 'application/activity+json, application/ld+json');
      assert.equal(renderedText(page.root), full, 'expand shows the fetched plain text');
      assert.doesNotMatch(renderedText(page.root), /<script|alert\(1\)/, 'fetched HTML stays sanitized');

      toggle.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      toggle.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      await tick();
      assert.equal(calls.length, 1, 'the same post must not be fetched twice');
      assert.equal(renderedText(page.root), full);
    } finally {
      globalThis.fetch = originalFetch;
      page.done();
    }

    // The server may hydrate in the response, but it must never write it.
    const helper = await read('functions/lib/activitypub/remote-note-text.ts');
    assert.doesNotMatch(helper, /kvCacheSet\s*\(|\.prepare\s*\(|\bINSERT\b|\bUPDATE\b/);
    for (const file of ['functions/api/routes/posts/helpers.ts', 'functions/api/feed-enrichment.ts']) {
      const source = await read(file);
      assert.match(source, /hydrateRemotePostTexts/, `${file} must hydrate remote text on the server`);
    }
  });

  it('skips the browser fetch when the API already supplied the full Note', async () => {
    const stored = 'あ'.repeat(200);
    const full = `${stored}${'い'.repeat(120)}`;
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      throw new Error('the browser must not fetch a hydrated Note');
    }) as typeof fetch;
    const page = await mountText(full, true, {
      postId: 'hydrated-1',
      apObjectId: 'https://remote.example/users/bob/statuses/1',
      remoteTextComplete: true,
    });
    try {
      assert.equal(renderedText(page.root), stored, 'the fold still previews the hydrated body');
      // The server really supplies the full body in `text`, not the preview.
      const toggle = page.root.querySelector('button.post-text-fold-toggle');
      assert.ok(toggle);
      toggle.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      await tick();
      assert.equal(calls, 0, 'no browser request may be made for a server-hydrated post');
      assert.equal(renderedText(page.root), full, 'expanding reveals the body from the API response');
    } finally {
      globalThis.fetch = originalFetch;
      page.done();
    }
  });

  it('keeps the stored preview when the browser fetch is blocked', async () => {
    const objectUrl = 'https://remote.example/users/bob/statuses/2';
    const stored = 'い'.repeat(200);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const page = await mountText(stored, true, { postId: 'remote-fetch-2', apObjectId: objectUrl });
    try {
      const toggle = page.root.querySelector('button.post-text-fold-toggle');
      assert.ok(toggle);
      toggle.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await tick();
      await tick();
      assert.equal(renderedText(page.root), stored, 'a CORS/network failure must leave the preview in place');
      assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    } finally {
      globalThis.fetch = originalFetch;
      page.done();
    }
  });

  it('never fetches for local posts or remote posts without an object URL', async () => {
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      return new Response('{}', { status: 200 });
    };
    const local = await mountText('x'.repeat(250), false, { postId: 'local-no-fetch' });
    const remote = await mountText('y'.repeat(200), true, { postId: 'remote-no-url' });
    try {
      assert.equal(local.root.querySelector('button.post-text-fold-toggle'), null);
      for (const page of [local, remote]) {
        page.root.querySelector('button')?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      }
      await tick();
      await tick();
      assert.deepEqual(calls, []);
    } finally {
      globalThis.fetch = originalFetch;
      local.done();
      remote.done();
    }
  });
});

describe('fold helpers and translations', () => {
  it('folds by character count without splitting surrogate pairs', () => {
    assert.equal(foldRemoteText('a'.repeat(REMOTE_TEXT_PREVIEW_LENGTH)), null);
    const plain = foldRemoteText(`${'a'.repeat(200)}rest`);
    assert.equal(plain?.preview, 'a'.repeat(200));
    assert.equal(plain?.rest, 'rest');
    const emoji = foldRemoteText(`${'a'.repeat(199)}😀rest`);
    assert.equal(emoji?.preview, `${'a'.repeat(199)}😀`);
    assert.equal(emoji?.rest, 'rest');
  });

  it('detects remote posts from either the federation flag or actor id', () => {
    assert.equal(isRemotePost({ is_remote: true }), true);
    assert.equal(isRemotePost({ is_remote: 1 }), true);
    assert.equal(isRemotePost({ actor_id: 'https://remote.example/users/alice' }), true);
    assert.equal(isRemotePost({ is_remote: false, actor_id: null }), false);
  });

  it('defines both toggle labels in Japanese and English', async () => {
    for (const [locale, data] of [
      ['ja', ja],
      ['en', en],
    ] as const) {
      assert.ok(data.post_text_continue, `${locale} must translate post_text_continue`);
      assert.ok(data.post_text_show_less, `${locale} must translate post_text_show_less`);
    }
    assert.equal(ja.post_text_continue, '続き');
    assert.equal(en.post_text_continue, 'Continue reading');
    const source = await read('src/lib/svelte/PostText.svelte');
    assert.match(source, /t\('post_text_continue'\)/);
    assert.match(source, /t\('post_text_show_less'\)/);
    assert.doesNotMatch(source, /innerHTML/, 'the fold must not introduce innerHTML for dynamic text');
  });
});
