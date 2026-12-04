import { Hono } from 'hono';
import { hasPlusRole } from '../../../shared/entitlements.ts';
import { isAdmin } from '../../lib/admin';
import { extendSession, getSessionToken } from '../../lib/auth';
import { equippedTitleFields } from '../../lib/titles';
import { requireAuth } from '../helpers';
import type { Bindings, Variables } from '../types';

const me = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// GET /api/me - check auth state
me.get('/me', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Not authenticated' }, 401);
    }

    // Extend session (sliding window) - keep user logged in if active
    const token = getSessionToken(c.req.raw);
    if (token) {
      await extendSession(c.env, token);
    }

    // Keep this dedicated review entitlement independent from Stripe
    // subscription webhooks. It is keyed by a DB-controlled role, never by
    // the user-supplied email address (which is not verified). Admins are
    // granted Flaxia+ specially under the same rule.
    const isPlusGrantedAccount = hasPlusRole(user) || isAdmin(c.env, user);
    const userForResponse =
      isPlusGrantedAccount && user.badge_type !== 'flaxia_plus' ? { ...user, badge_type: 'flaxia_plus' } : user;
    if (isPlusGrantedAccount && user.badge_type !== 'flaxia_plus') {
      // COALESCE: badge_type is NULL for accounts that never had a
      // subscription, and `NULL != 'flaxia_plus'` evaluates to NULL (no row).
      await c.env.DB.prepare(
        "UPDATE users SET badge_type = 'flaxia_plus' WHERE id = ? AND COALESCE(badge_type, '') != 'flaxia_plus'",
      )
        .bind(user.id)
        .run();
    }

    // Resolve the equipped title (achievement) so clients can render the
    // badge and title from this single identity payload.
    const titleFields = await equippedTitleFields(c.env.DB, user.equipped_title_id);

    return c.json({
      user: {
        ...userForResponse,
        ...titleFields,
        ng_words: JSON.parse(user.ng_words ?? '[]') as string[],
      },
    });
  } catch (error: unknown) {
    console.error('Auth check error:', error);
    return c.json({ error: 'Auth check failed' }, 500);
  }
});

export default me;
