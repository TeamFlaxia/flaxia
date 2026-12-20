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
import { selectP2pPeers, shouldOfferTo } from './p2p-topology.ts';

interface MultiplayerConfig {
  gameId: string;
  roomId: string;
  userId: string;
  wsUrl: string;
  iframe: HTMLIFrameElement;
  onDisconnect?: () => void;
}

const STUN_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const WS_OPEN = 1;
// Game SDK contract: MULTIPLAYER_SEND_PEER_DATA.data may be up to 65,536
// JSON bytes (docs/developer/game-api.md). Match-start snapshots with two
// full rosters are ~12 KB, so a smaller cap silently broke online play.
const MAX_PEER_DATA_BYTES = 65_536;
// Redundant links so losing one neighbour does not drop the room to the
// server relay. The ring keeps this O(1) per player even at 50 players.
const P2P_MAX_LINKS = 2;
const P2P_RETRY_BASE_MS = 500;
const P2P_RETRY_MAX_MS = 8_000;
const PEER_DEDUP_LIMIT = 256;
// Envelope so a payload that arrives over both a P2P link and the DO relay is
// handed to the game once. Older peers that send raw data still work.
const PEER_ENVELOPE_VERSION = 1;

interface PeerEnvelope {
  v: typeof PEER_ENVELOPE_VERSION;
  id: string;
  data: unknown;
}

function isPeerEnvelope(value: unknown): value is PeerEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { v?: unknown; id?: unknown; data?: unknown };
  return candidate.v === PEER_ENVELOPE_VERSION && typeof candidate.id === 'string' && 'data' in candidate;
}

interface PeerLink {
  peerId: string;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  connected: boolean;
  offerer: boolean;
}

export class MultiplayerManager {
  private ws: WebSocket | null = null;
  private config: MultiplayerConfig;
  private connected = false;
  private connecting = false;
  private connectionGeneration = 0;
  private links = new Map<string, PeerLink>();
  private p2pRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private p2pRetryAttempt = 0;
  private lastP2pState: 'connected' | 'disconnected' = 'disconnected';
  private peerIds: string[] = [];
  private peerDataSeq = 0;
  private readonly p2pSessionId = Math.random().toString(36).slice(2, 10);
  private seenPeerData = new Map<string, number>();

  constructor(config: MultiplayerConfig) {
    this.config = config;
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
    this.stopP2P();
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
    this.stopP2P();
    this.disconnect();
  }

  // ===== WebRTC P2P =====

  private sendPeerData(data: unknown): void {
    let payload: string;
    try {
      payload = JSON.stringify(data);
    } catch {
      return;
    }
    if (payload.length > MAX_PEER_DATA_BYTES) return;

    const envelope: PeerEnvelope = {
      v: PEER_ENVELOPE_VERSION,
      id: `${this.config.userId}:${this.p2pSessionId}:${++this.peerDataSeq}`,
      data,
    };
    const envelopeJson = JSON.stringify(envelope);

    const otherIds = this.peerIds.filter((id) => id !== this.config.userId);
    const openLinks = [...this.links.values()].filter((link) => link.connected && link.channel?.readyState === 'open');
    let delivered = 0;
    for (const link of openLinks) {
      try {
        link.channel!.send(envelopeJson);
        delivered += 1;
      } catch {
        // The channel closed between the readyState check and send().
      }
    }

    // The DO relay is the only path that reaches every member, so it is
    // skipped only when every other player already got the payload over P2P.
    const allCovered = otherIds.length > 0 && otherIds.every((id) => openLinks.some((link) => link.peerId === id));
    if (!allCovered || delivered < openLinks.length) {
      this.sendWs({ type: 'peer_data', data: envelope });
    }
  }

  private deliverPeerData(raw: unknown): void {
    let data = raw;
    if (isPeerEnvelope(raw)) {
      if (this.seenPeerData.has(raw.id)) return;
      this.rememberPeerData(raw.id);
      data = raw.data;
    }
    this.sendPeerDataToGame(data);
  }

