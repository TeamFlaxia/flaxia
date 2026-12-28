<script lang="ts">
// Theia Apps tab: connections and capabilities with honest statuses. No fake
// endpoints: computer status comes from the Alpine runtime phase, the active
// model connection from the Vault credential, capabilities from the built-in
// plugin manifests, and Memory states that it is not implemented yet.
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { navigate } from '../../navigation.ts';
import { getTheiaProvider } from '../../theia/models.ts';
import { THEIA_BUILTIN_PLUGINS } from '../../theia/plugins.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';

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

    <article class="theia-app-card">
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('bookmark', { width: '18', height: '18' })}</span>
        <h2>{$translate('theia.apps_memory')}</h2>
      </div>
      <p class="theia-app-note">{$translate('theia.apps_memory_empty')}</p>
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
    color: var(--text-secondary);
    font-size: 0.92rem;
  }
  .theia-apps-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .theia-app-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-elevated);
    padding: 14px;
    box-shadow: var(--shadow-xs);
  }
  .theia-app-card--wide {
    grid-column: 1 / -1;
  }
  .theia-card-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .theia-card-glyph {
    display: inline-flex;
    color: var(--accent-text);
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
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.7rem;
    font-weight: 600;
    white-space: nowrap;
    background: var(--bg-tertiary);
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
    font-size: 0.85rem;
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
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .theia-meta-pill {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-primary);
    padding: 2px 9px;
    font-size: 0.78rem;
  }
  .theia-meta-pill--mono {
    font-family: var(--font-mono);
    font-size: 0.74rem;
  }
  .theia-app-note {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
  }
  .theia-app-actions {
    display: flex;
    gap: 6px;
    margin-top: auto;
  }
  .theia-app-btn {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 6px 14px;
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }
  .theia-app-btn:hover {
    background: var(--bg-hover);
  }
  .theia-app-count {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 1px 8px;
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-plugin-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .theia-plugin-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
    padding: 9px 12px;
  }
  .theia-plugin-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .theia-plugin-title {
    color: var(--text-primary);
    font-size: 0.87rem;
    font-weight: 600;
  }
  .theia-plugin-desc {
    color: var(--text-muted);
    font-size: 0.78rem;
    line-height: 1.4;
  }
</style>
