import type { Context, Next } from 'hono';
import type { FederationEnv } from '../lib/activitypub/fetch.ts';
import { lookupRemoteHandle } from '../lib/activitypub/lookup.ts';
import { isAdmin } from '../lib/admin.ts';
import { getMeWithSession, getSessionToken, type User } from '../lib/auth';
import { NATIVE_APP_ORIGINS } from '../lib/native-origins';
import type { Bindings, Variables } from './types';

// Shared security headers for all media responses
export const MEDIA_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Disposition': 'inline',
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

// Auth middleware — sets user context (null if not authenticated)
export const authMiddleware = async (c: Context<{ Bindings: Bindings; Variables: Variables }>, next: Next) => {
  const method = c.req.method;
  const path = c.req.path;
  // DM media keys (`dm/...`) are private and must be authorized, so we resolve
  // the session for them. Public media is served without a session lookup to
  // keep the hot path cheap.
  const isDmMedia = path.includes('/dm/');
  const skipsSession =
    method === 'GET' &&
    !isDmMedia &&
    (path.startsWith('/api/images/') ||
      path.startsWith('/api/audio/') ||
      path.startsWith('/api/video/') ||
      path.startsWith('/api/documents/') ||
      (path.startsWith('/api/ads/') && path.endsWith('/payload')) ||
      path.startsWith('/api/wvfs-zip/'));
  if (skipsSession) {
    // Public GETs need no session at all. Set an explicit null so handlers that
    // use resolveRequestUser do not treat it as "middleware did not run" and
    // repeat the auth chain. DM media is excluded above and keeps its session.
    c.set('user', null);
    await next();
    return;
  }
  const token = getSessionToken(c.req.raw);
  const sessionData = token ? await getMeWithSession(c.env, token) : null;
  c.set('user', sessionData?.user || null);
  await next();
};

// Require authenticated user
export const requireAuth = async (c: Context<{ Bindings: Bindings; Variables: Variables }>, next: Next) => {
  if (!c.get('user')) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
};

// Require admin role
export const requireAdmin = async (c: Context<{ Bindings: Bindings; Variables: Variables }>, next: Next) => {
  const user = c.get('user');
  if (!user || !isAdmin(c.env as { ADMIN_USERNAMES?: string }, user)) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  await next();
};

// CSRF protection middleware
export const allowedOrigins = new Set(['https://flaxia.app', ...NATIVE_APP_ORIGINS]);

const devAllowedOrigins = new Set([
  'http://localhost:8787',
  'http://localhost:3000',
  'http://localhost:5173',
]);

function isLocalEnvironment(env?: { ENVIRONMENT?: string; BASE_URL?: string }): boolean {
  if (!env) return false;
  if (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test') return true;
  if (env.BASE_URL) {
    try {
      const host = new URL(env.BASE_URL).hostname;
      return host === 'localhost' || host === '127.0.0.1';
    } catch {
      return false;
    }
  }
  return false;
}

export function getBaseOrigin(c: { env: { BASE_URL?: string } }): string {
  try {
    return new URL(c.env.BASE_URL || 'https://flaxia.app').origin;
  } catch {
    return 'https://flaxia.app';
  }
}

export function isAllowedOrigin(
  origin: string,
  env?: { BASE_URL?: string; ENVIRONMENT?: string },
): boolean {
  if (allowedOrigins.has(origin)) return true;
  if (env && origin === getBaseOrigin({ env })) return true;
  if (isLocalEnvironment(env) && devAllowedOrigins.has(origin)) return true;
  return false;
}

export const csrfProtection = async (c: Context<{ Bindings: Bindings; Variables: Variables }>, next: Next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    await next();
    return;
  }
  const origin = c.req.header('Origin');
  if (origin) {
    if (!isAllowedOrigin(origin, c.env)) {
      return c.json({ error: 'CSRF validation failed' }, 403);
    }
  } else if (c.req.header('Sec-Fetch-Site') === 'cross-site') {
    return c.json({ error: 'CSRF validation failed' }, 403);
  }
  await next();
};

