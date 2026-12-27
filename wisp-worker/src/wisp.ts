// Wisp v1 per-WebSocket session runtime (docs/wisp.md §6).
//
// Deliberately free of `cloudflare:sockets`: the Worker entrypoint injects the
// real `connect()` while unit tests inject fake sockets. State is per
// connection in one isolate; each stream owns an independent FIFO queue so one
// slow socket never blocks another.

import { type DestinationPolicy, destinationPolicy } from './policy.ts';
import {
  CLOSE_REASON_CONNECT_REFUSED,
  CLOSE_REASON_CONNECT_TIMEOUT,
  CLOSE_REASON_DESTINATION_BLOCKED,
  CLOSE_REASON_DNS_FAILURE,
  CLOSE_REASON_INVALID_PACKET,
  CLOSE_REASON_NETWORK_ERROR,
  CLOSE_REASON_THROTTLED,
  CLOSE_REASON_VOLUNTARY,
  decodeConnectPayload,
  decodePacket,
  encodeClosePacket,
  encodeContinuePacket,
  encodeDataPacket,
  MAX_DATA_PAYLOAD_BYTES,
  streamIdFromFrame,
  WISP_PACKET_CLOSE,
  WISP_PACKET_CONNECT,
  WISP_PACKET_CONTINUE,
  WISP_PACKET_DATA,
  WISP_STREAM_TCP,
  WISP_STREAM_UDP,
  type WispCloseReason,
} from './protocol.ts';

export interface WispSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Resolves when the TCP connection is established; rejects on failure. */
  opened?: Promise<unknown>;
  close?: () => Promise<void> | void;
}

export interface WispConnectParams {
  hostname: string;
  port: number;
}

export type WispConnect = (params: WispConnectParams) => WispSocket;

export interface WispSessionLimits {
  /** Initial per-stream DATA packet credit sent on stream 0. */
  initialCredit: number;
  /** Number of received DATA packets before replenishing credit. */
  creditReplenishEvery: number;
  /** Credit granted by each replenishing CONTINUE. */
  creditReplenishAmount: number;
  /** Maximum concurrently open streams per WebSocket connection. */
  maxStreams: number;
  /** Maximum queued client->socket bytes per stream. */
  maxQueueBytes: number;
  /** Maximum DATA payload accepted in one client packet. */
  maxDataPayloadBytes: number;
  /** Timeout for the socket `opened` promise. 0 disables the timeout. */
  connectTimeoutMs: number;
}

export const DEFAULT_WISP_LIMITS: WispSessionLimits = {
  initialCredit: 64,
  creditReplenishEvery: 16,
  creditReplenishAmount: 64,
  maxStreams: 64,
  maxQueueBytes: 1024 * 1024,
  maxDataPayloadBytes: MAX_DATA_PAYLOAD_BYTES,
  connectTimeoutMs: 10_000,
};

export interface WispSessionOptions {
  send: (packet: Uint8Array) => void;
  connect: WispConnect;
  policy?: DestinationPolicy;
  limits?: Partial<WispSessionLimits>;
}

export interface WispSessionStats {
  streamsOpened: number;
  bytesToClient: number;
  bytesFromClient: number;
  failures: number;
}

export interface WispSession {
  handleMessage(message: unknown): void;
  closeAll(): void;
  readonly stats: WispSessionStats;
}

interface StreamState {
  id: number;
  socket: WispSocket | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  writer: WritableStreamDefaultWriter<Uint8Array> | null;
  queue: Uint8Array[];
  queuedBytes: number;
  dataPacketsSinceCredit: number;
  writing: boolean;
  closed: boolean;
  cleanupStarted: boolean;
}

/** Map socket/network errors onto Wisp close reasons (docs/wisp.md §5). */
export function mapSocketError(error: unknown): WispCloseReason {
  const maybe = typeof error === 'object' && error !== null ? (error as { code?: unknown; message?: unknown }) : null;
  const code = typeof maybe?.code === 'string' ? maybe.code.toUpperCase() : '';
  const message =
    typeof error === 'string'
      ? error.toLowerCase()
      : typeof maybe?.message === 'string'
        ? maybe.message.toLowerCase()
        : '';
  const text = `${code} ${message}`;
  if (code === 'ECONNREFUSED' || text.includes('refused')) return CLOSE_REASON_CONNECT_REFUSED;
  if (code === 'ETIMEDOUT' || text.includes('timed out') || text.includes('timeout')) {
    return CLOSE_REASON_CONNECT_TIMEOUT;
  }
  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    text.includes('dns') ||
    text.includes('resolve') ||
    text.includes('unreachable')
  ) {
    return CLOSE_REASON_DNS_FAILURE;
  }
  return CLOSE_REASON_NETWORK_ERROR;
}