  private rememberPeerData(id: string): void {
    this.seenPeerData.set(id, Date.now());
    while (this.seenPeerData.size > PEER_DEDUP_LIMIT) {
      const oldest = this.seenPeerData.keys().next();
      if (oldest.done) break;
      this.seenPeerData.delete(oldest.value);
    }
  }

  private handleWsMessage(data: Record<string, unknown>): void {
    const msgType = data.type as string;

    if (msgType === 'signal') {
      this.handleSignal(data as { userId: string; signal: { type: string; payload: unknown } });
      return;
    }

    if (msgType === 'room_state') {
      const players = data.players as Array<Record<string, unknown>>;
      this.peerIds = players.map((p) => p.userId as string);
      this.syncP2P();
    }

    if (msgType === 'player_joined') {
      const player = data.player as Record<string, unknown>;
      if (!this.peerIds.includes(player.userId as string)) {
        this.peerIds.push(player.userId as string);
      }
      this.syncP2P();
    }

    if (msgType === 'player_left') {
      const userId = data.userId as string;
      this.peerIds = this.peerIds.filter((id) => id !== userId);
      this.closePeerLink(userId);
      this.syncP2P();
    }

    if (msgType === 'peer_data') {
      // #123: only members' data reaches the game iframe, bounded in size.
      if (typeof data.userId === 'string' && this.peerIds.includes(data.userId)) {
        this.deliverPeerData(data.data);
      }
      return;
    }

    this.relayToGame(data);
  }

  private syncP2P(): void {
    if (typeof RTCPeerConnection === 'undefined') return;
    const targets = new Set(selectP2pPeers(this.config.userId, this.peerIds, P2P_MAX_LINKS));
    for (const peerId of [...this.links.keys()]) {
      if (!targets.has(peerId)) this.closePeerLink(peerId);
    }

    for (const peerId of targets) {
      if (this.links.has(peerId) || this.links.size >= P2P_MAX_LINKS) continue;
      // Both sides selected each other, so one deterministic side offers and
      // the other waits for the offer instead of racing it.
      if (shouldOfferTo(this.config.userId, peerId)) {
        this.createPeerLink(peerId, true);
      }
    }

    this.reportP2PState();
    const pendingOffer = [...targets].some(
      (peerId) => !this.links.has(peerId) && shouldOfferTo(this.config.userId, peerId),
    );
    if (pendingOffer) this.scheduleP2PRetry();
  }

  private createPeerLink(peerId: string, offerer: boolean): PeerLink | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    const existing = this.links.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
    const link: PeerLink = { peerId, pc, channel: null, connected: false, offerer };
    this.links.set(peerId, link);

