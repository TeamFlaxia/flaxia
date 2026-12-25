<script lang="ts">
import { onMount } from 'svelte';
import { page } from '$app/state';
import { ensureBottomNav, getBottomNav } from '../../lib/bottom-nav-setup.ts';
import { leftNavCallbacks } from '../../lib/left-nav-handlers.ts';
import { navigate } from '../../lib/navigation.ts';
import { parseCurrentRoute, parseRoute } from '../../lib/router.ts';
import {
  clearUnreadBadges,
  getUnreadBadges,
  refreshUnreadBadges,
  subscribeUnreadBadges,
  type UnreadBadges,
} from '../../lib/unread-badges.ts';
import { viewToBottomNavId, viewToPath } from '../../lib/view-nav.ts';
import LeftNav from './LeftNav.svelte';
import RightPanel from './RightPanel.svelte';
import { getSessionUser } from './session.ts';

void LeftNav;
void RightPanel;
// Standalone shell slot for F6-F8 pages. The legacy three-column classes and
// role="main" landmark are kept so CSS and accessibility behave identically.
let {
  // biome-ignore lint/correctness/noUnusedVariables: Svelte snippet used in markup
  children,
  navProps = {},
  // biome-ignore lint/correctness/noUnusedVariables: Svelte prop used in markup
  showRightPanel = true,
}: {
  children: import('svelte').Snippet;
  navProps?: Record<string, unknown>;
  showRightPanel?: boolean;
} = $props();

// Routes set navProps after their async setup. Merge a synchronous fallback so
// the first render already has working nav handlers. `mounted` starts false so
// the SSR HTML and the first client render agree (the session is client-only).
let mounted = $state(false);
const fallbackNavProps = () => ({
  // The window.location-based helper is undefined during SSR; the pure parser
  // with the request URL highlights the same item before and after hydration.
  activeItem: parseRoute(page.url.pathname, page.url.search)?.view ?? 'home',
  currentUser: mounted ? (getSessionUser() ?? undefined) : undefined,
  ...leftNavCallbacks({
    navigate: (view: string, postId?: string, username?: string) => {
      void navigate(viewToPath(view, postId, username));
    },
    getCurrentUsername: () => getSessionUser()?.username ?? null,
  }),
});

void fallbackNavProps;

// Unread badges: the store is fed by refreshUnreadBadges() (here, on a poll)
// and by the notifications WebSocket (root layout). Explicit route props
// still win — the notifications page passes its own live unreadCount so
// mark-all-read updates the badge immediately.
let badges = $state<UnreadBadges>(getUnreadBadges());
const BADGE_POLL_MS = 60_000;

$effect(() => {
  const unsubscribe = subscribeUnreadBadges((next) => {
    badges = next;
  });
  return unsubscribe;
});

$effect(() => {
  getBottomNav()?.updateUnreadCount(badges.notifications);
});

// Poll while signed in (the WebSocket covers live notification arrivals in
// the browser; this also keeps the count fresh on native clients and picks
// up mail arrivals, which have no push channel). Sign-out clears the store
// so a guest shell never shows the previous account's badges.
$effect(() => {
  const user = navProps.currentUser ?? (mounted ? getSessionUser() : null);
  if (!user) {
    clearUnreadBadges();
    return;
  }
  void refreshUnreadBadges();
  const interval = window.setInterval(() => {
    if (!document.hidden) void refreshUnreadBadges();
  }, BADGE_POLL_MS);
  const onVisible = () => {
    if (!document.hidden) void refreshUnreadBadges();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisible);
  };
});

$effect(() => {
  getBottomNav()?.setActiveItem(viewToBottomNavId(String(navProps.activeItem ?? 'home')));
});

$effect(() => {
  const user = navProps.currentUser;
  getBottomNav()?.updateUser(user as never);
});

onMount(() => {
  mounted = true;
  void ensureBottomNav({
    navigate: (view, postId, username) => {
      void navigate(viewToPath(view, postId, username));
    },
    getCurrentUser: () => navProps.currentUser as never,
    getActiveItem: () => viewToBottomNavId(parseCurrentRoute()?.view ?? ''),
  }).then((nav) => {
    // navProps can resolve while the lazy nav is still loading; re-apply both
    // so the guest/login item never sticks for a signed-in user.
    nav.updateUser((navProps.currentUser as never) ?? null);
    nav.updateUnreadCount(badges.notifications);
    nav.setActiveItem(viewToBottomNavId(String(navProps.activeItem ?? 'home')));
  });
});
</script>

<div class="main-container">
  <LeftNav
    props={{
      ...fallbackNavProps(),
      unreadCount: badges.notifications,
      mailUnreadCount: badges.mail,
      ...navProps,
    }}
  />
  <div class="main-content" role="main">{@render children()}</div>
  {#if showRightPanel}
    <RightPanel />
  {/if}
</div>