// Range request handling for audio/video
export function parseRange(rangeHeader: string, fileSize: number): { start: number; end: number } | null {
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;

  let start = match[1] ? parseInt(match[1], 10) : undefined;
  let end = match[2] ? parseInt(match[2], 10) : undefined;

  if (start === undefined && end === undefined) return null;

  if (start === undefined) {
    start = Math.max(0, fileSize - end!);
    end = fileSize - 1;
  } else if (end === undefined) {
    end = fileSize - 1;
  }

  if (start > end || start < 0 || end >= fileSize) return null;

  return { start, end };
}

/**
 * Serve an R2 object, honouring HTTP Range requests.
 */
type R2ObjectLike = { size?: number; body?: BodyInit | null };

type RouteContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Return the user already resolved by authMiddleware.
 *
 * `authMiddleware` resolves the session once for every `/api/*` request and
 * stores the result in `c.get('user')` (a User, or null when unauthenticated).
 * A handler that calls getMeWithSession again repeats the whole auth-service +
 * D1 chain for no benefit. `undefined` means the middleware never ran (e.g. a
 * route mounted outside `/api/*` or a direct unit invocation); only then do the
 * fallback lookup, and never for an explicitly unauthenticated request.
 */
export async function resolveRequestUser(c: RouteContext, contextUser: User | null | undefined): Promise<User | null> {
  if (contextUser !== undefined) return contextUser ?? null;
  const token = getSessionToken(c.req.raw);
  if (!token) return null;
  const sessionData = await getMeWithSession(c.env, token);
  return sessionData?.user ?? null;
}

export async function handleRangeRequest(
  c: RouteContext,
  key: string,
  object: R2ObjectLike,
  contentType: string,
): Promise<Response> {
  const fileSize = object.size || 0;
  const rangeHeader = c.req.header('Range');

  if (!rangeHeader) {
    return new Response(object.body, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=1800',
        'Access-Control-Allow-Origin': 'https://flaxia.app',
        'Accept-Ranges': 'bytes',
        'Content-Length': fileSize.toString(),
        ...MEDIA_SECURITY_HEADERS,
      },
    });
  }

  const range = parseRange(rangeHeader, fileSize);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${fileSize}`,
      },
    });
  }

  const chunkSize = range.end - range.start + 1;
  const ranged = await c.env.BUCKET.get(key, {
    range: { offset: range.start, length: chunkSize },
  });

  if (!ranged) {
    return c.json({ error: 'Media not found' }, 404);
  }

  return new Response(ranged.body, {
    status: 206,
    headers: {
      'Content-Type': contentType,
      'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`,
      'Content-Length': chunkSize.toString(),
      'Cache-Control': 'private, max-age=1800',
      'Access-Control-Allow-Origin': 'https://flaxia.app',
      'Accept-Ranges': 'bytes',
      ...MEDIA_SECURITY_HEADERS,
    },
  });
}

// KV cache helpers
export async function kvCacheGet<T>(c: RouteContext, key: string): Promise<T | null> {
  try {
    const raw = await c.env.CACHE?.get(key);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    // proceed without cache on KV failure
  }
  return null;
}

export async function kvCacheSet(c: RouteContext, key: string, data: unknown, ttl: number): Promise<void> {
  try {
    await c.env.CACHE?.put(key, JSON.stringify(data), { expirationTtl: ttl });
  } catch (e) {
    console.warn('KV cache write failed:', e);
  }
}

export function makeCacheKey(prefix: string, c: RouteContext, extra?: string, includeUser = true): string {
  const userId = c.get('user')?.id ?? 'anon';
  const query = c.req.raw.url.split('?')[1] || '';
  const userPart = includeUser ? userId : '';
  return `${prefix}:${userPart}:${query}${extra ? ':' + extra : ''}`;
}

// MIME type detection lives in the scan module so the file scanning pipeline
// and the routes share one magic-byte table.
export { detectMimeType, isAllowedImageMime } from '../lib/scan/mime';

// Report helpers
export type ReportCategory =
  | 'spam'
  | 'harassment'
  | 'inappropriate'
  | 'misinformation'
  | 'other'
  | 'hate_speech'
  | 'copyright'
  | 'csam'
  | 'malware'
  | 'privacy'
  | 'nsfw_untagged';

