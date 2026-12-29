<script lang="ts">
// Theia model connections: BYOK provider credentials stored encrypted in the
// Personal Vault. Existing keys are never echoed back into the form, and the
// default model is chosen from the provider's fetched model list (no manual
// model-id text input).
import { translate } from '../../i18n-svelte.ts';
import { theiaTicketProvider } from '../../theia/agent-wiring.ts';
import {
  getTheiaProvider,
  isTheiaProviderId,
  normalizeTheiaApiKey,
  THEIA_PROVIDER_PRESETS,
} from '../../theia/models.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';
import type { TheiaCredentialEntry, TheiaCredentialStore } from '../../theia/vault-credentials.ts';
import TheiaModelPicker from './TheiaModelPicker.svelte';

let {
  store,
  credentials,
  invalidIds,
  selectedId,
  onSelect,
  onChanged,
  disabled = false,
}: {
  store: TheiaCredentialStore;
  credentials: TheiaCredentialEntry[];
  invalidIds: string[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onChanged: () => void | Promise<void>;
  disabled?: boolean;
} = $props();

let provider = $state<string>(THEIA_PROVIDER_PRESETS[0].id);
let apiKey = $state('');
let defaultModel = $state('');
let baseUrl = $state('');
let draftRevision = $state(0);
let saving = $state(false);
let busyId = $state<string | null>(null);
let message = $state<string | null>(null);
let errorText = $state<string | null>(null);
const ticketProvider = theiaTicketProvider();

const draftCredential = $derived.by((): TheiaProviderCredential | null => {
  if (!isTheiaProviderId(provider)) return null;
  const key = normalizeTheiaApiKey(apiKey);
  if (!key) return null;
  if (provider === 'byom') {
    const base = baseUrl.trim();
    if (!base || !/^https:\/\//i.test(base)) return null;
    return { provider, apiKey: key, baseUrl: base };
  }
  return { provider, apiKey: key };
});

function providerLabel(id: string): string {
  return isTheiaProviderId(id) ? getTheiaProvider(id).label : id;
}

function selectProvider(next: string): void {
  provider = next;
  defaultModel = '';
  draftRevision += 1;
}

function touchDraft(clearModel: boolean): void {
  if (clearModel) defaultModel = '';
  draftRevision += 1;
}

async function saveConnection(): Promise<void> {
  if (saving || disabled) return;
  message = null;
  errorText = null;
  if (!isTheiaProviderId(provider)) {
    errorText = $translate('theia.provider_required');
    return;
  }
  const key = normalizeTheiaApiKey(apiKey);
  if (!key) {
    errorText = $translate('theia.api_key_required');
    return;
  }
  const model = defaultModel.trim();
  if (!model) {
    errorText = $translate('theia.model_required_hint');
    return;
  }
  const credential: TheiaProviderCredential = { provider, apiKey: key, defaultModel: model };
  if (provider === 'byom') {
    const base = baseUrl.trim();
    if (!base) {
      errorText = $translate('theia.base_url_required');
      return;
    }
    if (!/^https:\/\//i.test(base)) {
      errorText = $translate('theia.base_url_https');
      return;
    }
    credential.baseUrl = base;
  }
  saving = true;
  try {
    const savedId = await store.save(null, credential);
    apiKey = '';
    defaultModel = '';
    baseUrl = '';
    draftRevision += 1;
    message = $translate('theia.connection_saved');
    await onChanged();
    onSelect(savedId);
  } catch (error) {
    errorText = error instanceof Error ? error.message : String(error);
  } finally {
    saving = false;
  }
}

async function deleteConnection(id: string): Promise<void> {
  if (busyId || disabled) return;
  message = null;
  errorText = null;
  busyId = id;
  try {
    await store.remove(id);
    message = $translate('theia.connection_deleted');
    await onChanged();
  } catch (error) {
    errorText = error instanceof Error ? error.message : String(error);
  } finally {
    busyId = null;
  }
}
</script>

<div class="theia-connections">
  <h3>{$translate('theia.model_connections')}</h3>
  <details class="theia-connection-details" open={credentials.length === 0}>
    <summary>{$translate('theia.save_connection')}</summary>
    <form
      class="theia-connection-form"
      onsubmit={(event) => {
        event.preventDefault();
        void saveConnection();
      }}
    >
      <label for="theia-provider">{$translate('theia.provider')}</label>
      <select
        id="theia-provider"
        value={provider}
        onchange={(event) => selectProvider(event.currentTarget.value)}
        disabled={disabled || saving}
      >
        {#each THEIA_PROVIDER_PRESETS as preset (preset.id)}
          <option value={preset.id}>{preset.label}</option>
        {/each}
      </select>
      {#if provider === 'byom'}
        <label for="theia-base-url">{$translate('theia.base_url')}</label>
        <input
          id="theia-base-url"
          type="url"
          bind:value={baseUrl}
          oninput={() => touchDraft(true)}
          placeholder={$translate('theia.base_url_placeholder')}
          autocomplete="off"
          spellcheck="false"
          disabled={disabled || saving}
        />
      {/if}
      <label for="theia-api-key">{$translate('theia.api_key')}</label>
      <input
        id="theia-api-key"
        type="password"
        bind:value={apiKey}
        oninput={() => touchDraft(false)}
        placeholder={$translate('theia.api_key_placeholder')}
        autocomplete="off"
        disabled={disabled || saving}
      />
      <span class="theia-form-label">{$translate('theia.model')}</span>
      {#if draftCredential}
        <TheiaModelPicker
          credentialId={`draft-${draftRevision}`}
          credential={draftCredential}
          model={defaultModel}
          {ticketProvider}
          autoLoad={false}
          placement="bottom"
          fullWidth
          disabled={disabled || saving}
          onSelect={(nextModel) => (defaultModel = nextModel)}
        />
      {:else}
        <p class="theia-model-hint">{$translate('theia.model_picker_hint')}</p>
      {/if}
      <button class="theia-button theia-button-primary" type="submit" disabled={disabled || saving}>
        {$translate('theia.save_connection')}
      </button>
    </form>
  </details>

  {#if errorText}
    <p class="theia-error" role="alert">{errorText}</p>
  {/if}
  {#if message}
    <p class="theia-status" role="status">{message}</p>
  {/if}
  {#if credentials.length === 0 && invalidIds.length === 0}
    <p class="theia-hint">{$translate('theia.no_connections')}</p>
  {/if}

  {#if credentials.length > 0}
    <ul class="theia-connection-list">
      {#each credentials as entry (entry.id)}
        <li class="theia-connection" class:theia-connection-active={entry.id === selectedId}>
          <div class="theia-connection-info">
            <strong>{providerLabel(entry.credential.provider)}</strong>
            {#if entry.credential.defaultModel}
              <span class="theia-connection-model">{entry.credential.defaultModel}</span>
            {/if}
            {#if entry.credential.baseUrl}
              <span class="theia-connection-base">{entry.credential.baseUrl}</span>
            {/if}
            {#if entry.id === selectedId}
              <span class="theia-connection-badge">{$translate('theia.active_connection')}</span>
            {/if}
          </div>
          <div class="theia-connection-actions">
            <button
              class="theia-button theia-button-primary"
              type="button"
              onclick={() => onSelect(entry.id)}
              disabled={disabled || entry.id === selectedId}
            >
              {$translate('theia.use_connection')}
            </button>
            <button
              class="theia-button theia-button-danger"
              type="button"
              onclick={() => void deleteConnection(entry.id)}
              disabled={disabled || busyId !== null}
            >
              {$translate('theia.delete_connection')}
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if invalidIds.length > 0}
    <div class="theia-invalid-connections">
      <h4>{$translate('theia.invalid_connections')}</h4>
      <ul class="theia-connection-list">
        {#each invalidIds as id (id)}
          <li class="theia-connection">
            <div class="theia-connection-info">
              <span class="theia-connection-base">{id}</span>
            </div>
            <div class="theia-connection-actions">
              <button
                class="theia-button theia-button-danger"
                type="button"
                onclick={() => void deleteConnection(id)}
                disabled={disabled || busyId !== null}
              >
                {$translate('theia.delete_connection')}
              </button>
            </div>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .theia-connections {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .theia-connections h3 {
    margin: 0;
    font-size: 0.95rem;
  }
  .theia-connections h4 {
    margin: 0 0 6px;
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .theia-connection-details {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 8px 10px;
  }
  .theia-connection-details summary {
    cursor: pointer;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .theia-connection-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 10px;
  }
  .theia-connection-form label {
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .theia-form-label {
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .theia-model-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.82rem;
    line-height: 1.45;
  }
  .theia-connection-form input,
  .theia-connection-form select {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 7px 9px;
    font: inherit;
    font-size: 0.88rem;
  }
  .theia-connection-form button {
    align-self: flex-start;
    margin-top: 4px;
  }
  .theia-connection-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .theia-connection {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 8px 10px;
  }
  .theia-connection-active {
    border-color: var(--primary);
  }
  .theia-connection-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .theia-connection-model,
  .theia-connection-base {
    font-family: var(--font-mono);
    font-size: 0.8rem;
    color: var(--text-secondary);
    word-break: break-all;
  }
  .theia-connection-badge {
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 1px 8px;
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-connection-actions {
    display: flex;
    gap: 6px;
  }
  .theia-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 6px 10px;
    font: inherit;
    font-size: 0.84rem;
    cursor: pointer;
  }
  .theia-button:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .theia-button-primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-button-primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-button-danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-invalid-connections {
    border-top: 1px solid var(--border);
    padding-top: 8px;
  }
  .theia-error {
    margin: 0;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.85rem;
  }
  .theia-status {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.88rem;
  }
</style>
