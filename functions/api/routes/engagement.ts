import { Hono } from 'hono';
import { checkRateLimit } from '../../lib/rate-limit';
import { requireAuth, runBatched } from '../helpers';
import type { Bindings, Variables } from '../types';

const engagement = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const ALLOWED_KINDS = new Set([
  'impression',
  'post_view',
  'post_dwell',
  'like',
  'reload',
  'reply_open',
  'composer_focus',
  'post_submit',
  'revisit',
  'crowd_node_active_ms',
  'fl_round_completed',
  'fl_delta_uploaded',
  'fl_aggregate_applied',
]);

const MAX_EVENTS_PER_BATCH = 60;
const MAX_DURATION_MS = 86_400_000;

interface IncomingEvent {
  kind?: unknown;
  targetId?: unknown;
  durationMs?: unknown;
  variant?: unknown;
}

interface DayBucket {
  date: string;
  impressions: number;
  postDwellMs: number;
  gamePlayMs: number;
  gamePlays: number;
  likes: number;
  reloads: number;
  crowdActiveMs: number;
  flRounds: number;
}

interface VariantSummary {
  variant: string;
  impressions: number;
  postDwellMs: number;
  revisits: number;
  likes: number;
  reloads: number;
}

interface CreatorGame {
  postId: string;
  title: string;
  gamePlayMs: number;
  gamePlays: number;
  /** Daily dwell time, aligned with the response's `series` dates. */
  series: number[];
}

function emptyBucket(date: string): DayBucket {
  return {
    date,
    impressions: 0,
    postDwellMs: 0,
    gamePlayMs: 0,
    gamePlays: 0,
    likes: 0,
    reloads: 0,
    crowdActiveMs: 0,
    flRounds: 0,
  };
}

function clampInt(value: unknown, max: number): number {
  return Math.max(0, Math.min(Math.round(Number(value) || 0), max));
}