export function getThreshold(category: ReportCategory): number {
  // No auto-hide may be triggered by a single reporter: a hostile account
  // could otherwise take down any post with one report. Categories that must
  // reach moderators fast (csam/malware) raise a critical alert immediately
  // (see report.ts) while still requiring a second, independent reporter
  // before the post is hidden.
  const thresholds: Record<ReportCategory, number> = {
    spam: 3,
    harassment: 3,
    inappropriate: 3,
    misinformation: 3,
    other: 3,
    hate_speech: 3,
    copyright: 2,
    csam: 2,
    malware: 2,
    privacy: 3,
    nsfw_untagged: 2,
  };
  return thresholds[category];
}

export function getPriority(category: ReportCategory): 'critical' | 'high' | 'normal' {
  if (category === 'csam' || category === 'malware') {
    return 'critical';
  }
  if (category === 'copyright') {
    return 'high';
  }
  return 'normal';
}

// Mention resolution

/** A caller may pass plain usernames (legacy) or handles from `extractMentionHandles`. */
export type MentionHandleInput = string | { username: string; domain?: string | null };

/**
 * JSON shape stored in `posts.mentions`.
 *
 * Local entries keep the original `{ username, user_id }` shape; remote entries
 * add `domain`, `url` and `name` so the Note builder can address the actor at
 * another instance.
 */
export interface ResolvedMention {
  username: string;
  user_id?: string;
  domain?: string;
  url?: string;
  name?: string;
}

const LOCAL_USERNAME_PATTERN = /^@?[A-Za-z0-9_]{1,30}$/;
const REMOTE_DOMAIN_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

function normalizeMentionInput(raw: MentionHandleInput): { username: string; domain: string | null } | null {
  if (typeof raw === 'string') {
    const value = raw.trim();
    if (!value) return null;
    if (value.includes('@')) {
      const match = /^@?([A-Za-z0-9_]{1,30})@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})$/.exec(value);
      return match ? { username: match[1], domain: match[2].toLowerCase() } : null;
    }
    return LOCAL_USERNAME_PATTERN.test(value) ? { username: value.replace(/^@/, ''), domain: null } : null;
  }
  if (!raw || typeof raw.username !== 'string') return null;
  const username = raw.username.replace(/^@/, '');
  if (!LOCAL_USERNAME_PATTERN.test(username)) return null;
  const rawDomain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase().replace(/^@/, '') : '';
  if (!rawDomain) return { username, domain: null };
  return REMOTE_DOMAIN_PATTERN.test(rawDomain) ? { username, domain: rawDomain } : null;
}

/**
 * Resolve mentions to the JSON stored with a post.
 *
 * Local handles become existing user rows; remote handles are looked up through
 * WebFinger + the actor document when a federation env is supplied. Existing
 * callers that only pass usernames keep the exact previous output, and at most
 * ten mentions (and at most 100 D1 binds) are ever processed.
 */
