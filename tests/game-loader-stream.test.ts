import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import { streamArchive, unzipArchive } from '../src/lib/game-loader-unzip.ts';

const encode = (text: string) => new TextEncoder().encode(text);

function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
}

function sampleZip(): Uint8Array {
  return zipSync({
    'index.html': encode('<html><script src="js/game.js"></script></html>'),
    'js/game.js': encode('console.log("game")'),
    'assets/data.json': encode('{"ok":true}'),
    'assets/image.png': new Uint8Array([137, 80, 78, 71]),
  });
}

test('streamArchive expands files progressively and resolves the entry point', async () => {
  const files: { path: string; bytes: ArrayBuffer }[] = [];
  const entry = await streamArchive(chunked(sampleZip(), 7), (file) => files.push(file));
  assert.equal(entry, 'index.html');
  assert.deepEqual(files.map((file) => file.path).sort(), [
    'assets/data.json',
    'assets/image.png',
    'index.html',
    'js/game.js',
  ]);
  const html = files.find((file) => file.path === 'index.html');
  assert.equal(new TextDecoder().decode(html?.bytes), '<html><script src="js/game.js"></script></html>');
});

test('streamArchive and unzipArchive agree on the expanded archive', async () => {
  const oneShot = unzipArchive(sampleZip().buffer as ArrayBuffer);
  const streamed: { path: string; bytes: ArrayBuffer }[] = [];
  await streamArchive(chunked(sampleZip(), 64), (file) => streamed.push(file));
  assert.deepEqual(streamed.map((file) => file.path).sort(), oneShot.files.map((file) => file.path).sort());
  for (const file of oneShot.files) {
    const match = streamed.find((candidate) => candidate.path === file.path);
    assert.deepEqual(new Uint8Array(match?.bytes ?? new ArrayBuffer(0)), new Uint8Array(file.bytes));
  }
});

test('streamArchive ignores directory entries', async () => {
  const zip = zipSync({ 'assets/': new Uint8Array(0), 'index.html': encode('ok') });
  const files: { path: string }[] = [];
  assert.equal(await streamArchive(chunked(zip, 5), (file) => files.push(file)), 'index.html');
  assert.deepEqual(
    files.map((file) => file.path),
    ['index.html'],
  );
});

test('streamArchive rejects a truncated archive when the declared length is known', async () => {
  const zip = zipSync({ 'index.html': encode('ok') });
  const view = new DataView(zip.buffer, zip.byteOffset);
  // Cut exactly before the central directory: the last entry is complete, so
  // only the declared length can detect the missing tail.
  const cdOffset = view.getUint32(zip.length - 22 + 16, true);
  const truncated = zip.slice(0, cdOffset);
  assert.equal(await streamArchive(chunked(truncated, 5), () => {}), 'index.html');
  await assert.rejects(
    streamArchive(chunked(truncated, 5), () => {}, { expectedBytes: zip.length }),
    /incomplete/,
  );
});

test('streamArchive counts directory entries toward the file cap', async () => {
  const entries: Record<string, Uint8Array> = { 'index.html': encode('ok') };
  for (let index = 0; index < 1025; index += 1) entries[`dir-${index}/`] = new Uint8Array(0);
  await assert.rejects(
    streamArchive(chunked(zipSync(entries), 4096), () => {}),
    /Too many ZIP entries/,
  );
});

test('streamArchive applies the archive policy to streamed entries', async () => {
  const cases: [Record<string, Uint8Array>, RegExp][] = [
    [{ '../evil.html': encode('x') }, /Unsupported ZIP path or file type/],
    [{ 'game.exe': encode('x') }, /Unsupported ZIP path or file type/],
    [{ 'main.html': encode('x') }, /No index\.html found/],
  ];
  for (const [entries, expected] of cases) {
    await assert.rejects(
      streamArchive(chunked(zipSync(entries), 9), () => {}),
      expected,
    );
  }
});
