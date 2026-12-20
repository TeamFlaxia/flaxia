import { selectP2pPeers, shouldOfferTo } from './p2p-topology.ts';

const STUN_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
// Redundant links so losing one neighbour does not drop the room to the
// server relay. The ring keeps this O(1) per player even at 50 players.
export const MAX_P2P_LINKS = 2;
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 8_000;
const DEDUP_LIMIT = 256;
const ENVELOPE_VERSION = 1;

// Game SDK contract: MULTIPLAYER_SEND_PEER_DATA.data may be up to 65,536
// JSON bytes (docs/developer/game-api.md). Match-start snapshots with two
// full rosters are ~12 KB, so a smaller cap silently broke online play.
export const MAX_PEER_DATA_BYTES = 65_536;

// Envelope so a payload that arrives over both a P2P link and the DO relay is
// handed to the game once. Older peers that send raw data still work.
export interface PeerEnvelope {
  v: typeof ENVELOPE_VERSION;
  id: string;
  data: unknown;
}

function isPeerEnvelope(value: unknown): value is PeerEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { v?: unknown; id?: unknown; data?: unknown };
  return candidate.v === ENVELOPE_VERSION && typeof candidate.id === 'string' && 'data' in candidate;
}

interface PeerLink {
  peerId: string;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  connected: boolean;
  offerer: boolean;
}

export interface P2PHost {
  sendSignal(peerId: string, type: string, payload: unknown): void;
  deliverPeerData(data: unknown): void;
  reportP2PState(state: 'connected' | 'disconnected'): void;
}

export interface P2PBroadcast {
  envelope: PeerEnvelope;
  /** Every other member already received the payload over P2P. */
  allCovered: boolean;
  /** Links the payload actually went out on, and links that were open. */
  delivered: number;
  open: number;
}

/**
 * Best-effort WebRTC overlay on top of the Durable Object relay.
 *
 * Each player keeps at most MAX_P2P_LINKS links to deterministic ring
 * neighbours (p2p-topology), so the overlay stays O(1) per player as rooms grow.
 * Signals travel through the room socket; game data prefers the data channels
 * and always remains deliverable through the relay.
 */