export async function resolveMentions(
  db: D1Database,
  handles: MentionHandleInput[],
  currentUsername: string,
  env?: FederationEnv,
): Promise<string> {
  if (!Array.isArray(handles) || handles.length === 0) return '[]';
  void currentUsername;

  const capped = handles.slice(0, 10);
  const normalized: Array<{ username: string; domain: string | null }> = [];
  const seen = new Set<string>();
  for (const raw of capped) {
    const handle = normalizeMentionInput(raw);
    if (!handle) continue;
    // One canonical key per account, independent of the casing the author typed.
    const key = `${handle.username.toLowerCase()}@${(handle.domain ?? '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(handle);
  }
  if (normalized.length === 0) return '[]';

  const localNames = normalized.filter((h) => !h.domain).map((h) => h.username);
  const localUsers = new Map<string, { id: string; username: string }>();
  if (localNames.length > 0) {
    // The ten-mention cap already keeps this far below D1's 100-bind limit;
    // slice again so the invariant holds even if the cap is raised later.
    const bindCount = Math.min(localNames.length, 100);
    const placeholders = localNames
      .slice(0, bindCount)
      .map(() => '?')
      .join(',');
    const rows = await db
      .prepare(`SELECT id, username FROM users WHERE LOWER(username) IN (${placeholders})`)
      .bind(...localNames.slice(0, bindCount).map((u) => u.toLowerCase()))
      .all<{ id: string; username: string }>();
    for (const row of rows.results ?? []) localUsers.set(row.username.toLowerCase(), row);
  }

  const remoteActors = await Promise.all(
    normalized.map((handle) =>
      handle.domain && env
        ? lookupRemoteHandle(`${handle.username.toLowerCase()}@${handle.domain.toLowerCase()}`, env)
        : null,
    ),
  );

  const resolved: ResolvedMention[] = [];
  const seenUserIds = new Set<string>();
  for (let i = 0; i < normalized.length; i++) {
    const handle = normalized[i];
    if (!handle.domain) {
      const user = localUsers.get(handle.username.toLowerCase());
      if (!user || seenUserIds.has(user.id)) continue;
      seenUserIds.add(user.id);
      resolved.push({ username: user.username, user_id: user.id });
      continue;
    }
    const actor = remoteActors[i];
    if (!actor) continue;
    resolved.push({
      username: handle.username,
      domain: handle.domain,
      url: actor.actorUrl,
      name: actor.displayName ?? actor.preferredUsername ?? handle.username,
    });
  }
  return JSON.stringify(resolved);
}

// Notification helpers
export async function insertNotification(
  db: D1Database,
  userId: string,
  type: string,
  postId: string,
  fromUserId?: string,
): Promise<void> {
  await db
    .prepare('INSERT INTO notifications (user_id, type, post_id, actor_id) VALUES (?, ?, ?, ?)')
    .bind(userId, type, postId, fromUserId ?? null)
    .run();
}

export async function insertAdminAlert(
  db: D1Database,
  postId: string,
  category: string,
  priority: string,
): Promise<void> {
  await db
    .prepare('INSERT INTO admin_alerts (id, post_id, category, priority) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), postId, category, priority)
    .run();
}

// Business days helper
export function addBusinessDays(date: Date, days: number): Date {
  const result = new Date(date);
  let remaining = days;
  while (remaining > 0) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) remaining--;
  }
  return result;
}

// Batch get fresh, reload, and bookmark status for a set of post IDs
export async function batchGetFreshAndBookmarkStatus(
  db: D1Database,
  userId: string | null,
  postIds: string[],
): Promise<{ freshed: Set<string>; reloaded: Set<string>; bookmarked: Set<string> }> {
  if (!userId || postIds.length === 0) {
    return { freshed: new Set(), reloaded: new Set(), bookmarked: new Set() };
  }

  const placeholders = postIds.map(() => '?').join(',');

  const [freshResult, reloadResult, bookmarkResult] = await Promise.all([
    db
      .prepare(`SELECT post_id FROM freshs WHERE user_id = ? AND post_id IN (${placeholders})`)
      .bind(userId, ...postIds)
      .all(),
    db
      .prepare(`SELECT post_id FROM shares WHERE user_id = ? AND post_id IN (${placeholders})`)
      .bind(userId, ...postIds)
      .all(),
    db
      .prepare(`SELECT post_id FROM bookmarks WHERE user_id = ? AND post_id IN (${placeholders})`)
      .bind(userId, ...postIds)
      .all(),
  ]);

  return {
    freshed: new Set(freshResult.results?.map((r: Record<string, unknown>) => r.post_id as string) || []),
    reloaded: new Set(reloadResult.results?.map((r: Record<string, unknown>) => r.post_id as string) || []),
    bookmarked: new Set(bookmarkResult.results?.map((r: Record<string, unknown>) => r.post_id as string) || []),
  };
}

// ── Reactions helper ──

export async function ensureReactionsTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS reactions (
           post_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL,
           created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           PRIMARY KEY (post_id, user_id, emoji))`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_reactions_post ON reactions(post_id)').run();
  } catch (e) {
    console.error('Failed to ensure reactions table:', e);
  }
}

// ── Arcade / game helpers ──

export const ARCADE_EVENT_TYPES = new Set(['view', 'fresh', 'reply', 'fullscreen', 'share']);
export const MAX_ARCADE_EVENTS_PER_REQUEST = 200;
const BATCH_CHUNK_SIZE = 100;

export async function runBatched(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_CHUNK_SIZE) {
    await db.batch(statements.slice(i, i + BATCH_CHUNK_SIZE));
  }
}
