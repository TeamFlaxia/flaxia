type WsMessage =
  | { type: 'ready'; ready: boolean }
  | { type: 'start_game' }
  | { type: 'leave' }
  | { type: 'input'; input: unknown; timestamp: number }
  | { type: 'chat'; message: string }
  | { type: 'request_state' }
  | { type: 'signal'; targetUserId: string; signal: { type: string; payload: unknown } }
  | { type: 'peer_data'; data: unknown };

import type { ParentMessage } from './bridge.ts';
import { isParentMessage } from './bridge.ts';
import { isNativeApp, nativeApiHref } from './native-api.ts';
import { MAX_PEER_DATA_BYTES, P2POverlay } from './p2p-overlay.ts';

interface MultiplayerConfig {
  gameId: string;
  roomId: string;
  userId: string;
  wsUrl: string;
  iframe: HTMLIFrameElement;
  onDisconnect?: () => void;
}

const WS_OPEN = 1;

export class MultiplayerManager {
  private ws: WebSocket | null = null;
  private config: MultiplayerConfig;
  private connected = false;
  private connecting = false;
  private connectionGeneration = 0;
  private readonly p2p: P2POverlay;
  private peerIds: string[] = [];

  constructor(config: MultiplayerConfig) {
    this.config = config;
    this.p2p = new P2POverlay(config.userId, {
      sendSignal: (peerId, type, payload) => {
        this.sendWs({ type: 'signal', targetUserId: peerId, signal: { type, payload } });
      },
      deliverPeerData: (data) => {
        this.sendPeerDataToGame(data);
      },
      reportP2PState: (state) => {
        this.sendP2PStateToGame(state);
      },
    });
  }

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    const generation = ++this.connectionGeneration;

    const wsUrl = new URL(
      isNativeApp() ? nativeApiHref(this.config.wsUrl) : this.config.wsUrl,
      globalThis.location.origin,
    );
    wsUrl.searchParams.set('gameId', this.config.gameId);
    wsUrl.searchParams.set('roomId', this.config.roomId);

    if (isNativeApp()) {
      this.connecting = true;
      try {
        const response = await fetch(`/api/multiplayer/rooms/${encodeURIComponent(this.config.roomId)}/socket-ticket`, {
          method: 'POST',
          credentials: 'include',
        });
        if (!response.ok) throw new Error('Socket authorization failed');
        const { ticket } = (await response.json()) as { ticket: string };
        if (generation !== this.connectionGeneration) return;
        wsUrl.searchParams.delete('token');
        wsUrl.searchParams.set('ticket', ticket);
      } catch {
        if (generation === this.connectionGeneration) {
          this.postToGame({
            type: 'MULTIPLAYER_ERROR',
            code: 'CONNECTION_ERROR',
            message: 'Socket authorization failed',
          });
        }
        return;
      } finally {
        if (generation === this.connectionGeneration) this.connecting = false;
      }
    }

    this.ws = new WebSocket(wsUrl.toString().replace(/^http/, 'ws'));

    this.ws.addEventListener('open', () => {
      this.connected = true;
    });

    this.ws.addEventListener('message', (event) => {
      try {
        const data = JSON.parse(event.data as string);
        this.handleWsMessage(data);
      } catch {
        // ignore invalid JSON
      }
    });

    this.ws.addEventListener('close', () => {
      this.connected = false;
      this.relayToGame({ type: 'MULTIPLAYER_ERROR', code: 'DISCONNECTED', message: 'Connection closed' });
      this.config.onDisconnect?.();
    });