export class P2POverlay {
  private links = new Map<string, PeerLink>();
  private members: string[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private state: 'connected' | 'disconnected' = 'disconnected';
  private seq = 0;
  private readonly sessionId = Math.random().toString(36).slice(2, 10);
  private seen = new Map<string, number>();

  private readonly selfId: string;
  private readonly host: P2PHost;

  constructor(selfId: string, host: P2PHost) {
    this.selfId = selfId;
    this.host = host;
  }

  /** Updates the roster and reconciles links with the ring neighbours. */
  setMembers(memberIds: readonly string[]): void {
    this.members = [...memberIds];
    this.sync();
  }

  /**
   * Applies an offer/answer/ICE signal relayed by the room socket.
   *
   * Only room members may drive negotiation. Joining the room is the consent;
   * strangers' offers/answers/candidates are never applied, so a non-member
   * cannot force a P2P session (and the ICE exchange it leaks).
   */
  async handleSignal(senderId: string, signal: { type: string; payload: unknown }): Promise<void> {
    if (!senderId || !this.members.includes(senderId)) return;
    const signalType = signal?.type;

    let link = this.links.get(senderId);
    if (!link) {
      // Only an offer can open a link, and only from a selected neighbour.
      if (signalType !== 'offer') return;
      if (this.links.size >= MAX_P2P_LINKS) return;
      if (!selectP2pPeers(this.selfId, this.members, MAX_P2P_LINKS).includes(senderId)) return;
      const created = this.createLink(senderId, false);
      if (!created) return;
      link = created;
    }

    try {
      switch (signalType) {
        case 'offer': {
          // A roster race can make both sides offer; the deterministic
          // offerer wins and the other offer is ignored.
          if (link.offerer) return;
          await link.pc.setRemoteDescription(new RTCSessionDescription(signal.payload as RTCSessionDescriptionInit));
          const answer = await link.pc.createAnswer();
          if (this.links.get(senderId) !== link) return;
          await link.pc.setLocalDescription(answer);
          this.host.sendSignal(senderId, 'answer', answer);
          break;
        }

        case 'answer':
          await link.pc.setRemoteDescription(new RTCSessionDescription(signal.payload as RTCSessionDescriptionInit));
          break;

        case 'ice-candidate':
          await link.pc.addIceCandidate(new RTCIceCandidate(signal.payload as RTCIceCandidateInit));
          break;
      }
    } catch {
      // ignore invalid signal
    }
  }

  /** Sends over every open link; the caller relays the envelope if needed. */
  broadcast(data: unknown): P2PBroadcast | null {
    let payload: string;
    try {
      payload = JSON.stringify(data);
    } catch {
      return null;
    }
    if (payload.length > MAX_PEER_DATA_BYTES) return null;

    const envelope: PeerEnvelope = {
      v: ENVELOPE_VERSION,
      id: `${this.selfId}:${this.sessionId}:${++this.seq}`,
      data,
    };
    const envelopeJson = JSON.stringify(envelope);

    const otherIds = this.members.filter((id) => id !== this.selfId);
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
    return { envelope, allCovered, delivered, open: openLinks.length };
  }

  /** Unwraps and dedups a payload from a link or the relay, then delivers it. */
  receive(raw: unknown): void {
    let data = raw;
    if (isPeerEnvelope(raw)) {
      if (this.seen.has(raw.id)) return;
      this.remember(raw.id);
      data = raw.data;
    }
    this.host.deliverPeerData(data);
  }

  /** Closes every link and cancels pending retries. */
  stop(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAttempt = 0;
    this.state = 'disconnected';
    for (const peerId of [...this.links.keys()]) {
      this.closeLink(peerId);
    }
  }

  private remember(id: string): void {
    this.seen.set(id, Date.now());
    while (this.seen.size > DEDUP_LIMIT) {
      const oldest = this.seen.keys().next();
      if (oldest.done) break;
      this.seen.delete(oldest.value);
    }
  }

  private sync(): void {
    if (typeof RTCPeerConnection === 'undefined') return;
    const targets = new Set(selectP2pPeers(this.selfId, this.members, MAX_P2P_LINKS));
    for (const peerId of [...this.links.keys()]) {
      if (!targets.has(peerId)) this.closeLink(peerId);
    }

    for (const peerId of targets) {
      if (this.links.has(peerId) || this.links.size >= MAX_P2P_LINKS) continue;
      // Both sides selected each other, so one deterministic side offers and
      // the other waits for the offer instead of racing it.
      if (shouldOfferTo(this.selfId, peerId)) {
        this.createLink(peerId, true);
      }
    }

    this.reportState();
    const pendingOffer = [...targets].some((peerId) => !this.links.has(peerId) && shouldOfferTo(this.selfId, peerId));
    if (pendingOffer) this.scheduleRetry();
  }

  private createLink(peerId: string, offerer: boolean): PeerLink | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    const existing = this.links.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
    const link: PeerLink = { peerId, pc, channel: null, connected: false, offerer };
    this.links.set(peerId, link);

    pc.onicecandidate = (event) => {
      if (event.candidate && this.links.get(peerId) === link) {
        this.host.sendSignal(peerId, 'ice-candidate', event.candidate);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.links.get(peerId) !== link) return;
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        this.dropLink(peerId);
      }
    };

    pc.ondatachannel = (event) => {
      if (this.links.get(peerId) === link) this.setupChannel(link, event.channel);
    };

    if (offerer) {
      this.setupChannel(link, pc.createDataChannel('game'));
      void this.createOffer(link);
    }
    return link;
  }

  private setupChannel(link: PeerLink, channel: RTCDataChannel): void {
    link.channel = channel;
    channel.onopen = () => {
      if (this.links.get(link.peerId) !== link) return;
      link.connected = true;
      this.retryAttempt = 0;
      this.reportState();
    };
    channel.onclose = () => {
      if (this.links.get(link.peerId) !== link) return;
      this.dropLink(link.peerId);
    };
    channel.onmessage = (event) => {
      // #123: bound P2P payloads before they reach the game iframe. The
      // envelope adds a few dozen bytes on top of the game payload ceiling.
      if (typeof event.data !== 'string' || event.data.length > MAX_PEER_DATA_BYTES + 512) return;
      try {
        this.receive(JSON.parse(event.data));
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
      this.host.sendSignal(link.peerId, 'offer', offer);
    } catch {
      this.dropLink(link.peerId);
    }
  }

  private reportState(): void {
    const connected = [...this.links.values()].some((link) => link.connected);
    const state = connected ? 'connected' : 'disconnected';
    if (state === this.state) return;
    this.state = state;
    this.host.reportP2PState(state);
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const exponential = Math.min(RETRY_BASE_MS * 2 ** this.retryAttempt, RETRY_MAX_MS);
    this.retryAttempt += 1;
    // Jitter keeps a room from renegotiating in lockstep after a node leaves.
    const delay = exponential * (0.5 + Math.random() * 0.5);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.sync();
    }, delay);
  }

  private dropLink(peerId: string): void {
    if (!this.links.has(peerId)) return;
    this.closeLink(peerId);
    this.reportState();
    this.scheduleRetry();
  }

  private closeLink(peerId: string): void {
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
}
