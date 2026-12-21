import type { Context } from 'hono';

export const EXACT_DUPLICATE_CONDITION = `(
  p.actor_id IS NOT NULL OR trim(p.text) = '' OR NOT EXISTS (
    SELECT 1 FROM posts dup
    WHERE dup.user_id = p.user_id
      AND dup.text = p.text
      AND dup.status = 'published'
      AND dup.hidden = 0
      AND dup.parent_id IS p.parent_id
      AND (dup.created_at > p.created_at OR (dup.created_at = p.created_at AND dup.rowid > p.rowid))
  )
)`;

export const EXACT_DUPLICATE_FILTER = `AND ${EXACT_DUPLICATE_CONDITION}`;

/**
 * Session-less visibility gate for posts-derived game media. Origins that
 * resolve media without a viewer session (the sandbox origin, the OGP player,
 * the `/api/wvfs-zip` same-origin alias) must never resolve followers-only
 * (`private`) or `direct` posts, moderated (`hidden`) posts or drafts. This
 * mirrors the row-level check in game-loader-public.ts; keep the two in sync.
 * A missing/legacy `visibility` value defaults to public.
 */
export async function getPubliclyVisiblePost<T>(db: D1Database, postId: string, columns: string): Promise<T | null> {
  return db
    .prepare(
      `SELECT ${columns} FROM posts
       WHERE id = ? AND hidden = 0 AND status = 'published'
         AND (visibility IN ('public', 'unlisted') OR visibility IS NULL)`,
    )
    .bind(postId)
    .first() as Promise<T | null>;
}

/**
 * `GET /api/wvfs-zip/:postId/*` on the main origin: the sandbox origin
 * resolves keys without a session, so this same-origin alias must not forward
 * private/direct, hidden or draft posts either. Ads resolve on the sandbox
 * origin independently (`active = 1`), so they keep the alias alive. On a D1
 * outage the alias keeps the legacy fail-open redirect (no availability
 * regression); the sandbox origin applies the same gate as a second line of
 * defense.
 */
export async function serveWvfsZipAlias<E extends { Bindings: { DB: D1Database } }>(c: Context<E>): Promise<Response> {
  const postId = c.req.param('postId');
  if (postId && c.env.DB) {
    try {
      const visible = await getPubliclyVisiblePost(c.env.DB, postId, '1');
      if (!visible) {
        const ad = await c.env.DB.prepare("SELECT 1 FROM ads WHERE id = ? AND payload_type = 'zip' AND active = 1")
          .bind(postId)
          .first();
        if (!ad) {
          return c.json({ error: 'Not found' }, 404);
        }
      }
    } catch (error) {
      // Proceed with the redirect on DB failure (legacy fail-open), but leave
      // a trace: the sandbox origin re-applies the gate as a second defense.
      console.error('WVFS alias visibility check failed:', error);
    }
  }
  // 302: a later visibility change must not linger as a cached redirect.
  return c.redirect(`https://sandbox.flaxia.app${c.req.path}`, 302);
}
