import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type ClipboardDataLike,
  extractPastedImageFiles,
  GIF_ACCEPT,
  isGifFile,
  isImageFile,
} from '../src/lib/composer/gif-attach.ts';

function makeFile(name: string, type: string, size = 4, lastModified = 1): File {
  return new File([new Uint8Array(size)], name, { type, lastModified });
}

describe('gif attachment helpers', () => {
  it('exposes the direct GIF picker accept list', () => {
    assert.equal(GIF_ACCEPT, '.gif,image/gif');
  });

  describe('isGifFile', () => {
    it('detects GIFs by MIME type', () => {
      assert.equal(isGifFile({ type: 'image/gif', name: 'cat.bin' }), true);
      assert.equal(isGifFile({ type: 'IMAGE/GIF', name: 'cat.bin' }), true);
    });

    it('detects GIFs by extension regardless of case or MIME', () => {
      assert.equal(isGifFile({ type: '', name: 'cat.gif' }), true);
      assert.equal(isGifFile({ type: '', name: 'CAT.GIF' }), true);
      assert.equal(isGifFile({ name: 'party.GiF' }), true);
      assert.equal(isGifFile({ type: 'application/octet-stream', name: 'cat.gif' }), true);
    });

    it('rejects non-GIF files', () => {
      assert.equal(isGifFile({ type: 'image/png', name: 'cat.png' }), false);
      assert.equal(isGifFile({ type: 'video/mp4', name: 'cat.mp4' }), false);
      assert.equal(isGifFile({ type: '', name: 'gif' }), false);
      assert.equal(isGifFile({ type: '', name: 'gif.txt' }), false);
      assert.equal(isGifFile({}), false);
    });
  });

  describe('isImageFile', () => {
    it('accepts image MIME types and GIFs without a MIME type', () => {
      assert.equal(isImageFile({ type: 'image/png', name: 'shot.png' }), true);
      assert.equal(isImageFile({ type: 'image/webp', name: 'a.webp' }), true);
      assert.equal(isImageFile({ type: '', name: 'animated.gif' }), true);
      assert.equal(isImageFile({ type: 'text/plain', name: 'notes.txt' }), false);
      assert.equal(isImageFile({ type: 'video/mp4', name: 'clip.mp4' }), false);
    });
  });

  describe('extractPastedImageFiles', () => {
    const gif = makeFile('cat.gif', 'image/gif');
    const png = makeFile('shot.png', 'image/png');
    const txt = makeFile('notes.txt', 'text/plain');

    it('returns an empty list for missing or empty clipboards', () => {
      assert.deepEqual(extractPastedImageFiles(null), []);
      assert.deepEqual(extractPastedImageFiles(undefined), []);
      assert.deepEqual(extractPastedImageFiles({}), []);
      assert.deepEqual(extractPastedImageFiles({ files: [], items: [] }), []);
    });

    it('keeps image files from clipboardData.files and drops non-images', () => {
      const clipboard: ClipboardDataLike = { files: [gif, txt, png] };
      assert.deepEqual(extractPastedImageFiles(clipboard), [gif, png]);
    });

    it('reads image files from clipboardData.items with getAsFile', () => {
      const clipboard: ClipboardDataLike = {
        items: [
          { kind: 'file', getAsFile: () => gif },
          { kind: 'string', getAsFile: () => png },
          { kind: 'file', getAsFile: () => null },
          { kind: 'file' },
          { kind: 'file', getAsFile: () => txt },
          { kind: 'file', getAsFile: () => png },
        ],
      };
      assert.deepEqual(extractPastedImageFiles(clipboard), [gif, png]);
    });

    it('deduplicates the same file across files and items', () => {
      const clipboard: ClipboardDataLike = {
        files: [gif],
        items: [{ kind: 'file', getAsFile: () => gif }],
      };
      assert.deepEqual(extractPastedImageFiles(clipboard), [gif]);
    });

    it('ignores text-only clipboards so normal text paste still works', () => {
      const clipboard: ClipboardDataLike = {
        files: [],
        items: [{ kind: 'string', getAsFile: () => null }],
      };
      assert.deepEqual(extractPastedImageFiles(clipboard), []);
    });

    it('drops duplicate image metadata from repeated paste entries', () => {
      const duplicate = makeFile('shot.png', 'image/png', 4, 1);
      const clipboard: ClipboardDataLike = { files: [png, duplicate] };
      assert.equal(extractPastedImageFiles(clipboard).length, 1);
    });
  });
});
