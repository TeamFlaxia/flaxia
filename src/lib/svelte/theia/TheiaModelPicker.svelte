<script lang="ts">
// Theia model picker: fetches the active connection's provider model list
// through the Wisp LLM forwarder and selects the model for the next chat
// request. Catalog failures never block chatting with the saved model.
import { onDestroy, tick } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { fetchTheiaModelCatalog, type TheiaModelOption } from '../../theia/model-catalog.ts';
import { TheiaModelError, type TheiaTicketProvider } from '../../theia/model-client.ts';
import { getTheiaProvider } from '../../theia/models.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';

let {
  credentialId,
  credential,
  model,
  sessionId = null,
  ticketProvider,
  autoLoad = true,
  placement = 'top',
  fullWidth = false,
  disabled = false,
  onSelect,
}: {
  credentialId: string | null;
  credential: TheiaProviderCredential;
  model: string;
  sessionId?: string | null;
  ticketProvider: TheiaTicketProvider;
  autoLoad?: boolean;
  placement?: 'top' | 'bottom';
  fullWidth?: boolean;
  disabled?: boolean;
  onSelect: (model: string) => void;
} = $props();

let open = $state(false);
let query = $state('');
let loading = $state(false);
let catalogLoaded = $state(false);
let errorText = $state<string | null>(null);
let models = $state.raw<TheiaModelOption[]>([]);
let highlighted = $state(0);
let rootEl = $state<HTMLDivElement | undefined>();
let triggerEl = $state<HTMLButtonElement | undefined>();
let searchEl = $state<HTMLInputElement | undefined>();

let controller: AbortController | null = null;
let timeoutId: ReturnType<typeof setTimeout> | null = null;
let requestSeq = 0;
let loadedKey = '';
let destroyed = false;

const credentialKey = $derived(
  `${credentialId ?? ''}:${credential.provider}:${credential.baseUrl ?? ''}:${credential.defaultModel ?? ''}`,
);
const providerLabel = $derived(getTheiaProvider(credential.provider).label);
const selectedOption = $derived(models.find((option) => option.id === model) ?? null);
const displayModel = $derived(selectedOption?.label ?? model);
const showSearch = $derived(models.length > 4 || query.length > 0);
const filtered = $derived.by(() => {
  const needle = query.trim().toLowerCase();
  if (!needle) return models;
  return models.filter((option) => `${option.label ?? ''} ${option.id}`.toLowerCase().includes(needle));
});

function abortRequest(): void {
  if (timeoutId) {
    clearTimeout(timeoutId);
    timeoutId = null;
  }
  controller?.abort();
  controller = null;
}

async function loadCatalog(): Promise<void> {
  if (destroyed) return;
  abortRequest();
  const seq = (requestSeq += 1);
  const current = new AbortController();
  controller = current;
  let timedOut = false;
  timeoutId = setTimeout(() => {
    timedOut = true;
    current.abort();
  }, 15_000);
  loading = true;
  errorText = null;
  try {
    const next = await fetchTheiaModelCatalog({
      credential,
      ...(sessionId ? { sessionId } : {}),
      signal: current.signal,
      ticketProvider,
    });
    if (destroyed || seq !== requestSeq) return;
    models = next;
    highlighted = Math.max(
      0,
      next.findIndex((option) => option.id === model),
    );
    catalogLoaded = true;
  } catch (error) {
    if (destroyed || seq !== requestSeq) return;
    const aborted = current.signal.aborted || (error instanceof TheiaModelError && error.code === 'aborted');
    if (aborted) {
      if (timedOut) errorText = $translate('theia.model_list_timeout');
    } else if (error instanceof TheiaModelError) {
      errorText = `${error.code}: ${error.message}`;
    } else {
      errorText = error instanceof Error ? error.message : String(error);
    }
    catalogLoaded = true;
  } finally {
    if (seq === requestSeq) {
      loading = false;
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (controller === current) controller = null;
    }
  }
}

$effect(() => {
  const key = credentialKey;
  if (key === loadedKey) return;
  loadedKey = key;
  open = false;
  query = '';
  models = [];
  errorText = null;
  highlighted = 0;
  catalogLoaded = false;
  if (autoLoad) void loadCatalog();
});

