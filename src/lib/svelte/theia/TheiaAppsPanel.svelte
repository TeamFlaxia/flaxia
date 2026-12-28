<script lang="ts">
// Theia Apps tab: connections and capabilities with honest statuses. No fake
// endpoints: computer status comes from the Alpine runtime phase, the active
// model connection from the Vault credential, capabilities from the built-in
// plugin manifests, and Memory from encrypted vault items (`theia_memory`).
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { navigate } from '../../navigation.ts';
import { createTheiaMemoryStore as buildTheiaMemoryStore, type TheiaMemory } from '../../theia/memory.ts';
import { getTheiaProvider } from '../../theia/models.ts';
import { THEIA_BUILTIN_PLUGINS } from '../../theia/plugins.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';
import { isVaultUnlocked, subscribeVault } from '../../vault/session.ts';

let {
  phase,
  credential,
  autoLoadEnabled,
}: {
  phase: TheiaPhase;
  credential: TheiaProviderCredential | null;
  autoLoadEnabled: boolean;
} = $props();

type PillTone = 'neutral' | 'accent' | 'success' | 'danger';

const PHASE_DISPLAY: Record<TheiaPhase, { key: string; tone: PillTone }> = {
  idle: { key: 'theia.apps_phase_idle', tone: 'neutral' },
  checking: { key: 'theia.apps_phase_starting', tone: 'accent' },
  booting: { key: 'theia.apps_phase_starting', tone: 'accent' },
  starting: { key: 'theia.apps_phase_starting', tone: 'accent' },
  running: { key: 'theia.apps_phase_running', tone: 'success' },
  stopping: { key: 'theia.apps_phase_stopped', tone: 'neutral' },
  stopped: { key: 'theia.apps_phase_stopped', tone: 'neutral' },
  unsupported: { key: 'theia.apps_phase_unsupported', tone: 'danger' },
  error: { key: 'theia.apps_phase_error', tone: 'danger' },
};

const PLUGIN_KEYS: Record<string, { title: string; desc: string }> = {
  dev: { title: 'theia.plugin_dev', desc: 'theia.plugin_dev_desc' },
  mail: { title: 'theia.plugin_mail', desc: 'theia.plugin_mail_desc' },
  search: { title: 'theia.plugin_search', desc: 'theia.plugin_search_desc' },
  video: { title: 'theia.plugin_video', desc: 'theia.plugin_video_desc' },
};

const phaseDisplay = $derived(PHASE_DISPLAY[phase] ?? PHASE_DISPLAY.idle);
const providerName = $derived.by(() => {
  if (!credential) return null;
  try {
    return getTheiaProvider(credential.provider).label;
  } catch {
    return credential.provider;
  }
});
const modelName = $derived(credential?.defaultModel?.trim() || null);
const plugins = THEIA_BUILTIN_PLUGINS;

function openSettings(): void {
  void navigate('/settings?category=theia');
}

const memoryStore = buildTheiaMemoryStore();
let memories = $state<TheiaMemory[]>([]);
let memoryLocked = $state(false);
let memoryError = $state<string | null>(null);
let memoryBusy = $state(false);
let memoryText = $state('');
let memoryTags = $state('');
let memoryPinned = $state(false);
let editingMemoryId = $state<string | null>(null);
let editingText = $state('');
let editingTags = $state('');
let editingPinned = $state(false);
let forgettingId = $state<string | null>(null);

function sortMemories(list: readonly TheiaMemory[]): TheiaMemory[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return a.id.localeCompare(b.id);
  });
}

async function refreshMemories(): Promise<void> {
  if (!isVaultUnlocked()) {
    memoryLocked = true;
    memories = [];
    return;
  }
  memoryError = null;
  try {
    memories = sortMemories(await memoryStore.list());
    memoryLocked = false;
  } catch {
    memories = [];
    if (isVaultUnlocked()) memoryError = 'theia.memory_error';
    else memoryLocked = true;
  }
}

onMount(() => {
  void refreshMemories();
  return subscribeVault(() => {
    void refreshMemories();
  });
});

