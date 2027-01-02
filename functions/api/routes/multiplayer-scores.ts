import { Hono } from 'hono';
import { clampLimit } from '../../lib/pagination';
import { checkRateLimit } from '../../lib/rate-limit';
import { requireAuth } from '../helpers';
import { type Bindings, bindingsFromContext, type Variables } from '../types';

const multiplayerScores = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// POST /api/multiplayer/scores - Submit a score
multiplayerScores.post('/scores', requireAuth, async (c) => {
  try {
    const env = bindingsFromContext(c);
    const user = c.get('user')!;
    const { gameId, score, label, metadata } = (await c.req.json()) as {
      gameId: string;
      score: number;
      label?: string;
      metadata?: Record<string, unknown>;
    };

    if (!gameId || typeof score !== 'number' || Number.isNaN(score)) {
      return c.json({ error: 'Invalid score data' }, 400);
    }
    if (typeof gameId !== 'string' || gameId.length === 0 || gameId.length > 128) {
      return c.json({ error: 'Invalid gameId' }, 400);
    }
    // Scores are client-asserted (no server-side game result exists yet):
    // bound them so forged leaderboard entries stay within sane ranges.
    if (!Number.isFinite(score) || score < 0 || score > 1000000000) {
      return c.json({ error: 'Invalid score value' }, 400);
    }
    if (label !== undefined && (typeof label !== 'string' || label.length > 64)) {
      return c.json({ error: 'Invalid label' }, 400);
    }
    if (metadata !== undefined) {
      let metadataSize = 0;
      try {
        metadataSize = JSON.stringify(metadata).length;
      } catch {
        return c.json({ error: 'Invalid metadata' }, 400);
      }
      if (metadataSize > 2048) {
        return c.json({ error: 'Metadata too large' }, 400);
      }
    }
    if (!(await checkRateLimit(env.CACHE, `mp:scores:${user.id}`, { maxRequests: 30, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    // #122: bound rows per user/game/day on top of the rate limit so a
    // sustained script cannot grow the table without bound.
    const todayCount = (await env.DB.prepare(
      `SELECT COUNT(*) as n FROM multiplayer_scores
       WHERE user_id = ? AND game_id = ? AND created_at >= date('now')`,
    )
      .bind(user.id, gameId)
      .first()) as { n: number } | null;
    if ((todayCount?.n ?? 0) >= 100) {
      return c.json({ error: 'Daily score limit reached' }, 429);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await env.DB.prepare(`
      INSERT INTO multiplayer_scores (id, game_id, user_id, score, label, metadata, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
      .bind(id, gameId, user.id, score, label || null, metadata ? JSON.stringify(metadata) : null, now)
      .run();

    return c.json({ id, score, label: label || null }, 201);
  } catch (error: unknown) {
    console.error('Score submit error:', error);
    return c.json({ error: 'Failed to submit score' }, 500);
  }
});

// GET /api/multiplayer/scores/:gameId - Get leaderboard
multiplayerScores.get('/scores/:gameId', async (c) => {
  try {
    const env = bindingsFromContext(c);
    const gameId = c.req.param('gameId');
    const limit = clampLimit(c.req.query('limit'), 50, 100);
    const userId = c.req.query('userId');

    let query = `
      SELECT s.id, s.game_id, s.user_id, s.score, s.label, s.metadata, s.created_at,
             u.username, u.display_name, u.avatar_key, u.badge_type, u.name_color
      FROM multiplayer_scores s
      JOIN users u ON u.id = s.user_id
      WHERE s.game_id = ?
    `;
    const params: unknown[] = [gameId];

    if (userId) {
      query += ' AND s.user_id = ?';
      params.push(userId);
    }

    query += ' ORDER BY s.score DESC LIMIT ?';
    params.push(limit);

    const result = (await env.DB.prepare(query)
      .bind(...params)
      .all()) as {
      results: Record<string, unknown>[];
    };

    return c.json({ scores: result.results || [] });
  } catch (error: unknown) {
    console.error('Leaderboard error:', error);
    return c.json({ error: 'Failed to fetch leaderboard' }, 500);
  }
});

export default multiplayerScores;
