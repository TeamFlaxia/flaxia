<script lang="ts">
// Settings > Theia agent presets: built-in presets are read-only; the
// account's custom presets are stored client-side (localStorage) and can be
// created, edited or removed here. Selecting a preset happens in Chat.
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onMount } from 'svelte';
import { t } from '../i18n.ts';
import {
  addTheiaCustomPreset,
  loadTheiaCustomPresets,
  removeTheiaCustomPreset,
  THEIA_BUILTIN_AGENT_PRESETS,
  THEIA_PRESET_DESCRIPTION_MAX_CHARS,
  THEIA_PRESET_MAX_STEPS_LIMIT,
  THEIA_PRESET_NAME_MAX_CHARS,
  THEIA_PRESET_SYSTEM_PROMPT_MAX_CHARS,
  THEIA_PRESET_TOOL_OPTIONS,
  type TheiaAgentPresetInput,
  updateTheiaCustomPreset,
} from '../theia/presets.ts';
import type { TheiaAgentPreset } from '../theia/types.ts';

interface AccountUser {
  id: string;
  username: string;
}

let { currentUser = null }: { currentUser?: AccountUser | null } = $props();

let customPresets = $state<TheiaAgentPreset[]>([]);
let editingId = $state<string | null>(null);
let name = $state('');
let description = $state('');
let systemPrompt = $state('');
let tools = $state<string[]>([]);
let maxSteps = $state('8');
let model = $state('');
let message = $state<string | null>(null);
let errorText = $state<string | null>(null);
let confirmDeleteId = $state<string | null>(null);

function refresh(): void {
  const userId = currentUser?.id;
  customPresets = userId ? loadTheiaCustomPresets(userId) : [];
}

onMount(refresh);

function builtinName(preset: TheiaAgentPreset): string {
  return t(`theia.preset_${preset.id}_name`);
}

function builtinDescription(preset: TheiaAgentPreset): string {
  return t(`theia.preset_${preset.id}_description`);
}

function presetToolsLabel(preset: TheiaAgentPreset): string {
  return preset.tools.length > 0 ? preset.tools.join(', ') : t('theia.preset_no_tools');
}

function resetForm(): void {
  editingId = null;
  name = '';
  description = '';
  systemPrompt = '';
  tools = [];
  maxSteps = '8';
  model = '';
}

function toggleTool(tool: string): void {
  tools = tools.includes(tool) ? tools.filter((entry) => entry !== tool) : [...tools, tool];
}

function editPreset(preset: TheiaAgentPreset): void {
  editingId = preset.id;
  name = preset.name;
  description = preset.description;
  systemPrompt = preset.systemPrompt ?? '';
  tools = [...preset.tools];
  maxSteps = String(preset.maxSteps);
  model = preset.model ?? '';
  message = null;
  errorText = null;
  confirmDeleteId = null;
}

function cancelEdit(): void {
  resetForm();
  errorText = null;
}

function savePreset(event: SubmitEvent): void {
  event.preventDefault();
  const userId = currentUser?.id;
  if (!userId) return;
  message = null;
  errorText = null;
  const input: TheiaAgentPresetInput = {
    name,
    description,
    systemPrompt: systemPrompt.trim() ? systemPrompt : undefined,
    tools: [...tools],
    maxSteps: Number(maxSteps),
    model: model.trim() ? model : undefined,
  };
  try {
    if (editingId) {
      updateTheiaCustomPreset(userId, editingId, input);
      message = t('theia.preset_updated');
    } else {
      addTheiaCustomPreset(userId, input);
      message = t('theia.preset_created');
    }
    resetForm();
    refresh();
  } catch (error) {
    errorText = error instanceof Error ? error.message : String(error);
  }
}

function requestDelete(id: string): void {
  confirmDeleteId = id;
  message = null;
  errorText = null;
}

function cancelDelete(): void {
  confirmDeleteId = null;
}

function deletePreset(id: string): void {
  const userId = currentUser?.id;
  if (!userId) return;
  removeTheiaCustomPreset(userId, id);
  confirmDeleteId = null;
  if (editingId === id) resetForm();
  message = t('theia.preset_deleted');
  refresh();
}
</script>

