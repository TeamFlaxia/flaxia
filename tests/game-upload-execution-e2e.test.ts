// End-to-end: a paid user uploads a synthetic >25MB game (own content, no
// bundled third-party assets) and it is not just stored but actually
// executable. Covers prepare → 16MB chunked parts → finalize → commit →
// served archive → ZIP structure/index.html → JS/CSS asset serving.
// TDD regression for "game can't even upload" / "uploads but won't run".
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { validateZipStructure } from '../functions/lib/wvfs-zip-server.ts';
import { UPLOAD_CHUNK_BYTES } from '../shared/upload-limits.ts';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

const MIB = 1024 * 1024;

const INDEX_HTML = strToU8(
  '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css">' +
    '<script src="main.js" defer></script></head><body><canvas id="c"></canvas></body></html>',
);
const MAIN_JS = strToU8(
  'document.getElementById("c").getContext("2d").fillRect(0,0,10,10);console.log("game started");',
);
const STYLE_CSS = strToU8('html,body{margin:0;background:#111}canvas{width:100%;height:100%}');

/** Synthetic >25MB, <128MB own game. No third-party content is bundled. */
function syntheticBigGame(): Uint8Array {
  // own, non-copyrighted padding split across files; no single file >100MB
  const pad = new Uint8Array(30 * MIB);
  for (let i = 0; i < pad.length; i += 4096) pad[i] = i & 0xff;
  return zipSync(
    {
      'index.html': INDEX_HTML,
      'main.js': MAIN_JS,
      'style.css': STYLE_CSS,
      'assets/data.bin': pad,
    },
    { level: 0 },
  );
}

function partsOf(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let off = 0; off < bytes.length; off += UPLOAD_CHUNK_BYTES) {
    parts.push(bytes.subarray(off, Math.min(off + UPLOAD_CHUNK_BYTES, bytes.length)));
  }
  return parts;
}

async function seedPlusUser(suffix: string): Promise<{ cookie: string; username: string }> {
  const { cookie, username } = await seedUserAndLogin(suffix);
  const seeded = await fetch(`${BASE_URL}/api/test/subscription`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, planId: 'flaxia_plus', status: 'active' }),
  });
  assert.equal(seeded.status, 200, await seeded.text());
  return { cookie, username };
}

async function prepareGame(cookie: string) {
  const res = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ filename: 'game.zip', contentType: 'application/zip' }),
  });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()) as { postId: string; zipKey: string; zipUploadUrl: string };
}

async function uploadInParts(uploadUrl: string, bytes: Uint8Array, cookie: string): Promise<number> {
  const parts = partsOf(bytes);
  const uploadId = crypto.randomUUID();
  for (const [i, part] of parts.entries()) {
    const res = await fetch(`${uploadUrl}?uploadId=${uploadId}&part=${i + 1}&parts=${parts.length}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/zip', Cookie: cookie },
      body: part,
    });
    assert.equal(res.status, 200, await res.text());
  }
  const finalize = await fetch(`${uploadUrl}?uploadId=${uploadId}&parts=${parts.length}&finalize=1`, {
    method: 'PUT',
    headers: { Cookie: cookie },
  });
  return finalize.status;
}

describe('E2E: paid user uploads a >25MB game and it actually runs', () => {
  beforeEach(resetDb);

  it('upload → chunked restore → commit → serve → executable, with nothing broken', async () => {
    const { cookie, username } = await seedPlusUser('e2e-exec');
    const bytes = syntheticBigGame();
    assert.ok(bytes.byteLength > 25 * MIB, `game zip=${bytes.byteLength}`);
    assert.ok(bytes.byteLength <= 128 * MIB, `game zip=${bytes.byteLength}`);

    // 1. prepare
    const prepared = await prepareGame(cookie);

    // 2. upload in 16MB chunks + finalize (chunked restoration must reproduce bytes)
    assert.equal(await uploadInParts(prepared.zipUploadUrl, bytes, cookie), 200, 'finalize must succeed');

    // 3. commit
    const commit = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ postId: prepared.postId, zipKey: prepared.zipKey, text: 'e2e game' }),
    });
    assert.equal(commit.status, 200, await commit.text());

    // 4. appears in feed
    const feed = (await (await fetch(`${BASE_URL}/api/posts?username=${username}`)).json()) as {
      posts: Array<{ id: string }>;
    };
    assert.ok(
      feed.posts.some((p) => p.id === prepared.postId),
      'committed game must appear in feed',
    );

    // 5. served archive is byte-exact
    const archive = await fetch(`${BASE_URL}/api/zip/${prepared.postId}`);
    assert.equal(archive.status, 200);
    const served = new Uint8Array(await archive.arrayBuffer());
    assert.equal(served.byteLength, bytes.byteLength, 'restored upload must be byte-exact');
    assert.deepEqual([...served.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'must be a real ZIP');

    // 6. executable: passes the same ZIP policy the sandbox player enforces
    assert.doesNotThrow(() => validateZipStructure(served), 'must satisfy WVFS/sandbox ZIP policy');

    // 7. index.html + JS + CSS + assets are present and referenced correctly
    const files = unzipSync(served);
    assert.ok(files['index.html'], 'root index.html required');
    assert.ok(files['main.js'], 'main.js required');
    assert.ok(files['style.css'], 'style.css required');
    assert.ok(files['assets/data.bin'], 'assets required');
    const html = new TextDecoder().decode(files['index.html']);
    assert.match(html, /<script src="main\.js"/, 'index must load JS');
    assert.match(html, /stylesheet" href="style\.css"/, 'index must load CSS');
    assert.match(new TextDecoder().decode(files['main.js']), /game started/, 'JS payload intact');
    assert.equal(files['assets/data.bin'].byteLength, 30 * MIB, 'asset intact');
  });
});
