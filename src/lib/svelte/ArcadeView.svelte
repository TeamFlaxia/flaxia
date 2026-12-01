<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
import { onMount } from 'svelte';
import { getBottomNav } from '../../lib/bottom-nav-setup.ts';
import { navigate } from '../../lib/navigation.ts';
import { viewToPath } from '../../lib/view-nav.ts';
import ArcadePage from './arcade/ArcadePage.svelte';
import ShellLayout from './ShellLayout.svelte';
import { getSessionUser } from './session.ts';

let { gameId = '' }: { gameId?: string } = $props();

type ArcadeUser = {
  id: string;
  username: string;
  display_name?: string;
  avatar_key?: string;
  badge_type?: string | null;
};

// The root layout load resolves the session before the route mounts, so the
// first feed request already knows whether recommendations are available.
// `getSessionUser` reads inlined boot data synchronously; we adopt it in
// onMount after `initI18n()` resolves. `currentUser` stays undefined until
// then so SSR and the first client render match.
let currentUser = $state<ArcadeUser | undefined>(undefined);
let navProps: Record<string, unknown> = $state({});

// Gate ArcadePage behind a single `ready` transition so it mounts exactly once,
// with `currentUser` already final. Previously `{#key currentUser...}` remounted
// ArcadePage when a signed-in user resolved, running its onMount (feed + HEAD
// probe + iframe) twice. The placeholder reserves the `.arcade-page` box so the
// swap keeps layout stable (low CLS). No `{#key}`: later `currentUser` changes
// never remount ArcadePage.
let ready = $state(false);

onMount(() => {
  void (async () => {
    const { initI18n } = await import('../../lib/i18n.ts');
    const { leftNavCallbacks } = await import('../../lib/left-nav-handlers.ts');
    await initI18n();
    const user = getSessionUser() ?? undefined;
    currentUser = user;
    getBottomNav()?.setActiveItem('arcade');
    navProps = {
      activeItem: 'arcade',
      currentUser: user,
      ...leftNavCallbacks({
        navigate: (view, postId, username) => void navigate(viewToPath(view, postId, username)),
        getCurrentUsername: () => user?.username ?? null,
      }),
    };
    // Single transition: ArcadePage mounts once, after `currentUser` is final.
    ready = true;
  })();
});
</script>

<ShellLayout {navProps} showRightPanel={false}>
  {#if ready}
    <ArcadePage
      sandboxOrigin={import.meta.env.VITE_SANDBOX_ORIGIN || 'https://sandbox.flaxia.app'}
      currentUser={currentUser ?? null}
      initialGameId={gameId || undefined}
      onBack={() => void navigate('/home')}
    />
  {:else}
    <div class="arcade-page arcade-page--placeholder" aria-hidden="true"></div>
  {/if}
</ShellLayout>

<style>
  /* Reserve the ArcadePage box before it mounts so the swap does not shift. */
  .arcade-page--placeholder {
    display: flex;
    flex-direction: column;
    width: 100%;
    min-width: 0;
    flex: 1;
    overflow: hidden;
    background: var(--bg-primary);
    position: relative;
  }
</style>
