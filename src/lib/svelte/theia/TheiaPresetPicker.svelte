<script lang="ts">
// Theia agent preset picker: built-in presets plus the account's custom
// presets (Settings > Theia). Selecting a preset changes persona, available
// tools, default model and the step limit for the next request.
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import {
  loadTheiaCustomPresets,
  resolveTheiaAgentPreset,
  THEIA_BUILTIN_AGENT_PRESETS,
  THEIA_PRESETS_EVENT,
} from '../../theia/presets.ts';
import type { TheiaAgentPreset } from '../../theia/types.ts';

let {
  userId,
  activePresetId,
  disabled = false,
  onSelect,
}: {
  userId: string;
  activePresetId: string;
  disabled?: boolean;
  onSelect: (preset: TheiaAgentPreset) => void;
} = $props();

let open = $state(false);
let customPresets = $state.raw<TheiaAgentPreset[]>([]);
let rootEl = $state<HTMLDivElement | undefined>();
let triggerEl = $state<HTMLButtonElement | undefined>();

const presets = $derived([...THEIA_BUILTIN_AGENT_PRESETS, ...customPresets]);
const activePreset = $derived(resolveTheiaAgentPreset(activePresetId, customPresets));

function presetName(preset: TheiaAgentPreset): string {
  return preset.builtin ? $translate(`theia.preset_${preset.id}_name`) : preset.name;
}

function presetDescription(preset: TheiaAgentPreset): string {
  return preset.builtin ? $translate(`theia.preset_${preset.id}_description`) : preset.description;
}

function refresh(): void {
  customPresets = loadTheiaCustomPresets(userId);
}

onMount(() => {
  refresh();
  const onChange = () => refresh();
  window.addEventListener(THEIA_PRESETS_EVENT, onChange);
  return () => window.removeEventListener(THEIA_PRESETS_EVENT, onChange);
});

function openMenu(): void {
  if (disabled) return;
  open = true;
  refresh();
}

function closeMenu(restoreFocus = false): void {
  if (!open) return;
  open = false;
  if (restoreFocus) triggerEl?.focus();
}

function choose(preset: TheiaAgentPreset): void {
  onSelect(preset);
  closeMenu(true);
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
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<div class="theia-preset-picker" bind:this={rootEl}>
  <button
    bind:this={triggerEl}
    class="theia-preset-trigger"
    class:is-open={open}
    type="button"
    aria-haspopup="menu"
    aria-expanded={open}
    aria-label={`${$translate('theia.agent_preset')}: ${presetName(activePreset)}`}
    onclick={() => (open ? closeMenu() : openMenu())}
    disabled={disabled}
  >
    <span class="theia-preset-trigger-label">{presetName(activePreset)}</span>
    <span class="theia-preset-chevron" class:is-open={open} aria-hidden="true"
      >{@html iconMarkup('chevron-down', { width: '14', height: '14' })}</span
    >
  </button>

  {#if open}
    <div class="theia-preset-menu" role="menu" aria-label={$translate('theia.agent_preset')}>
      <span class="theia-preset-group-label">{$translate('theia.choose_preset')}</span>
      <ul class="theia-preset-list">
        {#each presets as preset (preset.id)}
          <li>
            <button
              class="theia-preset-option"
              class:is-selected={preset.id === activePreset.id}
              type="button"
              role="menuitemradio"
              aria-checked={preset.id === activePreset.id}
              onclick={() => choose(preset)}
            >
              <span class="theia-preset-option-main">
                <span class="theia-preset-option-name">
                  {presetName(preset)}
                  {#if !preset.builtin}
                    <span class="theia-preset-badge">{$translate('theia.custom_preset')}</span>
                  {/if}
                </span>
                <span class="theia-preset-option-desc">{presetDescription(preset)}</span>
              </span>
              {#if preset.id === activePreset.id}
                <span class="theia-preset-check" aria-hidden="true"
                  >{@html iconMarkup('check', { width: '14', height: '14' })}</span
                >
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .theia-preset-picker {
    position: relative;
    display: inline-flex;
    max-width: 100%;
  }
  .theia-preset-trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: min(200px, 50vw);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    padding: 5px 10px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);
  }
  .theia-preset-trigger:hover:not(:disabled),
  .theia-preset-trigger.is-open {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-preset-trigger:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .theia-preset-trigger:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-preset-trigger-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-preset-chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--text-muted);
    line-height: 0;
    transition: transform var(--duration-fast) var(--ease-standard);
  }
  .theia-preset-chevron.is-open {
    transform: rotate(180deg);
  }
  .theia-preset-menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    z-index: 30;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(340px, calc(100vw - 48px));
    max-height: 380px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-elevated);
    box-shadow: var(--shadow-sm);
    padding: 8px;
  }
  .theia-preset-group-label {
    padding: 0 2px;
    color: var(--text-muted);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .theia-preset-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: auto;
  }
  .theia-preset-option {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    border: 0;
    border-radius: var(--radius-md);
    background: none;
    color: var(--text-primary);
    padding: 8px;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .theia-preset-option:hover {
    background: var(--bg-hover);
  }
  .theia-preset-option.is-selected {
    background: var(--accent-soft);
  }
  .theia-preset-option:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .theia-preset-option-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .theia-preset-option-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.86rem;
    font-weight: 600;
  }
  .theia-preset-badge {
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 1px 6px;
    font-size: 0.62rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .theia-preset-option-desc {
    color: var(--text-muted);
    font-size: 0.75rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-preset-check {
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--accent-text);
    line-height: 0;
  }
</style>
