import assert from 'node:assert';
import { describe, it } from 'node:test';
import { selectP2pPeers, shouldOfferTo } from '../src/lib/p2p-topology.ts';

describe('selectP2pPeers', () => {
  it('returns nothing for a solo room', () => {
    assert.deepEqual(selectP2pPeers('u1', ['u1'], 2), []);
  });

  it('returns the only other member once in a 2-player room', () => {
    assert.deepEqual(selectP2pPeers('u1', ['u1', 'u2'], 2), ['u2']);
    assert.deepEqual(selectP2pPeers('u2', ['u1', 'u2'], 2), ['u1']);
  });

  it('picks both ring neighbours with maxPeers=2', () => {
    const ring = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(selectP2pPeers('c', ring, 2), ['b', 'd']);
    assert.deepEqual(selectP2pPeers('a', ring, 2), ['e', 'b']);
  });

  it('caps the selection at maxPeers in large rooms', () => {
    const ring = Array.from({ length: 50 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    for (const self of [ring[0], ring[17], ring[49]]) {
      const peers = selectP2pPeers(self, ring, 2);
      assert.equal(peers.length, 2);
      assert.ok(!peers.includes(self));
    }
    assert.deepEqual(selectP2pPeers(ring[17], ring, 4).length, 4);
  });

  it('is symmetric: a link is a mutual neighbour relation', () => {
    const ring = ['a', 'b', 'c', 'd'];
    for (const self of ring) {
      for (const peer of selectP2pPeers(self, ring, 2)) {
        assert.ok(selectP2pPeers(peer, ring, 2).includes(self), `${peer} should link back to ${self}`);
      }
    }
  });

  it('ignores duplicates, blanks and unknown self', () => {
    assert.deepEqual(selectP2pPeers('u1', ['u1', 'u2', 'u2', ''], 2), ['u2']);
    assert.deepEqual(selectP2pPeers('ghost', ['u1', 'u2'], 2), []);
  });
});

describe('shouldOfferTo', () => {
  it('elects exactly one offerer per pair', () => {
    assert.equal(shouldOfferTo('a', 'b'), true);
    assert.equal(shouldOfferTo('b', 'a'), false);
  });
});