export function createWispSession(options: WispSessionOptions): WispSession {
  const limits: WispSessionLimits = { ...DEFAULT_WISP_LIMITS, ...options.limits };
  const policy = options.policy ?? destinationPolicy;
  const streams = new Map<number, StreamState>();
  const stats: WispSessionStats = { streamsOpened: 0, bytesToClient: 0, bytesFromClient: 0, failures: 0 };
  let sessionClosed = false;

  function safeSend(packet: Uint8Array): void {
    if (sessionClosed) return;
    try {
      options.send(packet);
    } catch {
      // The WebSocket may already be gone; close/error handlers tear down.
    }
  }

  function sendClose(streamId: number, reason: WispCloseReason): void {
    safeSend(encodeClosePacket(streamId, reason));
  }

  function releaseResources(state: StreamState): void {
    if (state.cleanupStarted) return;
    state.cleanupStarted = true;
    const { reader, writer, socket } = state;
    state.reader = null;
    state.writer = null;
    if (reader) {
      reader.cancel().catch(() => {});
    }
    if (writer) {
      writer.abort().catch(() => {});
    }
    if (socket?.close) {
      try {
        Promise.resolve(socket.close()).catch(() => {});
      } catch {
        // ignore teardown failures
      }
    }
  }

  function closeStream(state: StreamState, reason: WispCloseReason, notifyClient: boolean): void {
    if (state.closed) return;
    state.closed = true;
    if (streams.get(state.id) === state) streams.delete(state.id);
    state.queue.length = 0;
    state.queuedBytes = 0;
    if (notifyClient) {
      if (reason !== CLOSE_REASON_VOLUNTARY) stats.failures++;
      sendClose(state.id, reason);
    }
    releaseResources(state);
  }

  function sendDataChunks(streamId: number, data: Uint8Array): void {
    if (stateClosedOrMissing(streamId)) return;
    let offset = 0;
    const max = limits.maxDataPayloadBytes;
    while (offset < data.byteLength) {
      const end = Math.min(data.byteLength, offset + max);
      const chunk = data.subarray(offset, end);
      safeSend(encodeDataPacket(streamId, chunk));
      stats.bytesToClient += chunk.byteLength;
      offset = end;
    }
  }

  function stateClosedOrMissing(streamId: number): boolean {
    const state = streams.get(streamId);
    return !state || state.closed;
  }

  async function pumpReader(state: StreamState): Promise<void> {
    const reader = state.reader;
    if (!reader) return;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (state.closed || sessionClosed) return;
        if (done) {
          closeStream(state, CLOSE_REASON_VOLUNTARY, true);
          return;
        }
        if (!value || value.byteLength === 0) continue;
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value as unknown as ArrayBuffer);
        sendDataChunks(state.id, bytes);
      }
    } catch (error) {
      if (!state.closed && !sessionClosed) closeStream(state, mapSocketError(error), true);
    }
  }

  async function pumpWriter(state: StreamState): Promise<void> {
    if (state.writing || state.closed || sessionClosed) return;
    state.writing = true;
    try {
      while (!state.closed && !sessionClosed) {
        const writer = state.writer;
        const chunk = state.queue[0];
        if (!writer || !chunk) break;
        await writer.write(chunk);
        if (state.closed || sessionClosed) break;
        const sent = state.queue.shift();
        if (sent) state.queuedBytes -= sent.byteLength;
      }
    } catch (error) {
      if (!state.closed && !sessionClosed) closeStream(state, mapSocketError(error), true);
    } finally {
      state.writing = false;
      if (!state.closed && !sessionClosed && state.writer && state.queue.length > 0) {
        void pumpWriter(state);
      }
    }
  }

  function monitorOpened(state: StreamState, socket: WispSocket): void {
    const opened = socket.opened;
    if (!opened) return;
    const timeoutMs = limits.connectTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout =
      timeoutMs > 0
        ? new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const error = new Error('connect timed out');
              (error as { code?: string }).code = 'ETIMEDOUT';
              reject(error);
            }, timeoutMs);
          })
        : null;
    const guarded = timeout ? Promise.race([Promise.resolve(opened), timeout]) : Promise.resolve(opened);
    guarded.then(
      () => {
        if (timer !== undefined) clearTimeout(timer);
      },
      (error) => {
        if (timer !== undefined) clearTimeout(timer);
        if (!state.closed && !sessionClosed) closeStream(state, mapSocketError(error), true);
      },
    );
  }

  function handleConnect(streamId: number, payload: Uint8Array): void {
    if (streamId === 0) {
      sendClose(0, CLOSE_REASON_INVALID_PACKET);
      return;
    }
    const existing = streams.get(streamId);
    if (existing) {
      closeStream(existing, CLOSE_REASON_INVALID_PACKET, true);
      return;
    }
    if (streams.size >= limits.maxStreams) {
      sendClose(streamId, CLOSE_REASON_THROTTLED);
      return;
    }
    const connect = decodeConnectPayload(payload);
    if (!connect) {
      sendClose(streamId, CLOSE_REASON_INVALID_PACKET);
      return;
    }
    if (connect.streamType === WISP_STREAM_UDP) {
      // Workers cannot open outbound UDP sockets; refuse without connect().
      sendClose(streamId, CLOSE_REASON_DESTINATION_BLOCKED);
      return;
    }
    if (connect.streamType !== WISP_STREAM_TCP) {
      sendClose(streamId, CLOSE_REASON_INVALID_PACKET);
      return;
    }
    const decision = policy.evaluate(connect.hostname, connect.port);
    if (decision === 'invalid') {
      sendClose(streamId, CLOSE_REASON_INVALID_PACKET);
      return;
    }
    if (decision === 'blocked') {
      sendClose(streamId, CLOSE_REASON_DESTINATION_BLOCKED);
      return;
    }

    // Register synchronously: the client may send DATA in the very next frame
    // (there is no CONNECT acknowledgement in Wisp v1).
    const state: StreamState = {
      id: streamId,
      socket: null,
      reader: null,
      writer: null,
      queue: [],
      queuedBytes: 0,
      dataPacketsSinceCredit: 0,
      writing: false,
      closed: false,
      cleanupStarted: false,
    };
    streams.set(streamId, state);
    stats.streamsOpened++;

    let socket: WispSocket;
    try {
      socket = options.connect({ hostname: connect.hostname, port: connect.port });
    } catch (error) {
      closeStream(state, mapSocketError(error), true);
      return;
    }
    state.socket = socket;
    try {
      state.writer = socket.writable.getWriter();
      state.reader = socket.readable.getReader();
    } catch (error) {
      closeStream(state, mapSocketError(error), true);
      return;
    }
    monitorOpened(state, socket);
    void pumpReader(state);
  }

  function handleData(streamId: number, payload: Uint8Array): void {
    const state = streams.get(streamId);
    if (!state || state.closed) return;
    if (payload.byteLength > limits.maxDataPayloadBytes) {
      closeStream(state, CLOSE_REASON_INVALID_PACKET, true);
      return;
    }
    if (payload.byteLength === 0) return;
    if (state.queuedBytes + payload.byteLength > limits.maxQueueBytes) {
      closeStream(state, CLOSE_REASON_THROTTLED, true);
      return;
    }
    const copy = payload.slice();
    state.queue.push(copy);
    state.queuedBytes += copy.byteLength;
    stats.bytesFromClient += copy.byteLength;
    void pumpWriter(state);

    state.dataPacketsSinceCredit++;
    if (limits.creditReplenishEvery > 0 && state.dataPacketsSinceCredit >= limits.creditReplenishEvery) {
      state.dataPacketsSinceCredit = 0;
      safeSend(encodeContinuePacket(streamId, limits.creditReplenishAmount));
    }
  }

  function handleMessage(message: unknown): void {
    if (sessionClosed) return;
    let bytes: Uint8Array | null = null;
    if (message instanceof Uint8Array) {
      bytes = message;
    } else if (message instanceof ArrayBuffer) {
      bytes = new Uint8Array(message);
    } else if (ArrayBuffer.isView(message)) {
      const view = message as ArrayBufferView;
      bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    }
    if (!bytes) return;

    const packet = decodePacket(bytes);
    if (!packet) {
      const streamId = streamIdFromFrame(bytes);
      if (streamId !== null && streamId !== 0) {
        const existing = streams.get(streamId);
        if (existing) closeStream(existing, CLOSE_REASON_INVALID_PACKET, true);
        else sendClose(streamId, CLOSE_REASON_INVALID_PACKET);
      }
      return;
    }

    switch (packet.type) {
      case WISP_PACKET_CONNECT:
        handleConnect(packet.streamId, packet.payload);
        break;
      case WISP_PACKET_DATA:
        handleData(packet.streamId, packet.payload);
        break;
      case WISP_PACKET_CONTINUE:
        // Server -> client flow control is not required by Wisp v1 clients.
        break;
      case WISP_PACKET_CLOSE: {
        const state = streams.get(packet.streamId);
        if (state && !state.closed) closeStream(state, CLOSE_REASON_VOLUNTARY, false);
        break;
      }
    }
  }

  function closeAll(): void {
    if (sessionClosed) return;
    sessionClosed = true;
    for (const state of streams.values()) {
      closeStream(state, CLOSE_REASON_VOLUNTARY, false);
    }
    streams.clear();
  }

  // Server opens with CONTINUE(stream 0, initialCredit); the client starts its
  // first stream at id 1 and waits up to 10 s for this packet.
  safeSend(encodeContinuePacket(0, limits.initialCredit));

  return {
    handleMessage,
    closeAll,
    get stats() {
      return stats;
    },
  };
}
