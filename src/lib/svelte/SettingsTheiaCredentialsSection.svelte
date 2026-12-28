<script lang="ts">
// Settings > Theia: Personal Vault unlock and encrypted BYOK model connections.
// The Vault key stays client-side; the Worker never sees it or provider keys.
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onDestroy, onMount, tick } from 'svelte';
import { t } from '../i18n.ts';
import { mountVaultUnlock } from '../mail/vault-unlock.ts';
import { theiaCredentialStore } from '../theia/agent-wiring.ts';
import {
  getTheiaActiveCredentialId,
  setTheiaActiveCredentialId,
  THEIA_ACTIVE_CREDENTIAL_EVENT,
} from '../theia/prefs.ts';
import type { TheiaCredentialEntry } from '../theia/vault-credentials.ts';
import { isVaultUnlocked, subscribeVault, tryDeviceUnlock } from '../vault/session.ts';
import TheiaModelConnections from './theia/TheiaModelConnections.svelte';

const credentialStore = theiaCredentialStore();

let vaultChecked = $state(false);
let vaultUnlocked = $state(false);
let loadingCredentials = $state(false);
let credentials = $state<TheiaCredentialEntry[]>([]);
let invalidIds = $state<string[]>([]);
let selectedCredentialId = $state<string | null>(getTheiaActiveCredentialId());
let credentialsError = $state<string | null>(null);
let unlockHost = $state<HTMLDivElement | undefined>();
let unlockHandle: { destroy: () => void } | null = null;
let destroyed = false;

function selectCredential(id: string): void {
  selectedCredentialId = id;
  setTheiaActiveCredentialId(id);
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
    credentials = [];
    invalidIds = [];
    return;
  }
  loadingCredentials = true;
  credentialsError = null;
  try {
    const result = await credentialStore.list();
    if (destroyed) return;
    credentials = result.credentials;
    invalidIds = result.invalidIds;
    const stored = selectedCredentialId ?? getTheiaActiveCredentialId();
    const next = stored && credentials.some((entry) => entry.id === stored) ? stored : (credentials[0]?.id ?? null);
    selectedCredentialId = next;
    if (getTheiaActiveCredentialId() !== next) setTheiaActiveCredentialId(next);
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
  const onCredentialChange = (event: Event) => {
    if (disposed) return;
    const detail = (event as CustomEvent<string | null>).detail ?? getTheiaActiveCredentialId();
    if (detail && credentials.some((entry) => entry.id === detail)) {
      selectedCredentialId = detail;
      return;
    }
    if (vaultUnlocked) void loadCredentials();
  };
  window.addEventListener(THEIA_ACTIVE_CREDENTIAL_EVENT, onCredentialChange);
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
    window.removeEventListener(THEIA_ACTIVE_CREDENTIAL_EVENT, onCredentialChange);
  };
});

onDestroy(() => {
  destroyed = true;
  unlockHandle?.destroy();
  unlockHandle = null;
});
</script>

<h2>{t('settings.theia_models')}</h2>
<p class="settings-row-label">{t('settings.theia_tokens_hint')}</p>

{#if !vaultChecked}
  <p class="settings-row-label">{t('theia.connecting')}</p>
{:else if !vaultUnlocked}
  <div class="theia-settings-vault">
    <p class="theia-settings-vault-title">{t('theia.vault_locked')}</p>
    <p class="settings-row-label">{t('theia.vault_unlock_hint')}</p>
    <div class="theia-settings-vault-unlock" bind:this={unlockHost}></div>
  </div>
{:else}
  {#if loadingCredentials}
    <p class="settings-row-label">{t('theia.connecting')}</p>
  {/if}
  <TheiaModelConnections
    store={credentialStore}
    {credentials}
    {invalidIds}
    selectedId={selectedCredentialId}
    onSelect={selectCredential}
    onChanged={loadCredentials}
  />
  {#if credentialsError}
    <p class="theia-settings-error" role="alert">{credentialsError}</p>
  {/if}
{/if}

<style>
  .theia-settings-vault {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .theia-settings-vault-title {
    margin: 0;
    font-weight: 600;
    color: var(--text-primary);
  }
  .theia-settings-vault-unlock {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 10px;
  }
  .theia-settings-error {
    margin: 8px 0 0;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.85rem;
  }
</style>
