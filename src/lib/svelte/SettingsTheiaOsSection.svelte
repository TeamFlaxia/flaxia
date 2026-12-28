<script lang="ts">
// Settings > Theia OS settings: auto-load on opening /theia and resetting the
// account's Alpine workspace data disk.
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { t } from '../i18n.ts';
import { resetTheiaWorkspaceDataDisk } from '../theia/os-settings.ts';
import { getTheiaAutoLoadEnabled, setTheiaAutoLoadEnabled } from '../theia/prefs.ts';

interface AccountUser {
  id: string;
  username: string;
}

let { currentUser = null }: { currentUser?: AccountUser | null } = $props();

let autoLoad = $state(getTheiaAutoLoadEnabled());
let autoLoadMessage = $state('');
let confirmReset = $state(false);
let resetting = $state(false);
let resetMessage = $state('');
let resetTone = $state<'success' | 'error' | null>(null);

function toggleAutoLoad(value: boolean): void {
  autoLoad = value;
  setTheiaAutoLoadEnabled(value);
  autoLoadMessage = t('theia.auto_load_saved');
}

function requestReset(): void {
  if (!currentUser || resetting) return;
  resetMessage = '';
  resetTone = null;
  confirmReset = true;
}

function cancelReset(): void {
  confirmReset = false;
}

async function confirmResetDisk(): Promise<void> {
  confirmReset = false;
  const user = currentUser;
  if (!user || resetting) return;
  resetting = true;
  resetMessage = '';
  resetTone = null;
  try {
    await resetTheiaWorkspaceDataDisk(user.id);
    resetMessage = t('theia.reset_done');
    resetTone = 'success';
  } catch (error) {
    resetMessage = `${t('theia.reset_failed')}: ${error instanceof Error ? error.message : String(error)}`;
    resetTone = 'error';
  } finally {
    resetting = false;
  }
}
</script>

<h2>{t('settings.theia_os')}</h2>
<p class="settings-row-label">{t('theia.os_description')}</p>
<p class="settings-row-label">{t('theia.os_disk_info')}</p>

<label class="settings-switch-row">
  <div class="settings-switch-text">
    <span class="settings-switch-name">{t('theia.auto_load')}</span>
    <span class="settings-switch-desc">{t('theia.auto_load_desc')}</span>
  </div>
  <input
    type="checkbox"
    class="settings-switch"
    checked={autoLoad}
    onchange={(event) => toggleAutoLoad(event.currentTarget.checked)}
  />
</label>
<div class="settings-status" role="status" style:color={autoLoadMessage ? 'var(--accent-text)' : undefined}>{autoLoadMessage}</div>

<div class="theia-os-reset">
  <button
    class="settings-button settings-button--danger"
    type="button"
    onclick={requestReset}
    disabled={!currentUser || resetting}
  >
    {t('theia.reset')}
  </button>
</div>

{#if confirmReset}
  <div class="theia-os-reset-confirm" role="alertdialog" aria-label={t('theia.reset_confirm')}>
    <p>{t('theia.reset_confirm')}</p>
    <div class="theia-os-reset-actions">
      <button
        class="settings-button settings-button--danger"
        type="button"
        onclick={() => void confirmResetDisk()}
        disabled={!currentUser || resetting}
      >
        {t('theia.reset_confirm_button')}
      </button>
      <button class="settings-button" type="button" onclick={cancelReset} disabled={resetting}>
        {t('theia.cancel')}
      </button>
    </div>
  </div>
{/if}

{#if resetMessage}
  <div
    class="settings-status"
    role="status"
    style:color={resetTone === 'error' ? 'var(--danger-text)' : 'var(--accent-text)'}
  >
    {resetMessage}
  </div>
{/if}

<style>
  .theia-os-reset {
    margin-top: 8px;
  }
  .theia-os-reset-confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 8px;
    border: 1px solid var(--danger);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px 12px;
    color: var(--text-primary);
  }
  .theia-os-reset-confirm p {
    margin: 0;
  }
  .theia-os-reset-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
