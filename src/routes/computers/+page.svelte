<script lang="ts">
import { onMount } from 'svelte';
import { resolveAuthRedirect } from '../../lib/auth-guard.ts';
import { navigate } from '../../lib/navigation.ts';
// biome-ignore lint/correctness/noUnusedImports: rendered in markup
import ComputersPage from '../../lib/svelte/ComputersPage.svelte';
// biome-ignore lint/correctness/noUnusedImports: rendered in markup
import ShellLayout from '../../lib/svelte/ShellLayout.svelte';
import { getSessionUser } from '../../lib/svelte/session.ts';

// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let user = $state<{ id: string; username: string } | null>(null);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let ready = $state(false);

onMount(() => {
  void (async () => {
    const { initI18n } = await import('../../lib/i18n.ts');
    await initI18n();
    const session = getSessionUser();
    const redirect = resolveAuthRedirect('/computers', Boolean(session));
    if (redirect || !session) {
      await navigate(redirect?.path ?? '/login', { replaceState: true });
      return;
    }
    user = { id: session.id, username: session.username };
    ready = true;
  })();
});
</script>

<ShellLayout navProps={{ activeItem: 'computers', currentUser: user }} showRightPanel={false}>
  {#if ready && user}
    <ComputersPage currentUser={user} />
  {/if}
</ShellLayout>
