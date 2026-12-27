<script lang="ts">
import { translate } from '../../i18n-svelte.ts';
import type { TheiaPluginManifest } from '../../theia/types.ts';

let { plugins }: { plugins: readonly TheiaPluginManifest[] } = $props();

const LABEL_KEYS: Record<string, string> = {
  dev: 'theia.plugin_dev',
  mail: 'theia.plugin_mail',
  search: 'theia.plugin_search',
  video: 'theia.plugin_video',
};
const DESC_KEYS: Record<string, string> = {
  dev: 'theia.plugin_dev_desc',
  mail: 'theia.plugin_mail_desc',
  search: 'theia.plugin_search_desc',
  video: 'theia.plugin_video_desc',
};
</script>

<section class="theia-panel" aria-label={$translate('theia.plugins')}>
  <h2>{$translate('theia.plugins')}</h2>
  <ul class="theia-plugin-list">
    {#each plugins as plugin (plugin.id)}
      <li class="theia-plugin" data-plugin={plugin.id}>
        <div class="theia-plugin-head">
          <strong>{$translate(LABEL_KEYS[plugin.id] ?? `theia.plugin_${plugin.id}`) || plugin.title}</strong>
          <span class="theia-plugin-badge" data-status={plugin.status ?? 'active'}>
            {plugin.status === 'planned' ? $translate('theia.plugin_planned') : $translate('theia.plugin_active')}
          </span>
        </div>
        <p class="theia-plugin-desc">
          {$translate(DESC_KEYS[plugin.id] ?? '') || plugin.description || ''}
        </p>
      </li>
    {/each}
  </ul>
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
  .theia-plugin-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .theia-plugin {
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 10px;
  }
  .theia-plugin-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .theia-plugin-badge {
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 1px 8px;
    font-size: 0.75rem;
    font-weight: 600;
  }
  .theia-plugin-badge[data-status='planned'] {
    background: var(--bg-tertiary);
    color: var(--text-muted);
  }
  .theia-plugin-desc {
    margin: 6px 0 0;
    color: var(--text-secondary);
    font-size: 0.88rem;
  }
</style>
