<script lang="ts">
// Theia agent panel: picks the active encrypted BYOK credential and renders
// the in-browser agent chat. Credential management lives in Settings > Theia;
// the Vault key stays client-side and the Worker never sees it.
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { navigate } from '../../navigation.ts';
import { theiaCredentialStore } from '../../theia/agent-wiring.ts';
import type { TheiaSessionEvent } from '../../theia/events.ts';
import {
  getTheiaActiveCredentialId,
  setTheiaActiveCredentialId,
  THEIA_ACTIVE_CREDENTIAL_EVENT,
} from '../../theia/prefs.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';
import type { TheiaCredentialEntry } from '../../theia/vault-credentials.ts';
import { isVaultUnlocked, subscribeVault, tryDeviceUnlock } from '../../vault/session.ts';
import TheiaAgentChat from './TheiaAgentChat.svelte';

let {
  runtime,
  phase,
  userId,
  onEvents,
  pendingPrompt = null,
  onCredentialChange,
  onViewActivity,
}: {
  runtime: TheiaRuntime | null;
  phase: TheiaPhase;
  userId: string;
  onEvents?: (events: TheiaSessionEvent[]) => void;
  pendingPrompt?: { id: number; text: string } | null;
  onCredentialChange?: (credential: TheiaProviderCredential | null) => void;
  onViewActivity?: () => void;
} = $props();

const credentialStore = theiaCredentialStore();

let vaultChecked = $state(false);
let vaultUnlocked = $state(false);
let loadingCredentials = $state(false);
let credentials = $state<TheiaCredentialEntry[]>([]);
let selectedCredentialId = $state<string | null>(getTheiaActiveCredentialId());
let credentialsError = $state<string | null>(null);
let disposed = false;

const selectedCredential = $derived(credentials.find((entry) => entry.id === selectedCredentialId)?.credential ?? null);

$effect(() => {
  onCredentialChange?.(selectedCredential);
});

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
  const onCredentialChangeEvent = (event: Event) => {
    if (disposed) return;
    const detail = (event as CustomEvent<string | null>).detail ?? getTheiaActiveCredentialId();
    if (detail && credentials.some((entry) => entry.id === detail)) {
      selectedCredentialId = detail;
      return;
    }
    if (vaultUnlocked) void loadCredentials();
  };
  window.addEventListener(THEIA_ACTIVE_CREDENTIAL_EVENT, onCredentialChangeEvent);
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
    window.removeEventListener(THEIA_ACTIVE_CREDENTIAL_EVENT, onCredentialChangeEvent);
  };
});
</script>

<section class="theia-panel" aria-label={$translate('theia.agent')}>
  {#if !vaultChecked}
    <p class="theia-panel-note">{$translate('theia.connecting')}</p>
  {:else if !vaultUnlocked}
    <div class="theia-panel-hint">
      <span class="theia-hint-glyph" aria-hidden="true">{@html iconMarkup('lock', { width: '20', height: '20' })}</span>
      <p class="theia-hint">{$translate('theia.chat_vault_locked')}</p>
      <button class="theia-button theia-button--primary" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {:else if loadingCredentials && credentials.length === 0}
    <p class="theia-panel-note">{$translate('theia.connecting')}</p>
  {:else if !selectedCredential}
    <div class="theia-panel-hint">
      <span class="theia-hint-glyph" aria-hidden="true">{@html iconMarkup('key', { width: '20', height: '20' })}</span>
      <p class="theia-hint">{$translate('theia.chat_needs_connection')}</p>
      <button class="theia-button theia-button--primary" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {:else}
    <TheiaAgentChat
      {runtime}
      {phase}
      credential={selectedCredential}
      credentialId={selectedCredentialId}
      {userId}
      {onEvents}
      {pendingPrompt}
      {onViewActivity}
    />
  {/if}
  {#if credentialsError}
    <p class="theia-error" role="alert">{credentialsError}</p>
  {/if}
</section>

<style>
  .theia-panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .theia-panel-note {
    margin: 0;
    padding: 32px 12px;
    color: var(--text-muted);
    font-size: 0.88rem;
    text-align: center;
  }
  .theia-panel-hint {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 36px 16px;
    text-align: center;
  }
  .theia-hint-glyph {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 16px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-hint {
    margin: 0;
    max-width: 320px;
    color: var(--text-secondary);
    font-size: 0.92rem;
    line-height: 1.5;
  }
  .theia-button {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: 8px 16px;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-button:hover {
    background: var(--bg-hover);
  }
  .theia-button--primary {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-button--primary:hover {
    background: var(--primary-hover);
  }
  .theia-error {
    margin: 0;
    border-radius: 18px;
    background: var(--danger-soft);
    color: var(--danger-text);
    padding: 10px 14px;
    white-space: pre-wrap;
    word-break: break-word;
    text-align: center;
    font-size: 0.85rem;
  }
</style>
