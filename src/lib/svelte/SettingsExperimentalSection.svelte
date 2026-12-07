<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { t } from '../i18n.ts';
import { getExperimentalFeaturesEnabled, setExperimentalFeaturesEnabled } from '../settings.ts';

let enabled = $state(getExperimentalFeaturesEnabled());
let message = $state('');

function toggle(value: boolean): void {
  enabled = value;
  setExperimentalFeaturesEnabled(value);
  message = t('settings.experimental_saved');
}
</script>

<h2>{t('settings.experimental')}</h2>
<p class="settings-row-label">{t('settings.experimental_intro')}</p>

<label class="settings-switch-row">
  <div class="settings-switch-text">
    <span class="settings-switch-name">{t('settings.experimental_enable')}</span>
    <span class="settings-switch-desc">{t('settings.experimental_enable_desc')}</span>
  </div>
  <input
    type="checkbox"
    class="settings-switch"
    checked={enabled}
    onchange={(event) => toggle(event.currentTarget.checked)}
  />
</label>

<p class="settings-row-label">{t('settings.experimental_warning')}</p>

<div class="settings-status" role="status" style:color={message ? 'var(--accent-text)' : undefined}>{message}</div>
