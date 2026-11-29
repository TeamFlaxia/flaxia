import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type ActorEdge,
  actorDomain,
  boundActorEdges,
  buildActorEdges,
  computePageRank,
  DEFAULT_DAMPING,
  DEFAULT_ITERATIONS,
  MAX_RANK_NODES,
  runActorRanking,
} from '../functions/lib/activitypub/actor-rank.ts';
import type { Db } from '../functions/lib/ports/index.ts';
import { createTestDatabase, seedLocalUser } from './helpers/d1.ts';

const BASE = 'https://flaxia.app';
const ALICE = `${BASE}/api/actors/alice`;
const BOB = `${BASE}/api/actors/bob`;
const REMOTE = 'https://social.test/users/remote';

function edge(from: string, to: string): ActorEdge {
  return { from, to };
}

function rankOf(ranks: Map<string, number>, node: string): number {
  return ranks.get(node) ?? 0;
}

describe('actor PageRank', () => {
  it('splits a symmetric graph evenly and sums to one', () => {
    const ranks = computePageRank([edge(ALICE, BOB), edge(BOB, ALICE)]);
    assert.equal(ranks.size, 2);
    assert.ok(Math.abs(rankOf(ranks, ALICE) - 0.5) < 1e-9);
    assert.ok(Math.abs(rankOf(ranks, BOB) - 0.5) < 1e-9);
    const total = [...ranks.values()].reduce((sum, value) => sum + value, 0);
    assert.ok(Math.abs(total - 1) < 1e-9);
  });

  it('ranks the well-linked node higher in an asymmetric graph', () => {
    const ranks = computePageRank([edge(ALICE, BOB), edge(REMOTE, BOB), edge(BOB, ALICE), edge(BOB, REMOTE)]);
    assert.ok(rankOf(ranks, BOB) > rankOf(ranks, ALICE));
    assert.ok(rankOf(ranks, BOB) > rankOf(ranks, REMOTE));
    assert.equal([...ranks.keys()][0], BOB);
  });

  it('uses damping and a bounded number of iterations', () => {
    const edges = [edge(ALICE, BOB), edge(REMOTE, BOB), edge(BOB, ALICE)];
    const first = computePageRank(edges, { iterations: 1 });
    const converged = computePageRank(edges, { iterations: 12 });
    assert.notEqual(rankOf(first, BOB), rankOf(converged, BOB));
    // One more iteration still changes the result: the cap is respected.
    assert.equal(DEFAULT_DAMPING, 0.85);
    assert.equal(DEFAULT_ITERATIONS, 12);
    const undamped = computePageRank(edges, { damping: 0.5, iterations: 12 });
    assert.notEqual(rankOf(undamped, BOB), rankOf(converged, BOB));
    assert.equal(computePageRank(edges, { iterations: 0 }).size, 0);
    assert.equal(computePageRank(edges, { iterations: 65 }).size, 0);
    assert.equal(computePageRank(edges, { damping: 1 }).size, 0);
    assert.equal(computePageRank(edges, { damping: Number.NaN }).size, 0);
    assert.equal(computePageRank([]).size, 0);
  });

  it('bounds the graph by degree with a deterministic tie break', () => {
    const edges: ActorEdge[] = [];
    for (let index = 0; index < 8; index += 1) {
      edges.push(edge(`https://n${index}.test/actor`, ALICE));
    }
    edges.push(edge(BOB, ALICE));
    const bounded = boundActorEdges(edges, 3);
    const nodes = new Set(bounded.flatMap(({ from, to }) => [from, to]));
    assert.ok(nodes.size <= 3);
    assert.ok(nodes.has(ALICE));
    assert.ok(nodes.has(BOB));
    assert.equal(computePageRank(edges, { maxNodes: 3 }).size, nodes.size);
    // All nodes survive the production cap in ordinary graphs.
    assert.equal(boundActorEdges(edges, MAX_RANK_NODES).length, edges.length);
    assert.equal(boundActorEdges([edge('', ALICE), edge(BOB, 'not-a-url')]).length, 0);
  });

  it('extracts edges from follows, following, followers, likes and reactions', async () => {
    const db = createTestDatabase();
    try {
      await seedLocalUser(db, { id: 'u-alice', username: 'alice', displayName: 'Alice' });
      await seedLocalUser(db, { id: 'u-bob', username: 'bob', displayName: 'Bob' });
      await db
        .prepare(
          'INSERT INTO posts (id, user_id, username, text, status, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind('post-alice', 'u-alice', 'alice', 'hi', 'published', ALICE, new Date().toISOString())
        .run();
      await db
        .prepare(
          'INSERT INTO posts (id, user_id, username, text, status, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind('post-bob', 'u-bob', 'bob', 'hi', 'published', BOB, new Date().toISOString())
        .run();

      await db.prepare('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)').bind('u-alice', 'u-bob').run();
      await db
        .prepare(
          `INSERT INTO ap_following (id, local_user_id, target_actor_url, target_inbox_url, status)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('f-accepted', 'u-alice', REMOTE, `${REMOTE}/inbox`, 'accepted')
        .run();
      await db
        .prepare(
          `INSERT INTO ap_following (id, local_user_id, target_actor_url, target_inbox_url, status)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('f-pending', 'u-bob', 'https://social.test/users/pending', 'https://social.test/inbox', 'pending')
        .run();
      await db
        .prepare('INSERT INTO ap_followers (id, local_user_id, actor_url, inbox_url) VALUES (?, ?, ?, ?)')
        .bind('fo-remote', 'u-bob', 'https://social.test/users/fan', 'https://social.test/users/fan/inbox')
        .run();
      await db
        .prepare('INSERT INTO likes (id, post_id, actor_id) VALUES (?, ?, ?)')
        .bind('like-remote', 'post-alice', 'https://social.test/users/liker')
        .run();
      await db
        .prepare('INSERT INTO likes (id, post_id, actor_id) VALUES (?, ?, ?)')
        .bind('like-local', 'post-alice', 'u-bob')
        .run();
      await db
        .prepare('INSERT INTO reactions (post_id, user_id, emoji) VALUES (?, ?, ?)')
        .bind('post-bob', 'https://social.test/users/reactor', '🔥')
        .run();
      // A local user id is not an actor URL and must not create an edge.
      await db
        .prepare('INSERT INTO reactions (post_id, user_id, emoji) VALUES (?, ?, ?)')
        .bind('post-bob', 'u-alice', '🔥')
        .run();

      const edges = await buildActorEdges(db, BASE);
      const asSet = new Set(edges.map(({ from, to }) => `${from} -> ${to}`));
      assert.deepEqual(
        [...asSet].sort(),
        [
          `${ALICE} -> ${BOB}`,
          `${ALICE} -> ${REMOTE}`,
          `https://social.test/users/fan -> ${BOB}`,
          `https://social.test/users/liker -> ${ALICE}`,
          `https://social.test/users/reactor -> ${BOB}`,
        ].sort(),
      );
    } finally {
      db.close();
    }
  });

  it('persists ranks atomically, with domains, and replaces stale rows', async () => {
    const db = createTestDatabase();
    try {
      await seedLocalUser(db, { id: 'u-alice', username: 'alice', displayName: 'Alice' });
      await seedLocalUser(db, { id: 'u-bob', username: 'bob', displayName: 'Bob' });
      await db.prepare('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)').bind('u-alice', 'u-bob').run();
      await db
        .prepare(
          `INSERT INTO ap_actors (actor_url, inbox_url, preferred_username, domain, fetched_at)
           VALUES (?, ?, 'alice', 'flaxia.app', ?)`,
        )
        .bind(ALICE, `${ALICE}/inbox`, new Date().toISOString())
        .run();
      await db
        .prepare('INSERT INTO ap_actor_rank (actor_id, domain, rank, updated_at) VALUES (?, ?, ?, ?)')
        .bind('https://old.test/actor', 'old.test', 0.9, new Date().toISOString())
        .run();

      const result = await runActorRanking({ DB: db as unknown as Db, BASE_URL: BASE });
      assert.equal(result.nodes, 2);
      assert.equal(result.edges, 1);
      assert.ok(result.updatedAt);
      const rows = await db
        .prepare('SELECT actor_id, domain, rank FROM ap_actor_rank ORDER BY actor_id')
        .all<{ actor_id: string; domain: string; rank: number }>();
      assert.equal(rows.results.length, 2);
      assert.ok(!rows.results.some((row) => row.actor_id === 'https://old.test/actor'));
      assert.ok(rows.results.every((row) => row.domain === 'flaxia.app'));
      assert.ok(rows.results.every((row) => row.rank > 0 && row.rank < 1));
      assert.ok(Math.abs(rows.results.reduce((sum, row) => sum + row.rank, 0) - 1) < 1e-9);

      const again = await runActorRanking({ DB: db as unknown as Db, BASE_URL: BASE });
      const replay = await db.prepare('SELECT rank FROM ap_actor_rank ORDER BY actor_id').all<{ rank: number }>();
      assert.deepEqual(
        replay.results.map((row) => row.rank),
        rows.results.map((row) => row.rank),
      );
      assert.equal(again.nodes, 2);
      assert.equal(actorDomain(ALICE), 'flaxia.app');
      assert.equal(actorDomain('not-a-url'), null);
    } finally {
      db.close();
    }
  });

  it('clears stale scores when the graph becomes empty', async () => {
    const db = createTestDatabase();
    try {
      await db
        .prepare('INSERT INTO ap_actor_rank (actor_id, domain, rank, updated_at) VALUES (?, ?, ?, ?)')
        .bind(REMOTE, 'social.test', 0.7, new Date().toISOString())
        .run();
      const result = await runActorRanking({ DB: db as unknown as Db, BASE_URL: BASE });
      assert.deepEqual(result, { nodes: 0, edges: 0, updatedAt: result.updatedAt });
      const rows = await db.prepare('SELECT COUNT(*) AS count FROM ap_actor_rank').first<{ count: number }>();
      assert.equal(rows?.count, 0);
    } finally {
      db.close();
    }
  });
});