// POST /api/engagement/batch - append telemetry rows for the signed-in viewer.
engagement.post('/engagement/batch', requireAuth, async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);

  if (
    !(await checkRateLimit(c.env.CACHE, `engagement:${user.id}`, {
      maxRequests: 240,
      windowSeconds: 60,
    }))
  ) {
    return c.json({ error: 'Rate limit exceeded' }, 429);
  }

  let body: { events?: unknown };
  try {
    body = (await c.req.json()) as { events?: unknown };
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }

  const incoming = Array.isArray(body.events) ? (body.events as IncomingEvent[]) : [];
  const rows = incoming.slice(0, MAX_EVENTS_PER_BATCH);
  if (rows.length === 0) return c.json({ ok: true, recorded: 0 });

  const statement = c.env.DB.prepare(
    `INSERT INTO engagement_events (id, user_id, kind, target_id, duration_ms, variant)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const statements: D1PreparedStatement[] = [];
  for (const event of rows) {
    if (!event || typeof event !== 'object') continue;
    const kind = String(event.kind ?? '');
    if (!ALLOWED_KINDS.has(kind)) continue;
    const targetId =
      typeof event.targetId === 'string' && event.targetId.length > 0 ? event.targetId.slice(0, 128) : null;
    const durationMs = clampInt(event.durationMs, MAX_DURATION_MS);
    const variant = typeof event.variant === 'string' ? event.variant.slice(0, 32) : 'control';
    statements.push(statement.bind(crypto.randomUUID(), user.id, kind, targetId, durationMs, variant));
  }

  if (statements.length > 0) await runBatched(c.env.DB, statements);
  return c.json({ ok: true, recorded: statements.length });
});

// GET /api/me/analytics?range=7d|30d|90d - your engagement plus other users'
// plays on games you made, as a zero-filled daily series.
engagement.get('/me/analytics', requireAuth, async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);

  const requested = c.req.query('range') ?? '7d';
  const days = requested === '90d' ? 90 : requested === '30d' ? 30 : 7;
  const startDate = new Date();
  startDate.setUTCHours(0, 0, 0, 0);
  startDate.setUTCDate(startDate.getUTCDate() - days + 1);
  const since = startDate.toISOString();

  const [engagementRows, gameRows, variantRows, gameRankRows] = await Promise.all([
    c.env.DB.prepare(
      `SELECT substr(created_at, 1, 10) AS day,
              SUM(CASE WHEN kind = 'impression' THEN 1 ELSE 0 END) AS impressions,
              SUM(CASE WHEN kind IN ('post_view', 'post_dwell') THEN duration_ms ELSE 0 END) AS post_dwell_ms,
              SUM(CASE WHEN kind = 'like' THEN 1 ELSE 0 END) AS likes,
              SUM(CASE WHEN kind = 'reload' THEN 1 ELSE 0 END) AS reloads,
              SUM(CASE WHEN kind = 'crowd_node_active_ms' THEN duration_ms ELSE 0 END) AS crowd_active_ms,
              SUM(CASE WHEN kind = 'fl_round_completed' THEN 1 ELSE 0 END) AS fl_rounds
       FROM engagement_events
       WHERE user_id = ? AND created_at >= ?
       GROUP BY day
       ORDER BY day ASC`,
    )
      .bind(user.id, since)
      .all<{
        day: string;
        impressions: number | string | null;
        post_dwell_ms: number | string | null;
        likes: number | string | null;
        reloads: number | string | null;
        crowd_active_ms: number | string | null;
        fl_rounds: number | string | null;
      }>(),
    // Creator view: plays by everyone else on games this user made. Own plays
    // are excluded so the number reflects an audience, not the author.
    c.env.DB.prepare(
      `SELECT substr(g.created_at, 1, 10) AS day,
              SUM(g.dwell_ms) AS game_play_ms,
              COUNT(*) AS plays
       FROM user_game_plays g
         INNER JOIN posts p ON p.id = g.post_id
       WHERE p.user_id = ? AND g.user_id != p.user_id AND g.created_at >= ?
       GROUP BY day
       ORDER BY day ASC`,
    )
      .bind(user.id, since)
      .all<{ day: string; game_play_ms: number | string | null; plays: number | string | null }>(),
    c.env.DB.prepare(
      `SELECT variant,
              SUM(CASE WHEN kind = 'impression' THEN 1 ELSE 0 END) AS impressions,
              SUM(CASE WHEN kind IN ('post_view', 'post_dwell') THEN duration_ms ELSE 0 END) AS post_dwell_ms,
              SUM(CASE WHEN kind = 'revisit' THEN 1 ELSE 0 END) AS revisits,
              SUM(CASE WHEN kind = 'like' THEN 1 ELSE 0 END) AS likes,
              SUM(CASE WHEN kind = 'reload' THEN 1 ELSE 0 END) AS reloads
       FROM engagement_events
       WHERE user_id = ? AND created_at >= ?
       GROUP BY variant
       ORDER BY variant ASC`,
    )
      .bind(user.id, since)
      .all<{
        variant: string;
        impressions: number | string | null;
        post_dwell_ms: number | string | null;
        revisits: number | string | null;
        likes: number | string | null;
        reloads: number | string | null;
      }>(),
    // Per-game split of the same creator-scoped plays for the colour-coded chart.
    c.env.DB.prepare(
      `SELECT p.id AS post_id,
              COALESCE(NULLIF(p.game_description, ''), NULLIF(TRIM(p.text), ''), '') AS title,
              substr(g.created_at, 1, 10) AS day,
              SUM(g.dwell_ms) AS game_play_ms,
              COUNT(*) AS plays
       FROM user_game_plays g
         INNER JOIN posts p ON p.id = g.post_id
       WHERE p.user_id = ? AND g.user_id != p.user_id AND g.created_at >= ?
       GROUP BY p.id, day
       ORDER BY p.id ASC`,
    )
      .bind(user.id, since)
      .all<{
        post_id: string;
        title: string | null;
        day: string;
        game_play_ms: number | string | null;
        plays: number | string | null;
      }>(),
  ]);

  const buckets = new Map<string, DayBucket>();
  for (const row of engagementRows.results ?? []) {
    const bucket = buckets.get(row.day) ?? emptyBucket(row.day);
    bucket.impressions += Number(row.impressions) || 0;
    bucket.postDwellMs += Number(row.post_dwell_ms) || 0;
    bucket.likes += Number(row.likes) || 0;
    bucket.reloads += Number(row.reloads) || 0;
    bucket.crowdActiveMs += Number(row.crowd_active_ms) || 0;
    bucket.flRounds += Number(row.fl_rounds) || 0;
    buckets.set(row.day, bucket);
  }
  for (const row of gameRows.results ?? []) {
    const bucket = buckets.get(row.day) ?? emptyBucket(row.day);
    bucket.gamePlayMs += Number(row.game_play_ms) || 0;
    bucket.gamePlays += Number(row.plays) || 0;
    buckets.set(row.day, bucket);
  }

  // Charts need a continuous axis: emit every day in the period, zero-filled.
  const series: DayBucket[] = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(startDate);
    date.setUTCDate(date.getUTCDate() + i);
    const day = date.toISOString().slice(0, 10);
    series.push(buckets.get(day) ?? emptyBucket(day));
  }
  const summary = series.reduce(
    (acc, bucket) => {
      acc.impressions += bucket.impressions;
      acc.postDwellMs += bucket.postDwellMs;
      acc.gamePlayMs += bucket.gamePlayMs;
      acc.gamePlays += bucket.gamePlays;
      acc.likes += bucket.likes;
      acc.reloads += bucket.reloads;
      acc.crowdActiveMs += bucket.crowdActiveMs;
      acc.flRounds += bucket.flRounds;
      return acc;
    },
    {
      impressions: 0,
      postDwellMs: 0,
      gamePlayMs: 0,
      gamePlays: 0,
      likes: 0,
      reloads: 0,
      crowdActiveMs: 0,
      flRounds: 0,
    },
  );

  const variants: VariantSummary[] = (variantRows.results ?? []).map((row) => ({
    variant: row.variant,
    impressions: Number(row.impressions) || 0,
    postDwellMs: Number(row.post_dwell_ms) || 0,
    revisits: Number(row.revisits) || 0,
    likes: Number(row.likes) || 0,
    reloads: Number(row.reloads) || 0,
  }));

  const dayKeys = series.map((bucket) => bucket.date);
  const gameBuckets = new Map<
    string,
    { title: string; perDay: Map<string, number>; gamePlayMs: number; gamePlays: number }
  >();
  for (const row of gameRankRows.results ?? []) {
    const entry = gameBuckets.get(row.post_id) ?? {
      title: '',
      perDay: new Map<string, number>(),
      gamePlayMs: 0,
      gamePlays: 0,
    };
    const playMs = Number(row.game_play_ms) || 0;
    entry.perDay.set(row.day, (entry.perDay.get(row.day) ?? 0) + playMs);
    entry.gamePlayMs += playMs;
    entry.gamePlays += Number(row.plays) || 0;
    if (row.title) entry.title = row.title.trim().slice(0, 80);
    gameBuckets.set(row.post_id, entry);
  }
  const games: CreatorGame[] = Array.from(gameBuckets.entries())
    .map(([postId, entry]) => ({
      postId,
      title: entry.title,
      gamePlayMs: entry.gamePlayMs,
      gamePlays: entry.gamePlays,
      series: dayKeys.map((day) => entry.perDay.get(day) ?? 0),
    }))
    .sort((a, b) => b.gamePlayMs - a.gamePlayMs || b.gamePlays - a.gamePlays || a.postId.localeCompare(b.postId))
    .slice(0, 8);

  return c.json({ range: `${days}d`, days, summary, series, variants, games });
});

export default engagement;
