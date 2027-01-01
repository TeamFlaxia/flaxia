// Unit tests for extracting Wisp binary frames from WebSocket server messages.
//
// In Workers/workerd, server-side binary WebSocket messages arrive as `Blob`
// rather than ArrayBuffer/ArrayBufferView, so the Worker entrypoint must
// normalize every binary representation through `socketMessageBytes`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { socketMessageBytes } from '../wisp-worker/src/socket-message.ts';

async function expectBytes(input: unknown, expected: number[]): Promise<void> {
  const bytes = await socketMessageBytes(input);
  assert.ok(bytes instanceof Uint8Array, 'expected a Uint8Array result');
  assert.deepEqual(Array.from(bytes), expected);
}

describe('Wisp WebSocket message binary extraction', () => {
  it('converts Blob messages asynchronously', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    await expectBytes(blob, [1, 2, 3, 4]);
  });

  it('reads ArrayBuffer messages', async () => {
    const buffer = new Uint8Array([10, 20, 30]).buffer;
    await expectBytes(buffer, [10, 20, 30]);
  });

  it('reads Uint8Array messages', async () => {
    await expectBytes(new Uint8Array([5, 6, 7]), [5, 6, 7]);
  });

  it('slices DataView views using byteOffset and byteLength', async () => {
    const backing = new Uint8Array([0, 9, 8, 7, 6, 0]);
    const view = new DataView(backing.buffer, 2, 3);
    await expectBytes(view, [8, 7, 6]);
  });

  it('slices Buffer subarray views using byteOffset and byteLength', async () => {
    const buffer = Buffer.from([0, 1, 2, 3, 4, 5]);
    const view = buffer.subarray(2, 5);
    await expectBytes(view, [2, 3, 4]);
  });

  it('ignores non-binary message payloads', async () => {
    for (const value of ['string', '', null, undefined, 0, 42, { byteLength: 1 }, [1, 2, 3], true]) {
      assert.equal(await socketMessageBytes(value), null);
    }
  });
});
