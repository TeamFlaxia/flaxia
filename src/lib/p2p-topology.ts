/**
 * Deterministic peer selection for the WebRTC P2P overlay.
 *
 * The room roster is sorted into a ring and each player keeps links to its
 * nearest neighbours on both sides of the ring. Every player computes the same
 * answer from the same roster, so no coordination is needed to decide who
 * connects to whom, and the per-player link count stays bounded (O(1)) as rooms
 * grow.
 */
export function selectP2pPeers(selfId: string, memberIds: readonly string[], maxPeers: number): string[] {
  if (!selfId || maxPeers < 1) return [];
  const ring = [...new Set(memberIds.filter((id) => typeof id === 'string' && id.length > 0))].sort();
  const index = ring.indexOf(selfId);
  if (index === -1 || ring.length < 2) return [];

  const before = Math.min(Math.floor(maxPeers / 2), ring.length - 1);
  const after = Math.min(maxPeers - before, ring.length - 1);
  const peers: string[] = [];
  for (let hop = 1; hop <= before; hop++) {
    peers.push(ring[(index - hop + ring.length) % ring.length]);
  }
  for (let hop = 1; hop <= after; hop++) {
    peers.push(ring[(index + hop) % ring.length]);
  }
  return [...new Set(peers)];
}

/**
 * Which side of a link opens the offer. Both sides select each other as
 * neighbours, so comparing ids elects exactly one offerer and avoids glare.
 */
export function shouldOfferTo(selfId: string, peerId: string): boolean {
  return selfId < peerId;
}
