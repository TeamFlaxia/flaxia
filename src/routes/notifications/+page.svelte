<script lang="ts">
import { onMount } from 'svelte';
import { navigate } from '../../lib/navigation.ts';
import type { Notification } from '../../lib/notifications/types.ts';
import { fetchNotifications, invalidateNotificationsCache } from '../../lib/notifications-api.ts';
import NotificationsPage from '../../lib/svelte/NotificationsPage.svelte';
// biome-ignore lint/correctness/noUnusedImports: rendered in markup
import ShellLayout from '../../lib/svelte/ShellLayout.svelte';
import { getSessionUser } from '../../lib/svelte/session.ts';
import { setNotificationUnreadCount } from '../../lib/unread-badges.ts';

let notifications = $state<Notification[]>([]);
let unreadCount = $state(0);
let currentUser = $state<Record<string, unknown> | null>(null);
let ready = $state(false);

onMount(() => {
  void (async () => {
    const user = getSessionUser();
    if (!user) {
      void navigate('/explore', { replaceState: true });
      return;
    }
    currentUser = user as unknown as Record<string, unknown>;
    try {
      const data = await fetchNotifications();
      notifications = data.notifications as Notification[];
      unreadCount = data.unread_count;
      setNotificationUnreadCount(data.unread_count);
    } catch {
      notifications = [];
      unreadCount = 0;
    }
    ready = true;
  })();
});

async function markAllRead(): Promise<boolean> {
  // Only clear local/badge state when the server actually marked them read;
  // a failed request must not hide a still-unread inbox.
  const res = await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' }).catch(() => null);
  if (!res?.ok) return false;
  invalidateNotificationsCache();
  const { clearNativeBadge } = await import('../../lib/native-notify.ts');
  await clearNativeBadge();
  unreadCount = 0;
  setNotificationUnreadCount(0);
  return true;
}
</script>

<ShellLayout navProps={{ activeItem: 'notifications', unreadCount, currentUser }} showRightPanel={false}>
  {#if ready}
    <NotificationsPage
      {notifications}
      {unreadCount}
      onMarkAllRead={markAllRead}
      onNavigateToPost={(postId) => void navigate(`/thread/${postId}`)}
    />
  {:else}
    <div class="notifications-empty fx-display">{''}</div>
  {/if}
</ShellLayout>
