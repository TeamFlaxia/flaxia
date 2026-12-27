// Theia image byte-range parsing (same RFC 9110 semantics as the old proxy).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseByteRange } from '../src/lib/theia/range.ts';

describe('parseByteRange', () => {
  it('ignores absent, other-unit and multi-range headers', () => {
    assert.equal(parseByteRange(null, 100), null);
    assert.equal(parseByteRange('items=0-1', 100), null);
    assert.equal(parseByteRange('bytes=0-1, 2-3', 100), null);
  });

  it('parses explicit and open-ended ranges', () => {
    assert.deepEqual(parseByteRange('bytes=0-0', 100), { offset: 0, length: 1 });
    assert.deepEqual(parseByteRange('bytes=10-19', 100), { offset: 10, length: 10 });
    assert.deepEqual(parseByteRange(' bytes=10- ', 100), { offset: 10, length: 90 });
  });

  it('clamps an end past the object size and parses suffix ranges', () => {
    assert.deepEqual(parseByteRange('bytes=90-200', 100), { offset: 90, length: 10 });
    assert.deepEqual(parseByteRange('bytes=-10', 100), { offset: 90, length: 10 });
    assert.deepEqual(parseByteRange('bytes=-200', 100), { offset: 0, length: 100 });
  });

  it('rejects unsatisfiable ranges', () => {
    assert.equal(parseByteRange('bytes=-', 100), 'invalid');
    assert.equal(parseByteRange('bytes=0-', 0), 'invalid');
    assert.equal(parseByteRange('bytes=100-', 100), 'invalid');
    assert.equal(parseByteRange('bytes=20-10', 100), 'invalid');
    assert.equal(parseByteRange('bytes=-0', 100), 'invalid');
    assert.equal(parseByteRange('bytes=99999999999999999999-', 100), 'invalid');
    assert.equal(parseByteRange('bytes=1.5-2', 100), null);
  });
});
