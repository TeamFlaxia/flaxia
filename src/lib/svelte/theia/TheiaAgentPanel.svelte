<script lang="ts">
// Theia agent panel: Personal Vault unlock, encrypted BYOK model connections
// and the in-browser agent chat. The Vault key stays client-side; the Worker
// never sees it or the decrypted provider keys.
import { onDestroy, onMount, tick } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { mountVaultUnlock } from '../../mail/vault-unlock.ts';
import { theiaCredentialStore } from '../../theia/agent-wiring.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';
import type { TheiaCredentialEntry } from '../../theia/vault-credentials.ts';
import { isVaultUnlocked, subscribeVault, tryDeviceUnlock } from '../../vault/session.ts';
import TheiaAgentChat from './TheiaAgentChat.svelte';
import TheiaModelConnections from './TheiaModelConnections.svelte';

let { runtime, phase }: { runtime: TheiaRuntime | null; phase: TheiaPhase } = $props();

const credentialStore = theiaCredentialStore();

let vaultChecked = $state(false);
let vaultUnlocked = $state(false);
let loadingCredentials = $state(false);
let credentials = $state<TheiaCredentialEntry[]>([]);
let invalidIds = $state<string[]>([]);
let selectedCredentialId = $state<string | null>(null);
let credentialsError = $state<string | null>(null);
let unlockHost = $state<HTMLDivElement | undefined>();
let unlockHandle: { destroy: () => void } | null = null;
let destroyed = false;

const selectedCredential = $derived(credentials.find((entry) => entry.id === selectedCredentialId)?.credential ?? null);

function selectCredential(id: string): void {
  selectedCredentialId = id;
}

async function ensureUnlockForm(): Promise<void> {
  if (vaultUnlocked || unlockHandle || destroyed) return;
  await tick();
  if (destroyed || vaultUnlocked || unlockHandle || !unlockHost) return;
  unlockHandle = mountVaultUnlock(unlockHost, () => {
    vaultChecked = true;
    vaultUnlocked = true;
    void loadCredentials();
  });
}

async function loadCredentials(): Promise<void> {
  if (loadingCredentials) return;
  if (!isVaultUnlocked()) {
    vaultUnlocked = false;
    return;
  }
  loadingCredentials = true;
  credentialsError = null;
  try {
    const result = await credentialStore.list();
    if (destroyed) return;
    credentials = result.credentials;
    invalidIds = result.invalidIds;
    if (selectedCredentialId && !credentials.some((entry) => entry.id === selectedCredentialId)) {
      selectedCredentialId = null;
    }
    if (!selectedCredentialId && credentials.length > 0) {
      selectedCredentialId = credentials[0].id;
    }
  } catch (error) {
    if (destroyed) return;
    if (!isVaultUnlocked()) {
      vaultUnlocked = false;
    } else {
      credentialsError = error instanceof Error ? error.message : String(error);
    }
  } finally {
    loadingCredentials = false;
  }
}

onMount(() => {
  let disposed = false;
  const unsubscribe = subscribeVault(() => {
    if (disposed) return;
    const unlocked = isVaultUnlocked();
    if (unlocked === vaultUnlocked) return;
    vaultChecked = true;
    vaultUnlocked = unlocked;
    if (unlocked) {
      void loadCredentials();
      return;
    }
    credentials = [];
    invalidIds = [];
    selectedCredentialId = null;
    unlockHandle?.destroy();
    unlockHandle = null;
    void ensureUnlockForm();
  });
  void (async () => {
    await tryDeviceUnlock().catch(() => false);
    if (disposed) return;
    vaultChecked = true;
    vaultUnlocked = isVaultUnlocked();
    if (vaultUnlocked) {
      await loadCredentials();
    } else {
      await ensureUnlockForm();
    }
  })();
  return () => {
    disposed = true;
    unsubscribe();
  };
});

onDestroy(() => {
  destroyed = true;
  unlockHandle?.destroy();
  unlockHandle = null;
});
</script>

<section class="theia-panel" aria-label={$translate('theia.agent')}>
  <h2>{$translate('theia.agent')}</h2>
  {#if !vaultChecked}
    <p class="theia-hint">{$translate('theia.connecting')}</p>
  {:else if !vaultUnlocked}
    <div class="theia-vault-locked">
      <p class="theia-vault-title">{$translate('theia.vault_locked')}</p>
      <p class="theia-hint">{$translate('theia.vault_unlock_hint')}</p>
      <div class="theia-vault-unlock" bind:this={unlockHost}></div>
    </div>
  {:else}
    <TheiaModelConnections
      store={credentialStore}
      {credentials}
      {invalidIds}
      selectedId={selectedCredentialId}
      onSelect={selectCredential}
      onChanged={loadCredentials}
    />
    {#if credentialsError}
      <p class="theia-error" role="alert">{credentialsError}</p>
    {/if}
    <TheiaAgentChat {runtime} {phase} credential={selectedCredential} />
  {/if}
</section>

<style>
  .theia-panel {
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
    background: var(--bg-elevated);
    padding: 14px;
  }
  .theia-panel h2 {
    margin: 0 0 10px;
    font-size: 1rem;
    font-family: var(--font-display);
  }
  .theia-hint {
    margin: 0 0 8px;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .theia-error {
    margin: 0 0 8px;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.85rem;
  }
  .theia-vault-locked {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .theia-vault-title {
    margin: 0;
    font-weight: 600;
    color: var(--text-primary);
  }
  .theia-vault-unlock {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 10px;
  }
</style>
