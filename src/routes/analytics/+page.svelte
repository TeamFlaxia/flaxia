<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onMount } from 'svelte';
import { resolveAuthRedirect } from '../../lib/auth-guard.ts';
import { navigate } from '../../lib/navigation.ts';
import AnalyticsPage from '../../lib/svelte/AnalyticsPage.svelte';
import ShellLayout from '../../lib/svelte/ShellLayout.svelte';
import { getSessionUser } from '../../lib/svelte/session.ts';

let user = $state<Record<string, unknown> | null>(null);

onMount(() => {
  const session = getSessionUser();
  const redirect = resolveAuthRedirect('/analytics', Boolean(session));
  if (redirect) {
    void navigate(redirect.path, { replaceState: true });
    return;
  }
  user = (session ?? null) as unknown as Record<string, unknown> | null;
});
</script>

<ShellLayout navProps={{ activeItem: 'profile', currentUser: user }} showRightPanel={false}>
  {#if user}
    <AnalyticsPage />
  {/if}
</ShellLayout>