async function openMenu(): Promise<void> {
  if (disabled) return;
  open = true;
  query = '';
  highlighted = Math.max(
    0,
    models.findIndex((option) => option.id === model),
  );
  if (!catalogLoaded && !loading) void loadCatalog();
  await tick();
  if (open && showSearch) searchEl?.focus();
}

function closeMenu(restoreFocus = false): void {
  if (!open) return;
  open = false;
  if (restoreFocus) triggerEl?.focus();
}

function moveHighlight(delta: number): void {
  if (filtered.length === 0) return;
  highlighted = (highlighted + delta + filtered.length) % filtered.length;
}

function choose(option: TheiaModelOption): void {
  onSelect(option.id);
  closeMenu(true);
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!open) void openMenu();
    else moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
  } else if (event.key === 'Enter' && open) {
    const option = filtered[highlighted];
    if (option && !event.isComposing) {
      event.preventDefault();
      choose(option);
    }
  }
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveHighlight(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveHighlight(-1);
  } else if (event.key === 'Enter') {
    const option = filtered[highlighted];
    if (option && !event.isComposing) {
      event.preventDefault();
      choose(option);
    }
  }
}

function onWindowPointerDown(event: PointerEvent): void {
  if (!open || !rootEl) return;
  const target = event.target;
  if (target instanceof Node && !rootEl.contains(target)) closeMenu();
}

function onWindowKeyDown(event: KeyboardEvent): void {
  if (open && event.key === 'Escape') {
    event.preventDefault();
    closeMenu(true);
  }
}

