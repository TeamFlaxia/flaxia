// Wisp v1 packet codec (docs/wisp.md §2).
//
// Frame layout: `type: u8`, `streamId: u32 LE`, `payload`. Stream 0 is reserved
// for the server's opening CONTINUE handshake; client streams start at 1. All
// multi-byte integer fields are little-endian.

export const WISP_PACKET_CONNECT = 0x01;
export const WISP_PACKET_DATA = 0x02;
export const WISP_PACKET_CONTINUE = 0x03;
export const WISP_PACKET_CLOSE = 0x04;

export const WISP_STREAM_TCP = 1;
export const WISP_STREAM_UDP = 2;

export const WISP_HEADER_SIZE = 5;
export const MAX_DATA_PAYLOAD_BYTES = 64 * 1024;

export const CLOSE_REASON_VOLUNTARY = 0x02;
export const CLOSE_REASON_NETWORK_ERROR = 0x03;
export const CLOSE_REASON_INVALID_PACKET = 0x41;
export const CLOSE_REASON_DNS_FAILURE = 0x42;
export const CLOSE_REASON_CONNECT_TIMEOUT = 0x43;
export const CLOSE_REASON_CONNECT_REFUSED = 0x44;
export const CLOSE_REASON_TRANSFER_TIMEOUT = 0x47;
export const CLOSE_REASON_DESTINATION_BLOCKED = 0x48;
export const CLOSE_REASON_THROTTLED = 0x49;

export const WISP_CLOSE_REASONS = {
  voluntary: CLOSE_REASON_VOLUNTARY,
  networkError: CLOSE_REASON_NETWORK_ERROR,
  invalidPacket: CLOSE_REASON_INVALID_PACKET,
  dnsFailure: CLOSE_REASON_DNS_FAILURE,
  connectTimeout: CLOSE_REASON_CONNECT_TIMEOUT,
  connectRefused: CLOSE_REASON_CONNECT_REFUSED,
  transferTimeout: CLOSE_REASON_TRANSFER_TIMEOUT,
  destinationBlocked: CLOSE_REASON_DESTINATION_BLOCKED,
  throttled: CLOSE_REASON_THROTTLED,
} as const;

export type WispCloseReason = (typeof WISP_CLOSE_REASONS)[keyof typeof WISP_CLOSE_REASONS];

export interface WispPacket {
  type: number;
  streamId: number;
  payload: Uint8Array;
}

export interface WispConnectPayload {
  streamType: number;
  port: number;
  hostname: string;
}

const EMPTY = new Uint8Array(0);
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

function toBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  if (input instanceof Uint8Array) return input;
  return new Uint8Array(input);
}

function isPacketType(type: number): boolean {
  return (
    type === WISP_PACKET_CONNECT ||
    type === WISP_PACKET_DATA ||
    type === WISP_PACKET_CONTINUE ||
    type === WISP_PACKET_CLOSE
  );
}

export function encodePacket(type: number, streamId: number, payload: Uint8Array = EMPTY): Uint8Array {
  const out = new Uint8Array(WISP_HEADER_SIZE + payload.length);
  out[0] = type & 0xff;
  out[1] = streamId & 0xff;
  out[2] = (streamId >>> 8) & 0xff;
  out[3] = (streamId >>> 16) & 0xff;
  out[4] = (streamId >>> 24) & 0xff;
  out.set(payload, WISP_HEADER_SIZE);
  return out;
}

export function encodeConnectPacket(streamId: number, connect: WispConnectPayload): Uint8Array {
  if (!Number.isInteger(connect.port) || connect.port < 0 || connect.port > 0xffff) {
    throw new RangeError('port must fit in u16');
  }
  const hostBytes = utf8Encoder.encode(connect.hostname);
  const payload = new Uint8Array(3 + hostBytes.length);
  payload[0] = connect.streamType & 0xff;
  payload[1] = connect.port & 0xff;
  payload[2] = (connect.port >>> 8) & 0xff;
  payload.set(hostBytes, 3);
  return encodePacket(WISP_PACKET_CONNECT, streamId, payload);
}

export function encodeDataPacket(streamId: number, data: Uint8Array): Uint8Array {
  return encodePacket(WISP_PACKET_DATA, streamId, data);
}

export function encodeContinuePacket(streamId: number, credit: number): Uint8Array {
  const payload = new Uint8Array(4);
  payload[0] = credit & 0xff;
  payload[1] = (credit >>> 8) & 0xff;
  payload[2] = (credit >>> 16) & 0xff;
  payload[3] = (credit >>> 24) & 0xff;
  return encodePacket(WISP_PACKET_CONTINUE, streamId, payload);
}

export function encodeClosePacket(streamId: number, reason: number): Uint8Array {
  const payload = new Uint8Array([reason & 0xff]);
  return encodePacket(WISP_PACKET_CLOSE, streamId, payload);
}

export function decodeConnectPayload(payload: Uint8Array): WispConnectPayload | null {
  if (payload.length < 3) return null;
  const streamType = payload[0];
  const port = payload[1] | (payload[2] << 8);
  let hostname: string;
  try {
    hostname = utf8Decoder.decode(payload.subarray(3));
  } catch {
    return null;
  }
  if (hostname.includes('\0')) return null;
  return { streamType, port, hostname };
}

export function decodeContinuePayload(payload: Uint8Array): number | null {
  if (payload.length !== 4) return null;
  return (payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)) >>> 0;
}

export function decodeClosePayload(payload: Uint8Array): number | null {
  if (payload.length !== 1) return null;
  return payload[0];
}

/**
 * Decode and structurally validate one Wisp v1 frame. Returns null for a
 * malformed frame (short header, unknown opcode, truncated field, invalid
 * UTF-8/NUL in a CONNECT hostname).
 */
export function decodePacket(input: Uint8Array | ArrayBuffer): WispPacket | null {
  const bytes = toBytes(input);
  if (bytes.length < WISP_HEADER_SIZE) return null;
  const type = bytes[0];
  if (!isPacketType(type)) return null;
  const streamId = (bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24)) >>> 0;
  const payload = bytes.subarray(WISP_HEADER_SIZE);
  switch (type) {
    case WISP_PACKET_CONNECT:
      if (!decodeConnectPayload(payload)) return null;
      break;
    case WISP_PACKET_CONTINUE:
      if (decodeContinuePayload(payload) === null) return null;
      break;
    case WISP_PACKET_CLOSE:
      if (decodeClosePayload(payload) === null) return null;
      break;
    default:
      break;
  }
  return { type, streamId, payload };
}

/** Best-effort stream id extraction from a malformed frame's header. */
export function streamIdFromFrame(input: Uint8Array | ArrayBuffer): number | null {
  const bytes = toBytes(input);
  if (bytes.length < WISP_HEADER_SIZE) return null;
  return (bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24)) >>> 0;
}