    pc.onicecandidate = (event) => {
      if (event.candidate && this.links.get(peerId) === link) {
        this.sendSignal(peerId, 'ice-candidate', event.candidate);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.links.get(peerId) !== link) return;
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        this.dropPeerLink(peerId);
      }
    };

    pc.ondatachannel = (event) => {
      if (this.links.get(peerId) === link) this.setupDataChannel(link, event.channel);
    };

    if (offerer) {
      this.setupDataChannel(link, pc.createDataChannel('game'));
      void this.createOffer(link);
    }
    return link;
  }

  private setupDataChannel(link: PeerLink, channel: RTCDataChannel): void {
    link.channel = channel;
    channel.onopen = () => {
      if (this.links.get(link.peerId) !== link) return;
      link.connected = true;
      this.p2pRetryAttempt = 0;
      this.reportP2PState();
    };
    channel.onclose = () => {
      if (this.links.get(link.peerId) !== link) return;
      this.dropPeerLink(link.peerId);
    };
    channel.onmessage = (event) => {
      // #123: bound P2P payloads before they reach the game iframe. The
      // envelope adds a few dozen bytes on top of the game payload ceiling.
      if (typeof event.data !== 'string' || event.data.length > MAX_PEER_DATA_BYTES + 512) return;
      try {
        this.deliverPeerData(JSON.parse(event.data));
      } catch {
        // ignore invalid JSON
      }
    };
  }

  private async createOffer(link: PeerLink): Promise<void> {
    try {
      const offer = await link.pc.createOffer();
      if (this.links.get(link.peerId) !== link) return;
      await link.pc.setLocalDescription(offer);
      if (this.links.get(link.peerId) !== link) return;
      this.sendSignal(link.peerId, 'offer', offer);
    } catch {
      this.dropPeerLink(link.peerId);
    }
  }

  private async handleSignal(data: { userId: string; signal: { type: string; payload: unknown } }): Promise<void> {
    // #123: only room members may drive negotiation. Joining the room is the
    // consent; strangers' offers/answers/candidates are never applied, so a
    // non-member cannot force a P2P session (and the ICE exchange it leaks).
    if (!data.userId || !this.peerIds.includes(data.userId)) return;
    const peerId = data.userId;
    const signalType = data.signal?.type;

    let link = this.links.get(peerId);
    if (!link) {
      // Only an offer can open a link, and only from a selected neighbour.
      if (signalType !== 'offer') return;
      if (!selectP2pPeers(this.config.userId, this.peerIds, P2P_MAX_LINKS).includes(peerId)) return;
      if (this.links.size >= P2P_MAX_LINKS) return;
      const created = this.createPeerLink(peerId, false);
      if (!created) return;
      link = created;
    }

    try {
      switch (signalType) {
        case 'offer': {
          // A roster race can make both sides offer; the deterministic
          // offerer wins and the other offer is ignored.
          if (link.offerer) return;
          await link.pc.setRemoteDescription(
            new RTCSessionDescription(data.signal.payload as RTCSessionDescriptionInit),
          );
          const answer = await link.pc.createAnswer();
          if (this.links.get(peerId) !== link) return;
          await link.pc.setLocalDescription(answer);
          this.sendSignal(peerId, 'answer', answer);
          break;
        }

        case 'answer':
          await link.pc.setRemoteDescription(
            new RTCSessionDescription(data.signal.payload as RTCSessionDescriptionInit),
          );
          break;

        case 'ice-candidate':
          await link.pc.addIceCandidate(new RTCIceCandidate(data.signal.payload as RTCIceCandidateInit));
          break;
      }
    } catch {
      // ignore invalid signal
    }
  }

  private sendSignal(peerId: string, type: string, payload: unknown): void {
    this.sendWs({ type: 'signal', targetUserId: peerId, signal: { type, payload } });
  }

  private reportP2PState(): void {
    const connected = [...this.links.values()].some((link) => link.connected);
    const state = connected ? 'connected' : 'disconnected';
    if (state === this.lastP2pState) return;
    this.lastP2pState = state;
    this.sendP2PStateToGame(state);
  }

  private scheduleP2PRetry(): void {
    if (this.p2pRetryTimer !== null) return;
    const exponential = Math.min(P2P_RETRY_BASE_MS * 2 ** this.p2pRetryAttempt, P2P_RETRY_MAX_MS);
    this.p2pRetryAttempt += 1;
    // Jitter keeps a room from renegotiating in lockstep after a node leaves.
    const delay = exponential * (0.5 + Math.random() * 0.5);
    this.p2pRetryTimer = setTimeout(() => {
      this.p2pRetryTimer = null;
      this.syncP2P();
    }, delay);
  }

  private dropPeerLink(peerId: string): void {
    if (!this.links.has(peerId)) return;
    this.closePeerLink(peerId);
    this.reportP2PState();
    this.scheduleP2PRetry();
  }

  private closePeerLink(peerId: string): void {
    const link = this.links.get(peerId);
    if (!link) return;
    this.links.delete(peerId);
    try {
      link.channel?.close();
    } catch {
      // ignore
    }
    try {
      link.pc.close();
    } catch {
      // ignore
    }
  }

  private stopP2P(): void {
    if (this.p2pRetryTimer !== null) {
      clearTimeout(this.p2pRetryTimer);
      this.p2pRetryTimer = null;
    }
    this.p2pRetryAttempt = 0;
    this.lastP2pState = 'disconnected';
    for (const peerId of [...this.links.keys()]) {
      this.closePeerLink(peerId);
    }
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