function parseMemoryTags(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function handleMemoryFailure(fallbackKey: string): void {
  if (isVaultUnlocked()) memoryError = fallbackKey;
  else {
    memoryLocked = true;
    memories = [];
  }
}

async function addMemory(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const text = memoryText.trim();
  if (!text || memoryBusy) return;
  memoryBusy = true;
  memoryError = null;
  try {
    await memoryStore.create({
      text,
      tags: parseMemoryTags(memoryTags),
      pinned: memoryPinned,
      source: 'apps',
    });
    memoryText = '';
    memoryTags = '';
    memoryPinned = false;
    await refreshMemories();
  } catch {
    handleMemoryFailure('theia.memory_save_error');
  } finally {
    memoryBusy = false;
  }
}

function startEdit(memory: TheiaMemory): void {
  editingMemoryId = memory.id;
  editingText = memory.text;
  editingTags = memory.tags.join(', ');
  editingPinned = memory.pinned;
  forgettingId = null;
  memoryError = null;
}

function cancelEdit(): void {
  editingMemoryId = null;
  editingText = '';
  editingTags = '';
  editingPinned = false;
}

async function saveEdit(event: SubmitEvent, id: string): Promise<void> {
  event.preventDefault();
  const text = editingText.trim();
  if (!text || memoryBusy) return;
  memoryBusy = true;
  memoryError = null;
  try {
    await memoryStore.update(id, {
      text,
      tags: parseMemoryTags(editingTags),
      pinned: editingPinned,
    });
    cancelEdit();
    await refreshMemories();
  } catch {
    handleMemoryFailure('theia.memory_save_error');
  } finally {
    memoryBusy = false;
  }
}

async function forgetMemory(id: string): Promise<void> {
  if (memoryBusy) return;
  memoryBusy = true;
  memoryError = null;
  try {
    await memoryStore.forget(id);
    if (editingMemoryId === id) cancelEdit();
    forgettingId = null;
    await refreshMemories();
  } catch {
    handleMemoryFailure('theia.memory_save_error');
  } finally {
    memoryBusy = false;
  }
}
</script>

<section class="theia-apps" aria-label={$translate('theia.tab_apps')}>
  <p class="theia-view-subtitle">{$translate('theia.apps_subtitle')}</p>

  <div class="theia-apps-grid">
    <article class="theia-app-card">
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('terminal', { width: '18', height: '18' })}</span>
        <h2>{$translate('theia.apps_agent_computer')}</h2>
        <span class="theia-pill" data-tone={phaseDisplay.tone}>{$translate(phaseDisplay.key)}</span>
      </div>
      <p class="theia-app-desc">{$translate('theia.apps_agent_computer_desc')}</p>
      <div class="theia-app-meta">
        <span class="theia-meta-pill">{$translate(autoLoadEnabled ? 'theia.apps_auto_load_on' : 'theia.apps_auto_load_off')}</span>
      </div>
      <div class="theia-app-actions">
        <button class="theia-app-btn" type="button" onclick={openSettings}>
          {$translate('theia.apps_open_settings')}
        </button>
      </div>
    </article>

    <article class="theia-app-card">
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('key', { width: '18', height: '18' })}</span>
        <h2>{$translate('theia.apps_model_tokens')}</h2>
        <span class="theia-pill" data-tone={providerName ? 'success' : 'neutral'}>
          {$translate(providerName ? 'theia.apps_connected' : 'theia.apps_no_model')}
        </span>
      </div>
      <p class="theia-app-desc">{$translate('theia.apps_model_tokens_desc')}</p>
      {#if providerName}
        <div class="theia-app-meta">
          <span class="theia-meta-label">{$translate('theia.apps_active_model')}</span>
          <span class="theia-meta-pill">{providerName}</span>
          {#if modelName}
            <span class="theia-meta-pill theia-meta-pill--mono">{modelName}</span>
          {/if}
        </div>
      {:else}
        <p class="theia-app-note">{$translate('theia.apps_no_model')}</p>
      {/if}
      <div class="theia-app-actions">
        <button class="theia-app-btn" type="button" onclick={openSettings}>
          {$translate('theia.apps_open_settings')}
        </button>
      </div>
    </article>

    <article class="theia-app-card theia-app-card--wide">
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('wrench', { width: '18', height: '18' })}</span>
        <h2>{$translate('theia.apps_capabilities')}</h2>
        <span class="theia-app-count">{plugins.length}</span>
      </div>
      <p class="theia-app-desc">{$translate('theia.apps_capabilities_desc')}</p>
      <ul class="theia-plugin-list">
        {#each plugins as plugin (plugin.id)}
          {@const keys = PLUGIN_KEYS[plugin.id]}
          <li class="theia-plugin-row">
            <div class="theia-plugin-text">
              <span class="theia-plugin-title">
                {#if keys}{$translate(keys.title)}{:else}{plugin.title}{/if}
              </span>
              <span class="theia-plugin-desc">
                {#if keys}{$translate(keys.desc)}{:else}{plugin.description ?? ''}{/if}
              </span>
            </div>
            <span class="theia-pill" data-tone={plugin.status === 'active' ? 'success' : 'neutral'}>
              {$translate(plugin.status === 'active' ? 'theia.plugin_active' : 'theia.apps_planned')}
            </span>
          </li>
        {/each}
      </ul>
    </article>

    <article class="theia-app-card theia-app-card--wide">
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('bookmark', { width: '18', height: '18' })}</span>
        <h2>{$translate('theia.apps_memory')}</h2>
        {#if !memoryLocked}
          <span class="theia-app-count">{memories.length}</span>
        {/if}
      </div>
      <p class="theia-app-desc">{$translate('theia.memory_desc')}</p>
      {#if memoryLocked}
        <p class="theia-app-note">{$translate('theia.memory_locked')}</p>
        <div class="theia-app-actions">
          <button class="theia-app-btn" type="button" onclick={openSettings}>
            {$translate('theia.apps_open_settings')}
          </button>
        </div>
      {:else}
        {#if memoryError}
          <p class="theia-app-note theia-app-note--error" role="alert">{$translate(memoryError)}</p>
        {/if}
        <form
          class="theia-memory-form"
          onsubmit={(event) => {
            void addMemory(event);
          }}
        >
          <textarea
            class="theia-memory-textarea"
            rows="2"
            bind:value={memoryText}
            placeholder={$translate('theia.memory_add_placeholder')}
            aria-label={$translate('theia.memory_add_placeholder')}
          ></textarea>
          <div class="theia-memory-form-row">
            <input
              class="theia-memory-input"
              type="text"
              bind:value={memoryTags}
              placeholder={$translate('theia.memory_tags_placeholder')}
              aria-label={$translate('theia.memory_tags_placeholder')}
            />
            <label class="theia-memory-check">
              <input type="checkbox" bind:checked={memoryPinned} />
              <span>{$translate('theia.memory_pin')}</span>
            </label>
            <button
              class="theia-app-btn theia-app-btn--primary"
              type="submit"
              disabled={!memoryText.trim() || memoryBusy}
            >
              {$translate('theia.memory_add')}
            </button>
          </div>
        </form>
        {#if memories.length === 0}
          <p class="theia-app-note">{$translate('theia.memory_empty')}</p>
        {:else}
          <ul class="theia-memory-list">
            {#each memories as memory (memory.id)}
              <li class="theia-memory-row">
                {#if editingMemoryId === memory.id}
                  <form
                    class="theia-memory-form"
                    onsubmit={(event) => {
                      void saveEdit(event, memory.id);
                    }}
                  >
                    <textarea
                      class="theia-memory-textarea"
                      rows="2"
                      bind:value={editingText}
                      aria-label={$translate('theia.memory_edit')}
                    ></textarea>
                    <div class="theia-memory-form-row">
                      <input
                        class="theia-memory-input"
                        type="text"
                        bind:value={editingTags}
                        placeholder={$translate('theia.memory_tags_placeholder')}
                        aria-label={$translate('theia.memory_tags_placeholder')}
                      />
                      <label class="theia-memory-check">
                        <input type="checkbox" bind:checked={editingPinned} />
                        <span>{$translate('theia.memory_pin')}</span>
                      </label>
                    </div>
                    <div class="theia-memory-actions">
                      <button
                        class="theia-app-btn theia-app-btn--primary"
                        type="submit"
                        disabled={!editingText.trim() || memoryBusy}
                      >
                        {$translate('theia.memory_save')}
                      </button>
                      <button class="theia-app-btn" type="button" onclick={cancelEdit}>
                        {$translate('theia.memory_cancel')}
                      </button>
                    </div>
                  </form>
                {:else}
                  <p class="theia-memory-text">{memory.text}</p>
                  <div class="theia-memory-meta">
                    {#if memory.pinned}
                      <span class="theia-pill" data-tone="accent">{$translate('theia.memory_pinned')}</span>
                    {/if}
                    {#each memory.tags as tag (tag)}
                      <span class="theia-meta-pill">#{tag}</span>
                    {/each}
                    {#if memory.source}
                      <span class="theia-meta-label">{$translate('theia.memory_source')}:</span>
                      <span class="theia-meta-pill">{memory.source}</span>
                    {/if}
                  </div>
                  {#if forgettingId === memory.id}
                    <div class="theia-memory-actions">
                      <span class="theia-app-note">{$translate('theia.memory_confirm_forget')}</span>
                      <button
                        class="theia-app-btn theia-app-btn--danger"
                        type="button"
                        disabled={memoryBusy}
                        onclick={() => {
                          void forgetMemory(memory.id);
                        }}
                      >
                        {$translate('theia.memory_forget')}
                      </button>
                      <button
                        class="theia-app-btn"
                        type="button"
                        onclick={() => {
                          forgettingId = null;
                        }}
                      >
                        {$translate('theia.memory_cancel')}
                      </button>
                    </div>
                  {:else}
                    <div class="theia-memory-actions">
                      <button class="theia-app-btn" type="button" onclick={() => startEdit(memory)}>
                        {$translate('theia.memory_edit')}
                      </button>
                      <button
                        class="theia-app-btn"
                        type="button"
                        onclick={() => {
                          forgettingId = memory.id;
                          cancelEdit();
                        }}
                      >
                        {$translate('theia.memory_forget')}
                      </button>
                    </div>
                  {/if}
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </article>
  </div>
</section>

<style>
  .theia-apps {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .theia-view-subtitle {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.84rem;
    text-align: center;
  }
  .theia-apps-grid {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .theia-app-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    border-radius: 24px;
    background: var(--bg-tertiary);
    padding: 16px;
  }
  .theia-app-card--wide {
    gap: 12px;
  }
  .theia-card-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .theia-card-glyph {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 12px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-card-head h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    font-weight: 600;
  }
  .theia-pill {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.7rem;
    font-weight: 600;
    white-space: nowrap;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .theia-pill[data-tone='accent'],
  .theia-pill[data-tone='success'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-pill[data-tone='danger'] {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-app-desc {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.84rem;
    line-height: 1.45;
  }
  .theia-app-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-meta-label {
    color: var(--text-muted);
    font-size: 0.76rem;
  }
  .theia-meta-pill {
    display: inline-flex;
    align-items: center;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 3px 10px;
    font-size: 0.78rem;
  }
  .theia-meta-pill--mono {
    font-family: var(--font-mono);
    font-size: 0.74rem;
  }
  .theia-app-note {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.84rem;
  }
  .theia-app-note--error {
    color: var(--danger-text);
  }
  .theia-app-actions {
    display: flex;
    gap: 6px;
    margin-top: auto;
  }
  .theia-app-btn {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 7px 14px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-app-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-app-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .theia-app-btn--primary {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-app-btn--primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-app-btn--danger {
    background: var(--danger-soft);
    color: var(--danger-text);
    box-shadow: none;
  }
  .theia-app-btn--danger:hover:not(:disabled) {
    background: var(--danger-soft);
  }
  .theia-memory-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .theia-memory-form-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .theia-memory-textarea,
  .theia-memory-input {
    border: 0;
    border-radius: 16px;
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 9px 12px;
    font: inherit;
    font-size: 0.84rem;
  }
  .theia-memory-textarea {
    flex: 1;
    min-height: 56px;
    resize: vertical;
  }
  .theia-memory-input {
    flex: 1 1 160px;
    min-width: 0;
  }
  .theia-memory-textarea::placeholder,
  .theia-memory-input::placeholder {
    color: var(--text-muted);
  }
  .theia-memory-textarea:focus,
  .theia-memory-input:focus {
    outline: none;
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .theia-memory-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
    font-size: 0.8rem;
    white-space: nowrap;
  }
  .theia-memory-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .theia-memory-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-radius: 16px;
    background: var(--bg-elevated);
    padding: 12px;
  }
  .theia-memory-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.86rem;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .theia-memory-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-memory-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-app-count {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-muted);
    padding: 1px 8px;
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-plugin-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .theia-plugin-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-radius: 16px;
    background: var(--bg-elevated);
    padding: 10px 12px;
  }
  .theia-plugin-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .theia-plugin-title {
    color: var(--text-primary);
    font-size: 0.86rem;
    font-weight: 600;
  }
  .theia-plugin-desc {
    color: var(--text-muted);
    font-size: 0.78rem;
    line-height: 1.4;
  }
</style>