onDestroy(() => {
  destroyed = true;
  requestSeq += 1;
  abortRequest();
});
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<div class="theia-picker" class:is-block={fullWidth} bind:this={rootEl}>
  <button
    bind:this={triggerEl}
    class="theia-picker-trigger"
    class:is-open={open}
    class:is-block={fullWidth}
    type="button"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label={`${$translate('theia.model')}: ${displayModel || $translate('theia.select_model')}`}
    title={model}
    onclick={() => (open ? closeMenu() : void openMenu())}
    onkeydown={onTriggerKeydown}
    disabled={disabled}
  >
    <span class="theia-picker-label">{displayModel || $translate('theia.select_model')}</span>
    <span class="theia-picker-chevron" class:is-open={open} aria-hidden="true"
      >{@html iconMarkup('chevron-down', { width: '14', height: '14' })}</span
    >
  </button>

  {#if open}
    <div
      class="theia-picker-menu"
      class:is-below={placement === 'bottom'}
      role="dialog"
      aria-label={$translate('theia.model_picker')}
    >
      {#if showSearch}
        <div class="theia-picker-search">
          <span class="theia-picker-search-icon" aria-hidden="true"
            >{@html iconMarkup('search', { width: '14', height: '14' })}</span
          >
          <input
            bind:this={searchEl}
            class="theia-picker-search-input"
            type="search"
            bind:value={query}
            placeholder={$translate('theia.search_models')}
            aria-label={$translate('theia.search_models')}
            autocomplete="off"
            spellcheck="false"
            onkeydown={onSearchKeydown}
            oninput={() => (highlighted = 0)}
          />
        </div>
      {/if}

      <div class="theia-picker-menu-head">
        <span class="theia-picker-group-label">
          {$translate('theia.models_group', { provider: providerLabel })}
        </span>
        <button
          class="theia-picker-icon-btn"
          type="button"
          onclick={() => void loadCatalog()}
          disabled={loading}
          aria-label={$translate('theia.refresh_models')}
          title={$translate('theia.refresh_models')}
        >
          <span aria-hidden="true">{@html iconMarkup('refresh', { width: '14', height: '14' })}</span>
        </button>
      </div>

      {#if loading}
        <p class="theia-picker-state" role="status">{$translate('theia.loading_models')}</p>
      {:else if errorText}
        <div class="theia-picker-state" role="alert">
          <p>{errorText}</p>
          <button class="theia-picker-retry" type="button" onclick={() => void loadCatalog()}>
            {$translate('theia.retry')}
          </button>
        </div>
      {:else if filtered.length === 0}
        <p class="theia-picker-state" role="status">
          {$translate(models.length === 0 ? 'theia.no_models_available' : 'theia.no_model_matches')}
        </p>
      {:else}
        <ul class="theia-picker-list" role="listbox" aria-label={$translate('theia.model_picker')}>
          {#each filtered as option, index (option.id)}
            <li>
              <button
                class="theia-picker-option"
                class:is-highlighted={index === highlighted}
                class:is-selected={option.id === model}
                type="button"
                role="option"
                aria-selected={option.id === model}
                title={option.id}
                onmouseenter={() => (highlighted = index)}
                onclick={() => choose(option)}
              >
                <span class="theia-picker-option-main">
                  <span class="theia-picker-option-label">{option.label ?? option.id}</span>
                  {#if option.label}
                    <span class="theia-picker-option-id">{option.id}</span>
                  {/if}
                </span>
                {#if option.id === model}
                  <span class="theia-picker-option-check" aria-hidden="true"
                    >{@html iconMarkup('check', { width: '14', height: '14' })}</span
                  >
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .theia-picker {
    position: relative;
    display: inline-flex;
    max-width: 100%;
  }
  .theia-picker.is-block {
    display: flex;
    width: 100%;
  }
  .theia-picker-trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: min(240px, 58vw);
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-secondary);
    padding: 6px 11px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);
  }
  .theia-picker-trigger:hover:not(:disabled),
  .theia-picker-trigger.is-open {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-picker-trigger:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .theia-picker-trigger:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-picker-trigger.is-block {
    width: 100%;
    max-width: none;
    justify-content: space-between;
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 7px 9px;
    font-size: 0.88rem;
    font-weight: 500;
    box-shadow: none;
  }
  .theia-picker-trigger.is-block:hover:not(:disabled),
  .theia-picker-trigger.is-block.is-open {
    background: var(--bg-input);
    border-color: var(--accent);
  }
  .theia-picker-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-picker-chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--text-muted);
    line-height: 0;
    transition: transform var(--duration-fast) var(--ease-standard);
  }
  .theia-picker-chevron.is-open {
    transform: rotate(180deg);
  }
  .theia-picker-menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    z-index: 30;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(360px, calc(100vw - 48px));
    max-height: 360px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 22px;
    background: var(--bg-elevated);
    box-shadow: var(--shadow-md);
    padding: 8px;
  }
  .theia-picker-menu.is-below {
    top: calc(100% + 6px);
    bottom: auto;
    min-width: 100%;
    width: max-content;
    max-width: min(420px, calc(100vw - 48px));
  }
  .theia-picker-search {
    display: flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-input);
    padding: 4px 10px;
  }
  .theia-picker-search:focus-within {
    border-color: var(--accent);
  }
  .theia-picker-search-icon {
    display: inline-flex;
    color: var(--text-muted);
    line-height: 0;
  }
  .theia-picker-search-input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--text-primary);
    font: inherit;
    font-size: 0.82rem;
    padding: 4px 0;
  }
  .theia-picker-search-input:focus {
    outline: none;
  }
  .theia-picker-search-input::placeholder {
    color: var(--text-muted);
  }
  .theia-picker-menu-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 2px;
  }
  .theia-picker-group-label {
    color: var(--text-muted);
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-picker-icon-btn,
  .theia-picker-retry {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    padding: 4px 8px;
    font: inherit;
    font-size: 0.75rem;
    cursor: pointer;
  }
  .theia-picker-icon-btn:hover:not(:disabled),
  .theia-picker-retry:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-picker-icon-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .theia-picker-state {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    color: var(--text-muted);
    font-size: 0.8rem;
    line-height: 1.4;
    padding: 6px 4px;
  }
  .theia-picker-state p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .theia-picker-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: auto;
  }
  .theia-picker-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    border: 0;
    border-radius: 14px;
    background: none;
    color: var(--text-primary);
    padding: 7px 8px;
    font: inherit;
    font-size: 0.84rem;
    text-align: left;
    cursor: pointer;
  }
  .theia-picker-option:hover,
  .theia-picker-option.is-highlighted {
    background: var(--bg-hover);
  }
  .theia-picker-option.is-selected {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-picker-option-main {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .theia-picker-option-label,
  .theia-picker-option-id {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-picker-option-label {
    font-weight: 500;
  }
  .theia-picker-option-id {
    color: var(--text-muted);
    font-size: 0.7rem;
    font-family: var(--font-mono);
  }
  .theia-picker-option-check {
    display: inline-flex;
    flex-shrink: 0;
    line-height: 0;
  }
</style>
