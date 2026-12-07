// HTTP Range parsing for the Computers distro image endpoint.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseByteRange } from '../src/lib/computers/image-range.ts';

const SIZE = 1000;

describe('parseByteRange', () => {
  it('ignores a missing header, another unit or a multi-range request', () => {
    assert.equal(parseByteRange(null, SIZE), null);
    assert.equal(parseByteRange('items=0-10', SIZE), null);
    assert.equal(parseByteRange('bytes=0-10,20-30', SIZE), null);
  });

  it('parses a closed range', () => {
    assert.deepEqual(parseByteRange('bytes=0-99', SIZE), { offset: 0, length: 100 });
    assert.deepEqual(parseByteRange('bytes=100-199', SIZE), { offset: 100, length: 100 });
  });

  it('parses an open-ended range to the end of the object', () => {
    assert.deepEqual(parseByteRange('bytes=900-', SIZE), { offset: 900, length: 100 });
  });

  it('clamps an end beyond the object size', () => {
    assert.deepEqual(parseByteRange('bytes=900-9999', SIZE), { offset: 900, length: 100 });
  });

  it('parses a suffix range', () => {
    assert.deepEqual(parseByteRange('bytes=-100', SIZE), { offset: 900, length: 100 });
    assert.deepEqual(parseByteRange('bytes=-9999', SIZE), { offset: 0, length: SIZE });
  });

  it('rejects unsatisfiable ranges', () => {
    assert.equal(parseByteRange('bytes=1000-1001', SIZE), 'invalid');
    assert.equal(parseByteRange('bytes=200-100', SIZE), 'invalid');
    assert.equal(parseByteRange('bytes=-0', SIZE), 'invalid');
    assert.equal(parseByteRange('bytes=-', SIZE), 'invalid');
    assert.equal(parseByteRange('bytes=0-10', 0), 'invalid');
  });
});