<h2>{t('settings.theia_presets')}</h2>
<p class="settings-row-label">{t('theia.presets_description')}</p>

<div class="theia-preset-group">
  <div class="theia-preset-group-head">
    <h3>{t('theia.builtin_presets')}</h3>
  </div>
  <ul class="theia-preset-cards">
    {#each THEIA_BUILTIN_AGENT_PRESETS as preset (preset.id)}
      <li class="theia-preset-card">
        <div class="theia-preset-card-main">
          <strong>{builtinName(preset)}</strong>
          <span class="theia-preset-card-desc">{builtinDescription(preset)}</span>
          <span class="theia-preset-card-meta">
            {t('theia.preset_tools')}: {presetToolsLabel(preset)} · {t('theia.preset_max_steps')}: {preset.maxSteps}
          </span>
        </div>
        <span class="theia-preset-card-badge">{t('theia.preset_builtin')}</span>
      </li>
    {/each}
  </ul>
</div>

<div class="theia-preset-group">
  <div class="theia-preset-group-head">
    <h3>{t('theia.custom_presets')}</h3>
    <span class="theia-preset-count">{customPresets.length}</span>
  </div>
  {#if customPresets.length === 0}
    <p class="settings-row-label">{t('theia.no_custom_presets')}</p>
  {:else}
    <ul class="theia-preset-cards">
      {#each customPresets as preset (preset.id)}
        <li class="theia-preset-card">
          <div class="theia-preset-card-main">
            <strong>{preset.name}</strong>
            {#if preset.description}
              <span class="theia-preset-card-desc">{preset.description}</span>
            {/if}
            <span class="theia-preset-card-meta">
              {t('theia.preset_tools')}: {presetToolsLabel(preset)} · {t('theia.preset_max_steps')}: {preset.maxSteps}
              {#if preset.model} · {t('theia.preset_model')}: {preset.model}{/if}
            </span>
          </div>
          <div class="theia-preset-card-actions">
            <button
              class="theia-action-btn"
              type="button"
              onclick={() => editPreset(preset)}
              disabled={confirmDeleteId === preset.id}
            >
              {t('theia.preset_edit')}
            </button>
            {#if confirmDeleteId === preset.id}
              <button
                class="theia-action-btn theia-action-btn--danger"
                type="button"
                onclick={() => deletePreset(preset.id)}
              >
                {t('theia.preset_delete_confirm_button')}
              </button>
              <button class="theia-action-btn" type="button" onclick={cancelDelete}>
                {t('theia.cancel')}
              </button>
            {:else}
              <button
                class="theia-action-btn theia-action-btn--danger"
                type="button"
                onclick={() => requestDelete(preset.id)}
              >
                {t('theia.preset_delete')}
              </button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if currentUser}
  <form class="theia-preset-form" onsubmit={savePreset}>
    <h3>{editingId ? t('theia.preset_edit_title') : t('theia.preset_new_title')}</h3>
    <label for="theia-preset-name">{t('theia.preset_name')}</label>
    <input
      id="theia-preset-name"
      type="text"
      bind:value={name}
      maxlength={THEIA_PRESET_NAME_MAX_CHARS}
      placeholder={t('theia.preset_name_placeholder')}
      autocomplete="off"
      required
    />
    <label for="theia-preset-description">{t('theia.preset_description')}</label>
    <input
      id="theia-preset-description"
      type="text"
      bind:value={description}
      maxlength={THEIA_PRESET_DESCRIPTION_MAX_CHARS}
      placeholder={t('theia.preset_description_placeholder')}
      autocomplete="off"
    />
    <label for="theia-preset-system-prompt">{t('theia.preset_system_prompt')}</label>
    <textarea
      id="theia-preset-system-prompt"
      rows="4"
      bind:value={systemPrompt}
      maxlength={THEIA_PRESET_SYSTEM_PROMPT_MAX_CHARS}
      placeholder={t('theia.preset_system_prompt_placeholder')}
    ></textarea>
    <fieldset class="theia-preset-tools">
      <legend>{t('theia.preset_tools')}</legend>
      {#each THEIA_PRESET_TOOL_OPTIONS as tool (tool)}
        <label class="theia-preset-tool">
          <input type="checkbox" checked={tools.includes(tool)} onchange={() => toggleTool(tool)} />
          <span>{t('theia.preset_tool_run_command')}</span>
        </label>
      {/each}
      {#if tools.length === 0}
        <p class="theia-preset-hint">{t('theia.preset_no_tools')}</p>
      {/if}
    </fieldset>
    <div class="theia-preset-form-row">
      <div class="theia-preset-field">
        <label for="theia-preset-max-steps">{t('theia.preset_max_steps')}</label>
        <input
          id="theia-preset-max-steps"
          type="number"
          min="1"
          max={THEIA_PRESET_MAX_STEPS_LIMIT}
          step="1"
          bind:value={maxSteps}
        />
      </div>
      <div class="theia-preset-field">
        <label for="theia-preset-model">{t('theia.preset_model')}</label>
        <input
          id="theia-preset-model"
          type="text"
          bind:value={model}
          placeholder={t('theia.preset_model_placeholder')}
          autocomplete="off"
          spellcheck="false"
        />
      </div>
    </div>
    <div class="theia-preset-form-actions">
      <button class="theia-primary-btn" type="submit">
        {editingId ? t('theia.preset_save') : t('theia.preset_create')}
      </button>
      {#if editingId}
        <button class="theia-action-btn" type="button" onclick={cancelEdit}>{t('theia.cancel')}</button>
      {/if}
    </div>
  </form>
{/if}

{#if errorText}
  <p class="theia-settings-error" role="alert">{errorText}</p>
{/if}
{#if message}
  <p class="theia-settings-success" role="status">{message}</p>
{/if}

<style>
  .theia-preset-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 10px;
  }
  .theia-preset-group-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .theia-preset-group-head h3 {
    margin: 0;
    font-size: 0.95rem;
    color: var(--text-primary);
  }
  .theia-preset-count {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 1px 8px;
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-preset-cards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .theia-preset-card {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 9px 11px;
  }
  .theia-preset-card-main {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 1 1 200px;
  }
  .theia-preset-card-desc {
    color: var(--text-secondary);
    font-size: 0.84rem;
    line-height: 1.45;
  }
  .theia-preset-card-meta {
    color: var(--text-muted);
    font-size: 0.76rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-preset-card-badge {
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 2px 8px;
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .theia-preset-card-actions,
  .theia-preset-form-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-preset-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px 12px;
  }
  .theia-preset-form h3 {
    margin: 0 0 2px;
    font-size: 0.92rem;
    color: var(--text-primary);
  }
  .theia-preset-form label {
    font-size: 0.82rem;
    color: var(--text-secondary);
  }
  .theia-preset-form input[type='text'],
  .theia-preset-form input[type='number'],
  .theia-preset-form textarea {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 7px 9px;
    font: inherit;
    font-size: 0.88rem;
  }
  .theia-preset-form textarea {
    resize: vertical;
    min-height: 80px;
  }
  .theia-preset-tools {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 4px 0 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 8px 10px;
  }
  .theia-preset-tools legend {
    font-size: 0.82rem;
    color: var(--text-secondary);
    padding: 0 4px;
  }
  .theia-preset-tool {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.85rem;
    color: var(--text-primary);
  }
  .theia-preset-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.78rem;
  }
  .theia-preset-form-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }
  .theia-preset-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1 1 140px;
    min-width: 0;
  }
  .theia-action-btn,
  .theia-primary-btn {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 5px 11px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-action-btn:hover:not(:disabled),
  .theia-primary-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-action-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .theia-action-btn--danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-action-btn--danger:hover:not(:disabled) {
    background: var(--danger-soft);
  }
  .theia-primary-btn {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-primary-btn:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-settings-error,
  .theia-settings-success {
    margin: 8px 0 0;
    font-size: 0.85rem;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .theia-settings-error {
    color: var(--danger-text);
  }
  .theia-settings-success {
    color: var(--accent-text);
  }
</style>
