import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, it } from 'node:test';

interface MockWebSocket extends EventEmitter {
  readyState: number;
  send: (data: string) => void;
  close: (code: number, reason: string) => void;
  sentMessages: string[];
}

interface MockIframe {
  contentWindow: {
    postMessage: (msg: unknown, origin: string) => void;
  } | null;
  postedMessages: Array<{ msg: unknown; origin: string }>;
}

const WS_OPEN = 1;

function createMockWebSocket(): MockWebSocket {
  const emitter = new EventEmitter();
  const sent: string[] = [];
  const ws = emitter as unknown as MockWebSocket;
  ws.readyState = WS_OPEN;
  ws.send = (data: string) => {
    sent.push(data);
  };
  ws.close = (_code: number, _reason: string) => {
    ws.readyState = 0;
    emitter.emit('close');
  };
  ws.sentMessages = sent;
  return ws;
}

function createMockIframe(): MockIframe {
  const posted: Array<{ msg: unknown; origin: string }> = [];
  return {
    contentWindow: {
      postMessage: (msg: unknown, origin: string) => {
        posted.push({ msg, origin });
      },
    },
    postedMessages: posted,
  };
}

describe('MultiplayerManager', () => {
  let originalWebSocket: typeof globalThis.WebSocket;
  let mockWs: MockWebSocket;
  let mockIframe: MockIframe;
  let MultiplayerManager: typeof import('../src/lib/multiplayer-manager').MultiplayerManager;
  let manager: InstanceType<typeof MultiplayerManager>;

  beforeEach(async () => {
    mockIframe = createMockIframe();
    mockWs = createMockWebSocket();

    globalThis.RTCPeerConnection = class {
      createDataChannel() {
        return { send() {}, close() {}, onopen: null, onclose: null, onmessage: null, readyState: 'closed' };
      }
      createOffer() {
        return Promise.resolve({ type: 'offer', sdp: '' });
      }
      createAnswer() {
        return Promise.resolve({ type: 'answer', sdp: '' });
      }
      setLocalDescription() {
        return Promise.resolve();
      }
      setRemoteDescription() {
        return Promise.resolve();
      }
      addIceCandidate() {
        return Promise.resolve();
      }
      close() {}
      onicecandidate: ((event: { candidate?: unknown }) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      ondatachannel: ((event: { channel: unknown }) => void) | null = null;
      iceConnectionState = 'new';
    } as unknown as typeof globalThis.RTCPeerConnection;

    originalWebSocket = globalThis.WebSocket;
    class MockWebSocketClass extends EventEmitter {
      static OPEN = 1;
      static CLOSED = 0;
      readyState = WS_OPEN;
      sentMessages = mockWs.sentMessages;
      constructor(_url: string) {
        super();
        mockWs = this as unknown as MockWebSocket;
        mockWs.sentMessages = [];
        setTimeout(() => this.emit('open'), 0);
      }
      send(data: string) {
        mockWs.sentMessages.push(data);
      }
      close(code?: number, reason?: string) {
        this.readyState = 0;
        this.emit('close');
      }
      addEventListener(type: string, handler: (...args: unknown[]) => void) {
        this.on(type, handler);
      }
    }
    globalThis.WebSocket = MockWebSocketClass as unknown as typeof globalThis.WebSocket;

    globalThis.location = { origin: 'http://localhost:8788' } as unknown as typeof globalThis.location;

    MultiplayerManager = (await import('../src/lib/multiplayer-manager.ts')).MultiplayerManager;
  });

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
    delete (globalThis as Record<string, unknown>).RTCPeerConnection;
  });

  describe('connect()', () => {
    it('creates a WebSocket connection', () => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      assert.ok(mockWs !== undefined);
    });
  });

  describe('native socket authentication', () => {
    const originalFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = originalFetch;
      delete (globalThis as { window?: unknown }).window;
    });
    function native() {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          __TAURI_INTERNALS__: true,
          location: { href: 'tauri://localhost/' },
        },
      });
      return new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
    }
    it('gets a room ticket through authenticated HTTP before opening a socket', async () => {
      manager = native();
      globalThis.fetch = async (input, init) => {
        assert.equal(input, '/api/multiplayer/rooms/room1/socket-ticket');
        assert.equal(init?.credentials, 'include');
        assert.equal(init?.method, 'POST');
        return Response.json({ ticket: 'opaque-ticket' });
      };
      let destination = '';
      const ExistingWebSocket = globalThis.WebSocket;
      globalThis.WebSocket = class extends ExistingWebSocket {
        constructor(url: string | URL) {
          destination = String(url);
          super(url);
        }
      };
      await manager.connect();
      const url = new URL(destination);
      assert.equal(url.origin, 'wss://flaxia.app');
      assert.equal(url.searchParams.get('ticket'), 'opaque-ticket');
      assert.equal(url.searchParams.has('token'), false);
    });
    it('does not open a socket if disconnected while the ticket is pending', async () => {
      manager = native();
      let complete!: (r: Response) => void;
      globalThis.fetch = (input) =>
        String(input).endsWith('/socket-ticket')
          ? new Promise<Response>((resolve) => {
              complete = resolve;
            })
          : Promise.resolve(Response.json({ ok: true }));
      let opened = false;
      const ExistingWebSocket = globalThis.WebSocket;
      globalThis.WebSocket = class extends ExistingWebSocket {
        constructor(url: string | URL) {
          super(url);
          opened = true;
        }
      };
      const connecting = manager.connect();
      manager.disconnect();
      complete(Response.json({ ticket: 'late-ticket' }));
      await connecting;
      assert.equal(opened, false);
    });
    it('reports authorization failure without opening a socket', async () => {
      manager = native();
      globalThis.fetch = async () => new Response(null, { status: 401 });
      await manager.connect();
      assert.ok(mockIframe.postedMessages.some((m) => (m.msg as { type: string }).type === 'MULTIPLAYER_ERROR'));
    });
  });

  describe('disconnect()', () => {
    it('closes WebSocket', () => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      manager.disconnect();
      assert.equal(mockWs.readyState, 0);
    });
  });

  describe('handleGameMessage()', () => {
    beforeEach(() => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      mockWs.emit('open');
      mockWs.sentMessages.length = 0;
    });

    it('relays MULTIPLAYER_INPUT as input message', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_INPUT', input: { key: 'a' } });
      assert.equal(mockWs.sentMessages.length, 1);
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'input');
      assert.deepStrictEqual(msg.input, { key: 'a' });
    });

    it('relays MULTIPLAYER_START_GAME as start_game', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_START_GAME' });
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'start_game');
    });

    it('relays MULTIPLAYER_SET_READY as ready', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_SET_READY', ready: true });
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'ready');
      assert.equal(msg.ready, true);
    });

    it('relays MULTIPLAYER_CHAT as chat', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_CHAT', message: 'hello' });
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'chat');
      assert.equal(msg.message, 'hello');
    });

    it('relays MULTIPLAYER_REQUEST_STATE as request_state', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_REQUEST_STATE' });
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'request_state');
    });

    it('handles MULTIPLAYER_DISCONNECT by closing WebSocket', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_DISCONNECT' });
      assert.equal(mockWs.readyState, 0);
    });

    it('ignores unknown message types', () => {
      manager.handleGameMessage({ type: 'UNKNOWN' } as Record<string, unknown>);
      assert.equal(mockWs.sentMessages.length, 0);
    });

    it('does not send when WebSocket is not open', () => {
      mockWs.readyState = 0;
      manager.handleGameMessage({ type: 'MULTIPLAYER_INPUT', input: { x: 1 } });
      assert.equal(mockWs.sentMessages.length, 0);
    });
  });

  describe('WebSocket → postMessage relay', () => {
    beforeEach(() => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      mockIframe.postedMessages.length = 0;
    });

    function simulateWsMessage(data: Record<string, unknown>): void {
      mockWs.emit('message', { data: JSON.stringify(data) });
    }

    it('relays room_state → MULTIPLAYER_ROOM_STATE', () => {
      simulateWsMessage({ type: 'room_state', room: { roomId: 'r1' }, players: [] });
      assert.equal(mockIframe.postedMessages.length, 1);
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_ROOM_STATE');
      assert.deepStrictEqual(msg.room, { roomId: 'r1' });
    });

    it('relays player_joined → MULTIPLAYER_PLAYER_JOINED', () => {
      simulateWsMessage({ type: 'player_joined', player: { userId: 'u2' } });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PLAYER_JOINED');
      assert.deepStrictEqual(msg.player, { userId: 'u2' });
    });

    it('relays player_left → MULTIPLAYER_PLAYER_LEFT', () => {
      simulateWsMessage({ type: 'player_left', userId: 'u2' });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PLAYER_LEFT');
      assert.equal(msg.userId, 'u2');
    });

    it('relays player_ready → MULTIPLAYER_PLAYER_READY', () => {
      simulateWsMessage({ type: 'player_ready', userId: 'u1', ready: true });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PLAYER_READY');
      assert.equal(msg.userId, 'u1');
      assert.equal(msg.ready, true);
    });

    it('relays game_start → MULTIPLAYER_GAME_START', () => {
      simulateWsMessage({ type: 'game_start' });
      assert.equal((mockIframe.postedMessages[0].msg as Record<string, unknown>).type, 'MULTIPLAYER_GAME_START');
    });

    it('relays game_state → MULTIPLAYER_STATE', () => {
      simulateWsMessage({ type: 'game_state', state: { score: 100 }, timestamp: 500 });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_STATE');
      assert.equal(msg.gameId, 'game1');
      assert.deepStrictEqual(msg.state, { score: 100 });
    });

    it('relays player_input → MULTIPLAYER_PLAYER_INPUT', () => {
      simulateWsMessage({ type: 'player_input', userId: 'u2', input: { key: 'a' } });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PLAYER_INPUT');
      assert.equal(msg.userId, 'u2');
    });

    it('relays game_over → MULTIPLAYER_GAME_OVER', () => {
      simulateWsMessage({ type: 'game_over', winner: 'u1', scores: { u1: 100 } });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_GAME_OVER');
      assert.equal(msg.winner, 'u1');
    });

    it('relays host_changed → MULTIPLAYER_HOST_CHANGED', () => {
      simulateWsMessage({ type: 'host_changed', newHostId: 'u2' });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_HOST_CHANGED');
      assert.equal(msg.newHostId, 'u2');
    });

    it('relays chat → MULTIPLAYER_CHAT', () => {
      simulateWsMessage({ type: 'chat', userId: 'u2', username: 'p2', message: 'hi' });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_CHAT');
      assert.equal(msg.userId, 'u2');
      assert.equal(msg.message, 'hi');
    });

    it('relays error → MULTIPLAYER_ERROR', () => {
      simulateWsMessage({ type: 'error', code: 'ROOM_FULL', message: 'Room is full' });
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_ERROR');
      assert.equal(msg.code, 'ROOM_FULL');
    });

    it('uses an opaque-origin target for the sandboxed iframe', () => {
      simulateWsMessage({ type: 'game_start' });
      assert.equal(mockIframe.postedMessages[0].origin, '*');
    });
  });

  describe('destroy()', () => {
    it('closes WebSocket on destroy', () => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      manager.destroy();
      assert.equal(mockWs.readyState, 0);
    });
  });

  describe('P2P fallback (peer_data via WS)', () => {
    beforeEach(() => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      mockWs.emit('open');
      mockWs.sentMessages.length = 0;
    });

    it('sends peer_data via WebSocket when P2P not connected', () => {
      manager.handleGameMessage({ type: 'MULTIPLAYER_SEND_PEER_DATA', data: { hello: 'world' } });
      assert.equal(mockWs.sentMessages.length, 1);
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'peer_data');
      // The envelope carries the dedup id; the game payload stays intact.
      assert.equal(msg.data.v, 1);
      assert.equal(typeof msg.data.id, 'string');
      assert.deepStrictEqual(msg.data.data, { hello: 'world' });
    });

    it('sends peer_data larger than the old 8 KB relay cap', () => {
      // Game SDK contract: peer payloads up to 65,536 JSON bytes. Game state
      // snapshots (team rosters + match start) routinely exceed 8 KB, so the
      // manager must not drop them before they reach the room.
      const data = { type: 'match:start', blob: 'x'.repeat(12_000) };
      assert.ok(JSON.stringify(data).length > 8_000);
      manager.handleGameMessage({ type: 'MULTIPLAYER_SEND_PEER_DATA', data });
      assert.equal(mockWs.sentMessages.length, 1);
      const msg = JSON.parse(mockWs.sentMessages[0]);
      assert.equal(msg.type, 'peer_data');
      assert.deepStrictEqual(msg.data.data, data);
    });

    it('sends a peer_data payload at the documented 65,536 byte ceiling', () => {
      const data = { type: 'match:start', blob: 'x'.repeat(65_000) };
      assert.ok(JSON.stringify(data).length <= 65_536);
      manager.handleGameMessage({ type: 'MULTIPLAYER_SEND_PEER_DATA', data });
      assert.equal(mockWs.sentMessages.length, 1);
    });
    it('does not send when WS is not open', () => {
      mockWs.readyState = 0;
      manager.handleGameMessage({ type: 'MULTIPLAYER_SEND_PEER_DATA', data: { x: 1 } });
      assert.equal(mockWs.sentMessages.length, 0);
    });
  });

  describe('WebSocket → postMessage relay (P2P types)', () => {
    beforeEach(() => {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId: 'u1',
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      mockIframe.postedMessages.length = 0;
    });

    it('relays peer_data from a room member → MULTIPLAYER_PEER_DATA', () => {
      mockWs.emit('message', { data: JSON.stringify({ type: 'player_joined', player: { userId: 'u2' } }) });
      mockIframe.postedMessages.length = 0;
      mockWs.emit('message', {
        data: JSON.stringify({ type: 'peer_data', userId: 'u2', data: { score: 100 } }),
      });
      assert.equal(mockIframe.postedMessages.length, 1);
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PEER_DATA');
      assert.deepStrictEqual(msg.data, { score: 100 });
    });

    it('relays peer_data larger than the old 8 KB receive cap', () => {
      const data = { type: 'match:start', blob: 'x'.repeat(12_000) };
      mockWs.emit('message', { data: JSON.stringify({ type: 'player_joined', player: { userId: 'u2' } }) });
      mockIframe.postedMessages.length = 0;
      mockWs.emit('message', { data: JSON.stringify({ type: 'peer_data', userId: 'u2', data }) });
      assert.equal(mockIframe.postedMessages.length, 1);
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PEER_DATA');
      assert.deepStrictEqual(msg.data, data);
    });

    it('does not relay peer_data from a non-member', () => {
      mockWs.emit('message', {
        data: JSON.stringify({ type: 'peer_data', userId: 'stranger', data: { score: 100 } }),
      });
      assert.equal(mockIframe.postedMessages.length, 0);
    });

    it('does not relay signal messages to iframe', () => {
      mockWs.emit('message', {
        data: JSON.stringify({ type: 'signal', userId: 'u2', signal: { type: 'offer', payload: {} } }),
      });
      assert.equal(mockIframe.postedMessages.length, 0);
    });
  });

  describe('P2P links', () => {
    function connectAs(userId: string): void {
      manager = new MultiplayerManager({
        gameId: 'game1',
        roomId: 'room1',
        userId,
        wsUrl: '/api/ws/multiplayer',
        iframe: mockIframe as unknown as HTMLIFrameElement,
      });
      manager.connect();
      mockWs.emit('open');
      mockWs.sentMessages.length = 0;
    }

    function roomState(ids: string[]): void {
      mockWs.emit('message', {
        data: JSON.stringify({
          type: 'room_state',
          room: { roomId: 'room1' },
          players: ids.map((userId) => ({ userId })),
        }),
      });
    }

    function signals(): Array<{ targetUserId: string; signal: { type: string } }> {
      return mockWs.sentMessages.map((raw) => JSON.parse(raw)).filter((msg) => msg.type === 'signal');
    }

    it('offers only to the two ring neighbours', async () => {
      connectAs('u1');
      roomState(['u1', 'u2', 'u3', 'u4', 'u5']);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const offers = signals().filter((signal) => signal.signal.type === 'offer');
      assert.equal(offers.length, 2);
      assert.deepStrictEqual(offers.map((signal) => signal.targetUserId).sort(), ['u2', 'u5']);
    });

    it('never offers to a neighbour with a smaller id', async () => {
      connectAs('u2');
      roomState(['u1', 'u2', 'u3']);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const offers = signals().filter((signal) => signal.signal.type === 'offer');
      assert.equal(offers.length, 1);
      assert.equal(offers[0].targetUserId, 'u3');
    });

    it('hands a payload relayed twice to the game only once', () => {
      connectAs('u1');
      mockWs.emit('message', { data: JSON.stringify({ type: 'player_joined', player: { userId: 'u2' } }) });
      mockIframe.postedMessages.length = 0;
      const envelope = { v: 1, id: 'u2:session:1', data: { score: 100 } };
      for (let i = 0; i < 2; i++) {
        mockWs.emit('message', { data: JSON.stringify({ type: 'peer_data', userId: 'u2', data: envelope }) });
      }
      assert.equal(mockIframe.postedMessages.length, 1);
      const msg = mockIframe.postedMessages[0].msg as Record<string, unknown>;
      assert.equal(msg.type, 'MULTIPLAYER_PEER_DATA');
      assert.deepStrictEqual(msg.data, { score: 100 });
    });

    it('still relays raw payloads from older peers', () => {
      connectAs('u1');
      mockWs.emit('message', { data: JSON.stringify({ type: 'player_joined', player: { userId: 'u2' } }) });
      mockIframe.postedMessages.length = 0;
      mockWs.emit('message', { data: JSON.stringify({ type: 'peer_data', userId: 'u2', data: { legacy: true } }) });
      assert.equal(mockIframe.postedMessages.length, 1);
      assert.deepStrictEqual((mockIframe.postedMessages[0].msg as Record<string, unknown>).data, { legacy: true });
    });
  });
});
