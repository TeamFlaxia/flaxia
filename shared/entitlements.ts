/**
 * Client-side view of plan entitlements. These caps mirror
 * `functions/lib/attachments.ts`; the server is always authoritative.
 */

/** Multi-media attachment limits (mirrors functions/lib/attachments.ts). */
export const MAX_MEDIA_ATTACHMENTS = 4;
export const MAX_MEDIA_ATTACHMENTS_PLUS = 32;

/** Minimal user shape needed to resolve plan entitlements. */
export type EntitlementUser = { badge_type?: string | null; role?: string | null } | null | undefined;

/**
 * Roles granted Flaxia+ without a paid subscription.
 *
 * `reviewer` keeps its dedicated review entitlement; `admin` is a special
 * permission so administrators can use Flaxia+ features without subscribing.
 */
export const PLUS_GRANTED_ROLES = ['reviewer', 'admin'] as const;

/** True when the user's DB-controlled role grants Flaxia+ on its own. */
export function hasPlusRole(user: EntitlementUser): boolean {
  const role = user?.role;
  return typeof role === 'string' && (PLUS_GRANTED_ROLES as readonly string[]).includes(role);
}

/**
 * Flaxia+ is signalled by an active-subscription avatar badge. `badge_type` is
 * only set for active/trialing subscribers, matching `getUserPlan().isActive`.
 * Roles in `PLUS_GRANTED_ROLES` are granted Flaxia+ specially.
 */
export function isPlusUser(user: EntitlementUser): boolean {
  return Boolean(user?.badge_type) || hasPlusRole(user);
}

/**
 * Post text colors are a Flaxia+ entitlement. Reviewers and admins get the same
 * access as name colors (see `functions/api/routes/users.ts`).
 */
export function canUsePostColors(user: EntitlementUser): boolean {
  return user?.badge_type === 'flaxia_plus' || hasPlusRole(user);
}

/** Attachment ceiling for a user: Flaxia+ gets the larger cap. */
export function maxMediaAttachmentsForUser(user: EntitlementUser): number {
  return isPlusUser(user) ? MAX_MEDIA_ATTACHMENTS_PLUS : MAX_MEDIA_ATTACHMENTS;
}
