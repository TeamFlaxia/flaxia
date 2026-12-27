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
  CLOSE_REASON_VOLUNTARY,
  decodeClosePayload,
  decodeContinuePayload,
  decodePacket,
  encodeClosePacket,
  encodeConnectPacket,
  encodeDataPacket,
  WISP_PACKET_CLOSE,
  WISP_PACKET_CONTINUE,
  WISP_PACKET_DATA,
  WISP_STREAM_TCP,
  WISP_STREAM_UDP,
  type WispPacket,
} from '../wisp-worker/src/protocol.ts';
import {
  createWispSession,
  mapSocketError,
  type WispConnect,
  type WispConnectParams,
  type WispSessionOptions,
  type WispSocket,
} from '../wisp-worker/src/wisp.ts';

interface FakeSocket {
  socket: WispSocket;
  written: Uint8Array[];
  isClosed: () => boolean;
  emit: (bytes: Uint8Array) => void;
  end: () => void;
  fail: (error: unknown) => void;
}

function createFakeSocket(
  options: { opened?: Promise<unknown>; blockWrites?: boolean; writeError?: unknown } = {},
): FakeSocket {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const written: Uint8Array[] = [];
  let closed = false;
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      written.push(chunk.slice());
      if (options.writeError !== undefined) return Promise.reject(options.writeError);
      if (options.blockWrites) return new Promise<void>(() => {});
    },
  });
  const socket: WispSocket = {
    readable,
    writable,
    opened: options.opened,
    close() {
      closed = true;
    },
  };
  return {
    socket,
    written,
    isClosed: () => closed,
    emit(bytes) {
      controller?.enqueue(bytes);
    },
    end() {
      controller?.close();
    },
    fail(error) {
      controller?.error(error);
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function collectSent() {
  const sent: WispPacket[] = [];
  const send = (packet: Uint8Array): void => {
    const decoded = decodePacket(packet);
    assert.ok(decoded, 'session sent a malformed packet');
    sent.push(decoded);
  };
  return { sent, send };
}

function setup(overrides: Partial<WispSessionOptions> = {}) {
  const { sent, send } = collectSent();
  const connects: WispConnectParams[] = [];
  const sockets: FakeSocket[] = [];
  const defaultConnect: WispConnect = (params) => {
    connects.push(params);
    const fake = createFakeSocket();
    sockets.push(fake);
    return fake.socket;
  };
  const session = createWispSession({
    send,
    connect: overrides.connect ?? defaultConnect,
    policy: overrides.policy,
    limits: overrides.limits,
  });
  return { session, sent, connects, sockets };
}

function closesFor(sent: WispPacket[], streamId: number): number[] {
  return sent
    .filter((packet) => packet.type === WISP_PACKET_CLOSE && packet.streamId === streamId)
    .map((packet) => decodeClosePayload(packet.payload)!);
}

function dataFor(sent: WispPacket[], streamId: number): Uint8Array[] {
  return sent
    .filter((packet) => packet.type === WISP_PACKET_DATA && packet.streamId === streamId)
    .map((packet) => packet.payload.slice());
}

function decodeBytes(chunks: Uint8Array[]): string {
  return chunks.map((chunk) => new TextDecoder().decode(chunk)).join('');
}

const sampleConnect = encodeConnectPacket(1, {
  streamType: WISP_STREAM_TCP,
  port: 443,
  hostname: 'example.com',
});

describe('Wisp session runtime', () => {
  it('opens with CONTINUE(stream 0, 64) initial credit', () => {
    const { session, sent } = setup();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, WISP_PACKET_CONTINUE);
    assert.equal(sent[0].streamId, 0);
    assert.equal(decodeContinuePayload(sent[0].payload), 64);
    session.closeAll();
  });

  it('opens a TCP stream via CONNECT and passes hostname/port to connect()', () => {
    const { session, sent, connects, sockets } = setup();
    session.handleMessage(sampleConnect);
    assert.deepEqual(connects, [{ hostname: 'example.com', port: 443 }]);
    assert.equal(sockets.length, 1);
    assert.equal(closesFor(sent, 1).length, 0);
    assert.equal(sockets[0].isClosed(), false);
    session.closeAll();
    assert.equal(sockets[0].isClosed(), true);
  });

  it('forwards client DATA to the socket in FIFO order', async () => {
    const { session, sockets } = setup();
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeDataPacket(1, new TextEncoder().encode('one')));
    session.handleMessage(encodeDataPacket(1, new TextEncoder().encode('two')));
    session.handleMessage(encodeDataPacket(1, new TextEncoder().encode('three')));
    await flush();
    assert.equal(decodeBytes(sockets[0].written), 'onetwothree');
    session.closeAll();
  });

  it('replenishes client DATA credit with CONTINUE packets', async () => {
    const { session, sent } = setup();
    session.handleMessage(sampleConnect);
    for (let i = 0; i < 16; i++) {
      session.handleMessage(encodeDataPacket(1, new Uint8Array([i])));
    }
    const replenishments = sent.filter((packet) => packet.type === WISP_PACKET_CONTINUE && packet.streamId === 1);
    assert.equal(replenishments.length, 1);
    assert.equal(decodeContinuePayload(replenishments[0].payload), 64);
    await flush();
    session.closeAll();
  });

  it('pumps socket readable chunks to DATA packets, splitting above 64 KiB', async () => {
    const { session, sent, sockets } = setup();
    session.handleMessage(sampleConnect);
    sockets[0].emit(new TextEncoder().encode('hello'));
    await flush();
    assert.equal(decodeBytes(dataFor(sent, 1)), 'hello');

    const big = new Uint8Array(70_000);
    big.fill(0x61);
    big[69_999] = 0x62;
    sockets[0].emit(big);
    await flush();
    const chunks = dataFor(sent, 1).slice(1);
    assert.deepEqual(
      chunks.map((chunk) => chunk.byteLength),
      [64 * 1024, 70_000 - 64 * 1024],
    );
    const joined = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    assert.equal(joined, 70_000);
    session.closeAll();
  });

  it('maps socket EOF to CLOSE 0x02 and releases the socket', async () => {
    const { session, sent, sockets } = setup();
    session.handleMessage(sampleConnect);
    sockets[0].end();
    await flush();
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_VOLUNTARY]);
    assert.equal(sockets[0].isClosed(), true);
    session.closeAll();
  });

  it('maps socket read errors to CLOSE 0x03', async () => {
    const { session, sent, sockets } = setup();
    session.handleMessage(sampleConnect);
    sockets[0].fail(new Error('boom'));
    await flush();
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_NETWORK_ERROR]);
    assert.equal(sockets[0].isClosed(), true);
    session.closeAll();
  });

  it('closes the socket without echoing CLOSE when the client closes a stream', async () => {
    const { session, sent, sockets } = setup();
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeClosePacket(1, 0));
    assert.equal(sockets[0].isClosed(), true);
    await flush();
    assert.equal(closesFor(sent, 1).length, 0);
    session.closeAll();
  });

  it('refuses UDP streams with 0x48 without calling connect()', () => {
    const { session, sent, connects } = setup();
    session.handleMessage(encodeConnectPacket(1, { streamType: WISP_STREAM_UDP, port: 53, hostname: 'example.com' }));
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_DESTINATION_BLOCKED]);
    assert.equal(connects.length, 0);
    session.closeAll();
  });

  it('blocks private, loopback, port 25 and internal destinations with 0x48', () => {
    for (const [hostname, port] of [
      ['127.0.0.1', 80],
      ['169.254.169.254', 80],
      ['localhost', 80],
      ['example.com', 25],
      ['10.0.0.1', 443],
    ] as const) {
      const { session, sent, connects } = setup();
      session.handleMessage(encodeConnectPacket(1, { streamType: WISP_STREAM_TCP, port, hostname }));
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_DESTINATION_BLOCKED], `${hostname}:${port}`);
      assert.equal(connects.length, 0, `${hostname}:${port} must not connect`);
      session.closeAll();
    }
  });

  it('rejects malformed CONNECT and frames with 0x41', () => {
    {
      const { session, sent, connects } = setup();
      session.handleMessage(encodeConnectPacket(1, { streamType: WISP_STREAM_TCP, port: 0, hostname: 'example.com' }));
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_INVALID_PACKET]);
      assert.equal(connects.length, 0);
      session.closeAll();
    }
    {
      const { session, sent, connects } = setup();
      session.handleMessage(encodeConnectPacket(1, { streamType: WISP_STREAM_TCP, port: 80, hostname: 'bad host' }));
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_INVALID_PACKET]);
      assert.equal(connects.length, 0);
      session.closeAll();
    }
    {
      const { session, sent } = setup();
      session.handleMessage(encodeConnectPacket(0, { streamType: WISP_STREAM_TCP, port: 80, hostname: 'example.com' }));
      assert.deepEqual(closesFor(sent, 0), [CLOSE_REASON_INVALID_PACKET]);
      session.closeAll();
    }
    {
      const { session, sent } = setup();
      session.handleMessage(encodeConnectPacket(1, { streamType: 3, port: 80, hostname: 'example.com' }));
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_INVALID_PACKET]);
      session.closeAll();
    }
    {
      const { session, sent } = setup();
      // Unknown opcode with a parseable stream id.
      session.handleMessage(new Uint8Array([0x7f, 0x05, 0x00, 0x00, 0x00]));
      assert.deepEqual(closesFor(sent, 5), [CLOSE_REASON_INVALID_PACKET]);
      // A short frame has no addressable stream and is ignored.
      const before = sent.length;
      session.handleMessage(new Uint8Array([0x01, 0x02]));
      assert.equal(sent.length, before);
      session.closeAll();
    }
  });

  it('enforces the concurrent stream limit with 0x49', () => {
    const { session, sent, connects } = setup({ limits: { maxStreams: 1 } });
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeConnectPacket(2, { streamType: WISP_STREAM_TCP, port: 443, hostname: 'example.org' }));
    assert.deepEqual(closesFor(sent, 2), [CLOSE_REASON_THROTTLED]);
    assert.equal(connects.length, 1);
    session.closeAll();
  });

  it('rejects a duplicate stream CONNECT with 0x41', () => {
    const { session, sent, connects, sockets } = setup();
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeConnectPacket(1, { streamType: WISP_STREAM_TCP, port: 80, hostname: 'example.org' }));
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_INVALID_PACKET]);
    assert.equal(connects.length, 1);
    assert.equal(sockets[0].isClosed(), true);
    session.closeAll();
  });

  it('enforces the per-stream queue byte cap with 0x49', async () => {
    const { sent, send } = collectSent();
    const connects: WispConnectParams[] = [];
    const fake = createFakeSocket({ blockWrites: true });
    const session = createWispSession({
      send,
      connect: (params) => {
        connects.push(params);
        return fake.socket;
      },
      limits: { maxQueueBytes: 4 },
    });
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeDataPacket(1, new Uint8Array(4)));
    session.handleMessage(encodeDataPacket(1, new Uint8Array(1)));
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_THROTTLED]);
    assert.equal(fake.isClosed(), true);
    await flush();
    session.closeAll();
    void sent;
  });

  it('rejects DATA packets larger than 64 KiB with 0x41', () => {
    const { session, sent } = setup();
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeDataPacket(1, new Uint8Array(64 * 1024 + 1)));
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_INVALID_PACKET]);
    session.closeAll();
  });

  it('maps connect errors and opened rejections to close reasons', async () => {
    assert.equal(
      mapSocketError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })),
      CLOSE_REASON_CONNECT_REFUSED,
    );
    assert.equal(mapSocketError(Object.assign(new Error('t'), { code: 'ETIMEDOUT' })), CLOSE_REASON_CONNECT_TIMEOUT);
    assert.equal(mapSocketError(Object.assign(new Error('dns'), { code: 'ENOTFOUND' })), CLOSE_REASON_DNS_FAILURE);
    assert.equal(mapSocketError(new Error('DNS resolution failed')), CLOSE_REASON_DNS_FAILURE);
    assert.equal(mapSocketError(new Error('host unreachable')), CLOSE_REASON_DNS_FAILURE);
    assert.equal(mapSocketError(new Error('mystery')), CLOSE_REASON_NETWORK_ERROR);
    assert.equal(mapSocketError('connection refused'), CLOSE_REASON_CONNECT_REFUSED);

    {
      const { sent, send } = collectSent();
      const session = createWispSession({
        send,
        connect: () => {
          throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
        },
      });
      session.handleMessage(sampleConnect);
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_CONNECT_REFUSED]);
      session.closeAll();
    }

    {
      const { sent, send } = collectSent();
      const fake = createFakeSocket({
        opened: new Promise((_, reject) => {
          setTimeout(() => reject(Object.assign(new Error('not found'), { code: 'ENOTFOUND' })), 0);
        }),
      });
      const session = createWispSession({ send, connect: () => fake.socket });
      session.handleMessage(sampleConnect);
      await flush();
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_DNS_FAILURE]);
      assert.equal(fake.isClosed(), true);
      session.closeAll();
    }

    {
      const { sent, send } = collectSent();
      const fake = createFakeSocket({ opened: new Promise(() => {}) });
      const session = createWispSession({
        send,
        connect: () => fake.socket,
        limits: { connectTimeoutMs: 5 },
      });
      session.handleMessage(sampleConnect);
      await sleep(25);
      assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_CONNECT_TIMEOUT]);
      assert.equal(fake.isClosed(), true);
      session.closeAll();
    }
  });

  it('maps socket write errors while forwarding DATA', async () => {
    const { session, sent, sockets } = setup({
      connect: () => {
        const fake = createFakeSocket({ writeError: { code: 'ECONNREFUSED' } });
        sockets.push(fake);
        return fake.socket;
      },
    });
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeDataPacket(1, new Uint8Array([1, 2, 3])));
    await flush();
    assert.deepEqual(closesFor(sent, 1), [CLOSE_REASON_CONNECT_REFUSED]);
    session.closeAll();
  });

  it('ignores unknown streams and keeps counters without leaking details', async () => {
    const { session, sent, sockets } = setup();
    session.handleMessage(encodeDataPacket(99, new Uint8Array([1])));
    session.handleMessage(encodeClosePacket(99, 0x02));
    assert.equal(sent.length, 1);
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeDataPacket(1, new Uint8Array([1, 2, 3])));
    sockets[0].emit(new Uint8Array([4, 5]));
    await flush();
    assert.equal(session.stats.streamsOpened, 1);
    assert.equal(session.stats.bytesFromClient, 3);
    assert.equal(session.stats.bytesToClient, 2);
    assert.equal(session.stats.failures, 0);
    session.closeAll();
  });

  it('closeAll tears down every open socket and stops further processing', async () => {
    const { session, sent, sockets, connects } = setup();
    session.handleMessage(sampleConnect);
    session.handleMessage(encodeConnectPacket(2, { streamType: WISP_STREAM_TCP, port: 443, hostname: 'example.org' }));
    assert.equal(sockets.length, 2);
    const before = sent.length;
    session.closeAll();
    assert.equal(sockets[0].isClosed(), true);
    assert.equal(sockets[1].isClosed(), true);
    assert.equal(sent.length, before);
    session.handleMessage(encodeConnectPacket(3, { streamType: WISP_STREAM_TCP, port: 443, hostname: 'example.net' }));
    assert.equal(connects.length, 2);
    assert.equal(sent.length, before);
    await flush();
  });
});
