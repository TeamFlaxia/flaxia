<script lang="ts">
// Theia agent panel: picks the active encrypted BYOK credential and renders
// the in-browser agent chat. Credential management lives in Settings > Theia;
// the Vault key stays client-side and the Worker never sees it.
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { navigate } from '../../navigation.ts';
import { theiaCredentialStore } from '../../theia/agent-wiring.ts';
import {
  getTheiaActiveCredentialId,
  setTheiaActiveCredentialId,
  THEIA_ACTIVE_CREDENTIAL_EVENT,
} from '../../theia/prefs.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import type { TheiaCredentialEntry } from '../../theia/vault-credentials.ts';
import { isVaultUnlocked, subscribeVault, tryDeviceUnlock } from '../../vault/session.ts';
import TheiaAgentChat from './TheiaAgentChat.svelte';

let { runtime, phase }: { runtime: TheiaRuntime | null; phase: TheiaPhase } = $props();

const credentialStore = theiaCredentialStore();

let vaultChecked = $state(false);
let vaultUnlocked = $state(false);
let loadingCredentials = $state(false);
let credentials = $state<TheiaCredentialEntry[]>([]);
let selectedCredentialId = $state<string | null>(getTheiaActiveCredentialId());
let credentialsError = $state<string | null>(null);
let disposed = false;

const selectedCredential = $derived(credentials.find((entry) => entry.id === selectedCredentialId)?.credential ?? null);

function openSettings(): void {
  void navigate('/settings?category=theia');
}

async function loadCredentials(): Promise<void> {
  if (loadingCredentials) return;
  if (!isVaultUnlocked()) {
    vaultUnlocked = false;
    credentials = [];
    return;
  }
  loadingCredentials = true;
  credentialsError = null;
  try {
    const result = await credentialStore.list();
    if (disposed) return;
    credentials = result.credentials;
    const stored = getTheiaActiveCredentialId() ?? selectedCredentialId;
    const next = stored && credentials.some((entry) => entry.id === stored) ? stored : (credentials[0]?.id ?? null);
    selectedCredentialId = next;
    if (getTheiaActiveCredentialId() !== next) setTheiaActiveCredentialId(next);
  } catch (error) {
    if (disposed) return;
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
  disposed = false;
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
    selectedCredentialId = null;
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
    if (vaultUnlocked) await loadCredentials();
  })();
  return () => {
    disposed = true;
    unsubscribe();
    window.removeEventListener(THEIA_ACTIVE_CREDENTIAL_EVENT, onCredentialChange);
  };
});
</script>

<section class="theia-panel" aria-label={$translate('theia.agent')}>
  <h2>{$translate('theia.agent')}</h2>
  {#if !vaultChecked}
    <p class="theia-hint">{$translate('theia.connecting')}</p>
  {:else if !vaultUnlocked}
    <div class="theia-panel-hint">
      <p class="theia-hint">{$translate('theia.chat_vault_locked')}</p>
      <button class="theia-button" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {:else if loadingCredentials && credentials.length === 0}
    <p class="theia-hint">{$translate('theia.connecting')}</p>
  {:else if !selectedCredential}
    <div class="theia-panel-hint">
      <p class="theia-hint">{$translate('theia.chat_needs_connection')}</p>
      <button class="theia-button" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {:else}
    <TheiaAgentChat {runtime} {phase} credential={selectedCredential} />
  {/if}
  {#if credentialsError}
    <p class="theia-error" role="alert">{credentialsError}</p>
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
  .theia-panel-hint {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }
  .theia-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 14px;
    font: inherit;
    font-size: 0.9rem;
    cursor: pointer;
  }
  .theia-button:hover {
    background: var(--bg-hover);
  }
  .theia-error {
    margin: 8px 0 0;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.85rem;
  }
</style>
