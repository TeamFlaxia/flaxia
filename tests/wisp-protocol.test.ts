import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLOSE_REASON_CONNECT_REFUSED,
  CLOSE_REASON_CONNECT_TIMEOUT,
  CLOSE_REASON_DESTINATION_BLOCKED,
  CLOSE_REASON_DNS_FAILURE,
  CLOSE_REASON_INVALID_PACKET,
  CLOSE_REASON_NETWORK_ERROR,
  CLOSE_REASON_THROTTLED,
  CLOSE_REASON_TRANSFER_TIMEOUT,
  CLOSE_REASON_VOLUNTARY,
  decodeClosePayload,
  decodeConnectPayload,
  decodeContinuePayload,
  decodePacket,
  encodeClosePacket,
  encodeConnectPacket,
  encodeContinuePacket,
  encodeDataPacket,
  MAX_DATA_PAYLOAD_BYTES,
  streamIdFromFrame,
  WISP_CLOSE_REASONS,
  WISP_PACKET_CLOSE,
  WISP_PACKET_CONNECT,
  WISP_PACKET_CONTINUE,
  WISP_PACKET_DATA,
  WISP_STREAM_TCP,
  WISP_STREAM_UDP,
} from '../wisp-worker/src/protocol.ts';

describe('Wisp v1 protocol codec', () => {
  it('exposes the v1 opcodes, stream types, close reasons and 64 KiB data cap', () => {
    assert.equal(WISP_PACKET_CONNECT, 0x01);
    assert.equal(WISP_PACKET_DATA, 0x02);
    assert.equal(WISP_PACKET_CONTINUE, 0x03);
    assert.equal(WISP_PACKET_CLOSE, 0x04);
    assert.equal(WISP_STREAM_TCP, 1);
    assert.equal(WISP_STREAM_UDP, 2);
    assert.equal(MAX_DATA_PAYLOAD_BYTES, 64 * 1024);
    assert.equal(CLOSE_REASON_VOLUNTARY, 0x02);
    assert.equal(CLOSE_REASON_NETWORK_ERROR, 0x03);
    assert.equal(CLOSE_REASON_INVALID_PACKET, 0x41);
    assert.equal(CLOSE_REASON_DNS_FAILURE, 0x42);
    assert.equal(CLOSE_REASON_CONNECT_TIMEOUT, 0x43);
    assert.equal(CLOSE_REASON_CONNECT_REFUSED, 0x44);
    assert.equal(CLOSE_REASON_TRANSFER_TIMEOUT, 0x47);
    assert.equal(CLOSE_REASON_DESTINATION_BLOCKED, 0x48);
    assert.equal(CLOSE_REASON_THROTTLED, 0x49);
    assert.equal(WISP_CLOSE_REASONS.destinationBlocked, 0x48);
  });

  it('encodes and decodes recursive CONNECT packets with little-endian fields', () => {
    const packet = encodeConnectPacket(0x01020304, {
      streamType: WISP_STREAM_TCP,
      port: 443,
      hostname: 'example.com',
    });
    assert.equal(packet[0], WISP_PACKET_CONNECT);
    // streamId u32 LE
    assert.deepEqual([...packet.subarray(1, 5)], [0x04, 0x03, 0x02, 0x01]);
    // stream type u8, port u16 LE
    assert.equal(packet[5], WISP_STREAM_TCP);
    assert.equal(packet[6], 0xbb);
    assert.equal(packet[7], 0x01);

    const decoded = decodePacket(packet);
    assert.ok(decoded);
    assert.equal(decoded.type, WISP_PACKET_CONNECT);
    assert.equal(decoded.streamId, 0x01020304);
    assert.deepEqual(decodeConnectPayload(decoded.payload), {
      streamType: WISP_STREAM_TCP,
      port: 443,
      hostname: 'example.com',
    });
  });

  it('round-trips DATA, CONTINUE and CLOSE packets', () => {
    const data = encodeDataPacket(7, new Uint8Array([1, 2, 3, 250]));
    const decodedData = decodePacket(data);
    assert.ok(decodedData);
    assert.equal(decodedData.type, WISP_PACKET_DATA);
    assert.equal(decodedData.streamId, 7);
    assert.deepEqual([...decodedData.payload], [1, 2, 3, 250]);

    const credit = encodeContinuePacket(0, 0x01020304);
    assert.equal(credit[0], WISP_PACKET_CONTINUE);
    assert.deepEqual([...credit.subarray(5, 9)], [0x04, 0x03, 0x02, 0x01]);
    const decodedContinue = decodePacket(credit);
    assert.ok(decodedContinue);
    assert.equal(decodeContinuePayload(decodedContinue.payload), 0x01020304);

    const close = encodeClosePacket(9, CLOSE_REASON_DESTINATION_BLOCKED);
    const decodedClose = decodePacket(close);
    assert.ok(decodedClose);
    assert.equal(decodedClose.type, WISP_PACKET_CLOSE);
    assert.equal(decodedClose.streamId, 9);
    assert.equal(decodeClosePayload(decodedClose.payload), 0x48);
  });

  it('accepts binary input as ArrayBuffer', () => {
    const encoded = encodeDataPacket(2, new Uint8Array([9, 8, 7]));
    const buffer = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
    const decoded = decodePacket(buffer);
    assert.ok(decoded);
    assert.equal(decoded.streamId, 2);
    assert.deepEqual([...decoded.payload], [9, 8, 7]);
  });

  it('rejects malformed frames', () => {
    assert.equal(decodePacket(new Uint8Array([])), null);
    assert.equal(decodePacket(new Uint8Array([0x01, 0x01, 0x00, 0x00])), null, 'short header');
    assert.equal(decodePacket(new Uint8Array([0x7f, 0x01, 0x00, 0x00, 0x00])), null, 'unknown opcode');
    assert.equal(
      decodePacket(encodePacketRaw(WISP_PACKET_CONNECT, 1, new Uint8Array([1, 0x50]))),
      null,
      'CONNECT without hostname field',
    );
    assert.equal(
      decodePacket(encodePacketRaw(WISP_PACKET_CONNECT, 1, new Uint8Array([1, 0x50, 0x00, 0xff]))),
      null,
      'invalid UTF-8 hostname',
    );
    assert.equal(
      decodePacket(encodePacketRaw(WISP_PACKET_CONNECT, 1, new Uint8Array([1, 0x50, 0x00, 0x61, 0x00, 0x62]))),
      null,
      'NUL in hostname',
    );
    assert.equal(
      decodePacket(encodePacketRaw(WISP_PACKET_CONTINUE, 1, new Uint8Array([0x00, 0x00, 0x00]))),
      null,
      'CONTINUE payload must be 4 bytes',
    );
    assert.equal(decodePacket(encodePacketRaw(WISP_PACKET_CLOSE, 1, new Uint8Array([]))), null, 'CLOSE needs reason');
    assert.equal(
      decodePacket(encodePacketRaw(WISP_PACKET_CLOSE, 1, new Uint8Array([0x02, 0x03]))),
      null,
      'CLOSE payload must be 1 byte',
    );
  });

  it('extracts a stream id from malformed headers when possible', () => {
    const frame = encodePacketRaw(0x7f, 0x04030201, new Uint8Array([]));
    assert.equal(streamIdFromFrame(frame), 0x04030201);
    assert.equal(streamIdFromFrame(new Uint8Array([0x01, 0x02])), null);
  });
});

function encodePacketRaw(type: number, streamId: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  out[1] = streamId & 0xff;
  out[2] = (streamId >>> 8) & 0xff;
  out[3] = (streamId >>> 16) & 0xff;
  out[4] = (streamId >>> 24) & 0xff;
  out.set(payload, 5);
  return out;
}
