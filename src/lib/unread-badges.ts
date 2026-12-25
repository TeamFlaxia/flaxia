// Global unread-badge state for the shell navigation (LeftNav + BottomNav).
//
// The legacy main.ts owned this: it fetched the notification/mail counts,
// kept them in module variables, and pushed them into every LeftNav instance
// (and, live, over the notifications WebSocket). When main.ts was removed
// (#420) the Svelte LeftNav kept its badge markup but nobody fed it counts
// any more, so the badges silently disappeared everywhere except on the
// notifications page itself. This module restores the single source of
// truth: ShellLayout polls it, the root layout feeds it from the WebSocket,
// and both navs render from it. Module state survives route changes because
// ShellLayout remounts per page while this store does not.

import { setNativeBadge } from './native-notify.ts';
import { fetchNotifications } from './notifications-api.ts';

export interface UnreadBadges {
  notifications: number;
  mail: number;
}

type Listener = (badges: UnreadBadges) => void;

let badges: UnreadBadges = { notifications: 0, mail: 0 };
const listeners = new Set<Listener>();

function normalize(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

function emit(): void {
  for (const listener of listeners) listener(badges);
}

export function getUnreadBadges(): UnreadBadges {
  return badges;
}

/** Subscribe to badge changes. Returns an unsubscribe function. */
export function subscribeUnreadBadges(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setNotificationUnreadCount(count: number): void {
  const next = normalize(count);
  if (badges.notifications === next) return;
  badges = { ...badges, notifications: next };
  setNativeBadge(next);
  emit();
}

export function setMailUnreadCount(count: number): void {
  const next = normalize(count);
  if (badges.mail === next) return;
  badges = { ...badges, mail: next };
  emit();
}

/** Drop both counts (sign-out / session loss) so no stale badge survives. */
export function clearUnreadBadges(): void {
  if (badges.notifications === 0 && badges.mail === 0) return;
  badges = { notifications: 0, mail: 0 };
  setNativeBadge(0);
  emit();
}

/** Shared badge label: numbers cap at `99+`, matching the legacy LeftNav. */
export function formatBadgeCount(count: number): string {
  const next = normalize(count);
  return next >= 99 ? '99+' : String(next);
}

// Refreshing on every ShellLayout mount would hammer the mail endpoint on
// each navigation; the notifications fetch already has a 10s TTL cache, so
// mirror that window here. The 60s poll in ShellLayout is well past it.
const REFRESH_TTL_MS = 10_000;
let lastRefreshAt = 0;
let refreshInFlight: Promise<void> | null = null;

/**
 * Fetch fresh counts: notifications via the cached inbox fetch, mail via its
 * dedicated unread endpoint (lazily imported, and failure-tolerant — mail
 * may be unconfigured/not-implemented, which must not hide the notification
 * badge). Skipped inside the TTL unless `force` is set.
 */
export function refreshUnreadBadges(options?: { force?: boolean }): Promise<void> {
  const now = Date.now();
  if (!options?.force && now - lastRefreshAt < REFRESH_TTL_MS) return Promise.resolve();
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const [data, mail] = await Promise.all([
        fetchNotifications(),
        import('./mail/api.ts').then((mod) => mod.getMailUnreadCount()).catch(() => null),
      ]);
      lastRefreshAt = Date.now();
      setNotificationUnreadCount(data.unread_count);
      if (mail !== null) setMailUnreadCount(mail);
    } catch {
      // fetchNotifications already falls back to an empty inbox on failure;
      // a throw here means something unexpected — keep the last counts.
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}