    this.ws.addEventListener('error', () => {
      this.connected = false;
      this.relayToGame({ type: 'MULTIPLAYER_ERROR', code: 'CONNECTION_ERROR', message: 'WebSocket connection error' });
    });
  }

  disconnect(): void {
    this.connectionGeneration++;
    this.connecting = false;
    this.p2p.stop();
    // #121: tell D1 we left. The DO forgets the socket on close, but the
    // participants row would otherwise stay forever (ghost seat that still
    // counts toward capacity). Best-effort + keepalive so navigation-time
    // disconnects still land.
    try {
      if (this.config.roomId) {
        void fetch(`/api/multiplayer/rooms/${this.config.roomId}/leave`, {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // ignore — socket close below is the primary signal
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'Game disconnected');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
  }

  handleGameMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'MULTIPLAYER_INPUT':
        this.sendWs({ type: 'input', input: msg.input, timestamp: Date.now() });
        break;

      case 'MULTIPLAYER_START_GAME':
        this.sendWs({ type: 'start_game' });
        break;

      case 'MULTIPLAYER_SET_READY':
        this.sendWs({ type: 'ready', ready: !!msg.ready });
        break;

      case 'MULTIPLAYER_CHAT':
        this.sendWs({ type: 'chat', message: String(msg.message || '') });
        break;

      case 'MULTIPLAYER_REQUEST_STATE':
        this.sendWs({ type: 'request_state' });
        break;

      case 'MULTIPLAYER_DISCONNECT':
        this.disconnect();
        break;

      case 'MULTIPLAYER_SEND_PEER_DATA':
        this.sendPeerData(msg.data);
        break;
    }
  }

  destroy(): void {
    this.p2p.stop();
    this.disconnect();
  }

  // ===== WebRTC P2P =====

  private sendPeerData(data: unknown): void {
    const result = this.p2p.broadcast(data);
    if (!result) return;
    // The DO relay is the only path that reaches every member, so it is
    // skipped only when every other player already got the payload over P2P.
    if (!result.allCovered || result.delivered < result.open) {
      this.sendWs({ type: 'peer_data', data: result.envelope });
    }
  }

  private handleWsMessage(data: Record<string, unknown>): void {
    const msgType = data.type as string;

    if (msgType === 'signal') {
      const signal = data as { userId: string; signal: { type: string; payload: unknown } };
      void this.p2p.handleSignal(signal.userId, signal.signal);
      return;
    }

    if (msgType === 'room_state') {
      const players = data.players as Array<Record<string, unknown>>;
      this.peerIds = players.map((p) => p.userId as string);
      this.p2p.setMembers(this.peerIds);
    }

    if (msgType === 'player_joined') {
      const player = data.player as Record<string, unknown>;
      if (!this.peerIds.includes(player.userId as string)) {
        this.peerIds.push(player.userId as string);
      }
      this.p2p.setMembers(this.peerIds);
    }

    if (msgType === 'player_left') {
      const userId = data.userId as string;
      this.peerIds = this.peerIds.filter((id) => id !== userId);
      this.p2p.setMembers(this.peerIds);
    }

    if (msgType === 'peer_data') {
      // #123: only members' data reaches the game iframe, bounded in size.
      if (typeof data.userId === 'string' && this.peerIds.includes(data.userId)) {
        this.p2p.receive(data.data);
      }
      return;
    }

    this.relayToGame(data);
  }

  // ===== Message relaying =====

  private relayToGame(data: Record<string, unknown>): void {
    const msgType = data.type as string;
    let parentMsg: Record<string, unknown> | null = null;

    switch (msgType) {
      case 'room_state':
        parentMsg = {
          type: 'MULTIPLAYER_ROOM_STATE',
          room: data.room,
          players: data.players,
        };
        break;

      case 'player_joined':
        parentMsg = { type: 'MULTIPLAYER_PLAYER_JOINED', player: data.player };
        break;

      case 'player_left':
        parentMsg = { type: 'MULTIPLAYER_PLAYER_LEFT', userId: data.userId };
        break;

      case 'player_ready':
        parentMsg = { type: 'MULTIPLAYER_PLAYER_READY', userId: data.userId, ready: data.ready };
        break;

      case 'game_start':
        parentMsg = { type: 'MULTIPLAYER_GAME_START' };
        break;

      case 'game_state':
        parentMsg = {
          type: 'MULTIPLAYER_STATE',
          gameId: this.config.gameId,
          state: data.state,
          timestamp: data.timestamp,
        };
        break;

      case 'player_input':
        parentMsg = { type: 'MULTIPLAYER_PLAYER_INPUT', userId: data.userId, input: data.input };
        break;

      case 'game_over':
        parentMsg = {
          type: 'MULTIPLAYER_GAME_OVER',
          winner: data.winner,
          scores: data.scores,
        };
        break;

      case 'host_changed':
        parentMsg = { type: 'MULTIPLAYER_HOST_CHANGED', newHostId: data.newHostId };
        break;

      case 'chat':
        parentMsg = {
          type: 'MULTIPLAYER_CHAT',
          userId: data.userId,
          username: data.username,
          message: data.message,
        };
        break;

      case 'error':
        parentMsg = { type: 'MULTIPLAYER_ERROR', code: data.code, message: data.message };
        break;
    }

    if (parentMsg && isParentMessage(parentMsg)) this.postToGame(parentMsg);
  }

  private sendP2PStateToGame(state: 'connected' | 'disconnected' | 'failed'): void {
    this.postToGame({ type: 'MULTIPLAYER_P2P_STATE', state });
  }

  private sendPeerDataToGame(data: unknown): void {
    // Final gate: no peer payload larger than the ceiling reaches the game.
    try {
      if (JSON.stringify(data).length > MAX_PEER_DATA_BYTES) return;
    } catch {
      return;
    }
    this.postToGame({ type: 'MULTIPLAYER_PEER_DATA', data });
  }

  private postToGame(message: ParentMessage): void {
    if (!isParentMessage(message)) return;
    try {
      // The game's sandboxed browsing context has an opaque origin, so there
      // is no exact targetOrigin to use. The typed payload is sent only to the
      // known iframe WindowProxy, and incoming replies verify that same source.
      this.config.iframe.contentWindow?.postMessage(message, '*');
    } catch {
      // ignore
    }
  }

  private sendWs(msg: WsMessage): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}
