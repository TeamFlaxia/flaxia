// Dropzone validation logic (src/lib/upload/dropzone.ts), modelled on
// react-dropzone's accepted/rejected contract.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileMatchesAccept, validateDropFiles } from '../src/lib/upload/dropzone.ts';

function file(name: string, type = '', bytes = 4): File {
  return new File(['x'.repeat(bytes)], name, { type });
}

describe('fileMatchesAccept', () => {
  it('matches by extension case-insensitively', () => {
    assert.equal(fileMatchesAccept(file('game.ZIP'), '.zip,.html'), true);
    assert.equal(fileMatchesAccept(file('game.exe'), '.zip,.html'), false);
  });

  it('matches by MIME wildcard and exact type', () => {
    assert.equal(fileMatchesAccept(file('a.png', 'image/png'), 'image/*'), true);
    assert.equal(fileMatchesAccept(file('a.png', 'image/png'), 'image/jpeg'), false);
    assert.equal(fileMatchesAccept(file('a.txt', 'text/plain'), '.txt, text/plain'), true);
  });

  it('matches everything when accept is empty', () => {
    assert.equal(fileMatchesAccept(file('anything.bin'), undefined), true);
    assert.equal(fileMatchesAccept(file('anything.bin'), ''), true);
  });
});

describe('validateDropFiles', () => {
  it('accepts files within all limits', async () => {
    const a = file('a.zip');
    const b = file('b.html');
    const out = await validateDropFiles([a, b], { accept: '.zip,.html', maxSize: 100 });
    assert.deepEqual(out.acceptedFiles, [a, b]);
    assert.deepEqual(out.fileRejections, []);
  });

  it('rejects with coded reasons in check order', async () => {
    const wrongType = file('a.exe');
    const tooLarge = file('b.zip', '', 500);
    const out = await validateDropFiles([wrongType, tooLarge], { accept: '.zip', maxSize: 100 });
    assert.deepEqual(out.acceptedFiles, []);
    assert.deepEqual(
      out.fileRejections.map((r) => r.code),
      ['invalid-type', 'file-too-large'],
    );
    assert.equal(out.fileRejections[0]?.file, wrongType);
  });

  it('enforces maxFiles against the current count', async () => {
    const files = [file('a.zip'), file('b.zip')];
    const out = await validateDropFiles(files, { maxFiles: 3, currentCount: 2 });
    assert.equal(out.acceptedFiles.length, 1);
    assert.deepEqual(
      out.fileRejections.map((r) => r.code),
      ['too-many-files'],
    );
  });

  it('treats multiple=false as a capacity of one', async () => {
    const out = await validateDropFiles([file('a.zip'), file('b.zip')], { multiple: false });
    assert.equal(out.acceptedFiles.length, 1);
    assert.equal(out.fileRejections[0]?.code, 'too-many-files');
  });

  it('runs a custom validator and surfaces its code', async () => {
    const sync = await validateDropFiles([file('a.zip')], {
      validator: (f) => (f.name.includes('bad') ? 'invalid-type' : null),
    });
    assert.equal(sync.acceptedFiles.length, 1);

    const bad = file('bad.zip');
    const asyncOut = await validateDropFiles([bad], {
      validator: async () => 'invalid-type',
    });
    assert.deepEqual(asyncOut.fileRejections, [{ file: bad, code: 'invalid-type' }]);
  });
});
