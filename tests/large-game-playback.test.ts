// Regression: paid (Flaxia+) plans allow 128 MB games, but playback used to
// reject anything over 25 MB (sandbox preview) or over 100 MB extracted
// (game-loader / legacy). A ~123 MB game like FlaxiaSurvivor could not start,
// JS never loaded, and index.html could not be inspected.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { validateZipStructure } from '../functions/lib/wvfs-zip-server.ts';
import { MAX_TOTAL_BYTES, MAX_ZIP_BYTES, validateFiles } from '../sandbox/game-loader/protocol.js';
import { isSandboxZipPreviewMessage, MAX_SANDBOX_ZIP_PREVIEW_BYTES } from '../sandbox/zip-preview-protocol.js';
import { PLUS_UPLOAD_MAX_BYTES } from '../shared/upload-limits.ts';
import { ZIP_MAX_TOTAL_SIZE } from '../shared/zip-constants.ts';
import { validateZipLegacy } from '../src/lib/zip-executor.ts';

const MIB = 1024 * 1024;

/** A realistic >25MB, <128MB game: root index.html + JS + large assets. */
function makeBigGameZip(): Uint8Array {
  // ~120 MB extracted total, no single file >100MB (a ~123 MB game like
  // FlaxiaSurvivor splits assets across many small files); kept uncompressed.
  const assetA = new Uint8Array(60 * MIB);
  const assetB = new Uint8Array(60 * MIB);
  // non-uniform so it is not trivially a "deflate bomb"
  for (let i = 0; i < assetA.length; i += 997) assetA[i] = i & 0xff;
  for (let i = 0; i < assetB.length; i += 991) assetB[i] = i & 0xff;
  return zipSync(
    {
      'index.html': new TextEncoder().encode(
        '<!doctype html><html><head><script src="main.js"></script></head><body></body></html>',
      ),
      'main.js': new TextEncoder().encode('console.log("js loaded");'),
      'asset-a.bin': assetA,
      'asset-b.bin': assetB,
    },
    { level: 0 },
  );
}

const bigZip = makeBigGameZip();
const bigZipBytes = bigZip.byteLength;

function extractedTotal(zip: Uint8Array): number {
  const files = unzipSync(zip);
  let total = 0;
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    total += data.byteLength;
  }
  return total;
}

describe('paid-plan >25MB games can start', () => {
  it('game really is >25MB and <128MB', () => {
    assert.ok(bigZipBytes > 25 * MIB, `zip=${bigZipBytes}`);
    assert.ok(bigZipBytes <= PLUS_UPLOAD_MAX_BYTES, `zip=${bigZipBytes}`);
  });

  it('sandbox-preview ceiling covers the paid 128MB plan', () => {
    assert.ok(MAX_SANDBOX_ZIP_PREVIEW_BYTES >= PLUS_UPLOAD_MAX_BYTES);
  });

  it('sandbox-preview accepts a >25MB game for inspection + JS', () => {
    const msg = {
      type: 'EXECUTE_ZIP',
      postId: 'poc-game',
      zipData: bigZip.buffer.slice(bigZip.byteOffset, bigZip.byteOffset + bigZip.byteLength),
    };
    assert.equal(isSandboxZipPreviewMessage(msg), true);
  });

  it('sandbox-preview still rejects zips above its ceiling', () => {
    const tooBig = new ArrayBuffer(MAX_SANDBOX_ZIP_PREVIEW_BYTES + 1);
    assert.equal(isSandboxZipPreviewMessage({ type: 'EXECUTE_ZIP', postId: 'poc-game', zipData: tooBig }), false);
  });
});

describe('playback totals are not stuck at 100MB', () => {
  it('game totals are over 100MB but under 128MB', () => {
    const total = extractedTotal(bigZip);
    assert.ok(total > 100 * MIB, `total=${total}`);
    assert.ok(total <= 128 * MIB, `total=${total}`);
  });

  it('game-loader expanded-total cap covers a 128MB game', () => {
    assert.ok(MAX_TOTAL_BYTES >= MAX_ZIP_BYTES);
  });

  it('game-loader validateFiles accepts a >100MB extracted game', () => {
    const total = extractedTotal(bigZip);
    assert.ok(total > 100 * MIB);
    const files = Object.entries(unzipSync(bigZip))
      .filter(([p]) => !p.endsWith('/'))
      .map(([path, bytes]) => ({
        path,
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }));
    assert.doesNotThrow(() => validateFiles(files));
  });

  it('legacy validateZipLegacy accepts a >100MB extracted game', async () => {
    await assert.doesNotReject(
      validateZipLegacy(bigZip.buffer.slice(bigZip.byteOffset, bigZip.byteOffset + bigZip.byteLength) as ArrayBuffer),
    );
  });

  it('legacy expanded-total uses shared ZIP_MAX_TOTAL_SIZE', () => {
    assert.ok(ZIP_MAX_TOTAL_SIZE >= 512 * MIB);
  });

  it('WVFS still accepts the game', () => {
    assert.doesNotThrow(() => validateZipStructure(bigZip));
  });
});
