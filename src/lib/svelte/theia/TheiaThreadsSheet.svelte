<script lang="ts">
// Theia threads sheet: OpenFuse-style chat management (new, switch, rename,
// archive/restore, duplicate, delete with inline confirm, export JSON/MD).
import { tick } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import type { TheiaThreadMeta } from '../../theia/session-store.ts';
import type { TheiaSyncStatus } from '../../theia/thread-sync.ts';

let {
  open,
  threads,
  activeThreadId,
  busy = false,
  syncStatus = 'locked',
  syncConflicts = 0,
  onClose,
  onNew,
  onSelect,
  onRename,
  onArchive,
  onDelete,
  onFork,
  onExport,
  onSyncNow = () => {},
}: {
  open: boolean;
  threads: TheiaThreadMeta[];
  activeThreadId: string | null;
  busy?: boolean;
  syncStatus?: TheiaSyncStatus;
  syncConflicts?: number;
  onClose: () => void;
  onNew: () => void | Promise<void>;
  onSelect: (id: string) => void | Promise<void>;
  onRename: (id: string, title: string) => void | Promise<void>;
  onArchive: (id: string, archived: boolean) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onFork: (id: string) => void | Promise<void>;
  onExport: (id: string, format: 'json' | 'markdown') => void | Promise<void>;
  onSyncNow?: () => void | Promise<void>;
} = $props();

let showArchived = $state(false);
let expandedId = $state<string | null>(null);
let renamingId = $state<string | null>(null);
let renameDraft = $state('');
let renameInput = $state<HTMLInputElement | null>(null);
let confirmDeleteId = $state<string | null>(null);

const archivedCount = $derived(threads.filter((thread) => thread.archived).length);
const visibleThreads = $derived(threads.filter((thread) => showArchived || !thread.archived));

function syncStatusKey(status: TheiaSyncStatus): string {
  switch (status) {
    case 'syncing':
      return 'theia.sync_status_syncing';
    case 'synced':
      return 'theia.sync_status_synced';
    case 'offline':
      return 'theia.sync_status_offline';
    case 'stale':
      return 'theia.sync_status_stale';
    case 'too_large':
      return 'theia.sync_status_too_large';
    case 'error':
      return 'theia.sync_status_error';
    default:
      return 'theia.sync_status_locked';
  }
}

const syncStatusLabel = $derived($translate(syncStatusKey(syncStatus)));

$effect(() => {
  if (open) return;
  expandedId = null;
  renamingId = null;
  confirmDeleteId = null;
  renameDraft = '';
});

function displayTitle(meta: TheiaThreadMeta): string {
  const trimmed = meta.title.trim();
  return trimmed || $translate('theia.thread_default_title');
}

function formatUpdated(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '';
  try {
    const date = new Date(timestamp);
    const now = new Date();
    const sameYear = date.getFullYear() === now.getFullYear();
    return date.toLocaleString(
      undefined,
      sameYear
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { year: 'numeric', month: 'short', day: 'numeric' },
    );
  } catch {
    return '';
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (!open || event.key !== 'Escape') return;
  event.preventDefault();
  onClose();
}

function toggleActions(id: string): void {
  if (expandedId === id) {
    expandedId = null;
    confirmDeleteId = null;
    return;
  }
  expandedId = id;
  confirmDeleteId = null;
}

async function startRename(meta: TheiaThreadMeta): Promise<void> {
  if (busy) return;
  renamingId = meta.id;
  renameDraft = meta.title;
  confirmDeleteId = null;
  await tick();
  renameInput?.focus();
  renameInput?.select();
}

function cancelRename(): void {
  renamingId = null;
  renameDraft = '';
}

async function submitRename(event: Event, id: string): Promise<void> {
  event.preventDefault();
  if (busy) return;
  const title = renameDraft.trim();
  if (!title) {
    cancelRename();
    return;
  }
  await onRename(id, title);
  renamingId = null;
  renameDraft = '';
}

async function selectThread(id: string): Promise<void> {
  if (busy) return;
  await onSelect(id);
}

async function archiveThread(meta: TheiaThreadMeta): Promise<void> {
  if (busy) return;
  await onArchive(meta.id, !meta.archived);
  expandedId = null;
}

async function forkThread(id: string): Promise<void> {
  if (busy) return;
  await onFork(id);
  expandedId = null;
}

async function confirmDelete(id: string): Promise<void> {
  if (busy) return;
  await onDelete(id);
  confirmDeleteId = null;
  expandedId = null;
}

async function exportThread(id: string, format: 'json' | 'markdown'): Promise<void> {
  await onExport(id, format);
}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
  <div class="theia-sheet-backdrop" aria-hidden="true" onclick={onClose}></div>
  <aside
    class="theia-sheet"
    role="dialog"
    aria-modal="true"
    aria-label={$translate('theia.threads_title')}
  >
    <header class="theia-sheet-head">
      <h2 class="theia-sheet-title">{$translate('theia.threads_title')}</h2>
      <div class="theia-sheet-head-actions">
        <button
          class="theia-new-btn"
          type="button"
          disabled={busy}
          onclick={() => void onNew()}
          aria-label={$translate('theia.thread_new')}
          title={$translate('theia.thread_new')}
        >
          {$translate('theia.thread_new')}
        </button>
        <button
          class="theia-close-btn"
          type="button"
          onclick={onClose}
          aria-label={$translate('theia.thread_close')}
          title={$translate('theia.thread_close')}
        >
          <span aria-hidden="true">{@html iconMarkup('close', { width: '16', height: '16' })}</span>
        </button>
      </div>
    </header>

    <div class="theia-sync-row">
      <span
        class="theia-sync-status"
        role="status"
        aria-live="polite"
        aria-label={$translate('theia.sync_status_label')}
      >
        <span
          class="theia-sync-dot"
          class:is-synced={syncStatus === 'synced'}
          class:is-error={syncStatus === 'error' || syncStatus === 'stale' || syncStatus === 'too_large'}
          class:is-offline={syncStatus === 'offline'}
          aria-hidden="true"
        ></span>
        <span>{syncStatusLabel}</span>
        {#if syncConflicts > 0}
          <span class="theia-sync-conflicts">
            {$translate('theia.sync_conflicts', { count: String(syncConflicts) })}
          </span>
        {/if}
      </span>
      <button
        class="theia-mini-btn"
        type="button"
        disabled={syncStatus === 'syncing'}
        onclick={() => void onSyncNow()}
        aria-label={$translate('theia.sync_now')}
        title={$translate('theia.sync_now')}
      >
        {$translate('theia.sync_now')}
      </button>
    </div>

    {#if busy}
      <p class="theia-sheet-note" role="status">{$translate('theia.thread_busy')}</p>
    {/if}

    {#if archivedCount > 0}
      <label class="theia-archived-toggle">
        <input type="checkbox" bind:checked={showArchived} />
        <span>
          {showArchived
            ? $translate('theia.thread_hide_archived')
            : $translate('theia.thread_show_archived')}
        </span>
      </label>
    {/if}

    {#if visibleThreads.length === 0}
      <p class="theia-sheet-empty">{$translate('theia.thread_empty')}</p>
    {:else}
      <ul class="theia-thread-list">
        {#each visibleThreads as thread (thread.id)}
          <li
            class="theia-thread-item"
            class:is-active={thread.id === activeThreadId}
            class:is-archived={thread.archived}
          >
            <div class="theia-thread-row">
              {#if renamingId === thread.id}
                <form
                  class="theia-rename-form"
                  onsubmit={(event) => void submitRename(event, thread.id)}
                >
                  <label class="theia-sr-only" for={`theia-rename-${thread.id}`}>
                    {$translate('theia.thread_rename')}
                  </label>
                  <input
                    id={`theia-rename-${thread.id}`}
                    class="theia-rename-input"
                    type="text"
                    bind:this={renameInput}
                    bind:value={renameDraft}
                    placeholder={$translate('theia.thread_rename_placeholder')}
                    maxlength="120"
                    disabled={busy}
                  />
                  <button class="theia-mini-btn is-primary" type="submit" disabled={busy}>
                    {$translate('theia.thread_save')}
                  </button>
                  <button class="theia-mini-btn" type="button" onclick={cancelRename}>
                    {$translate('theia.thread_cancel')}
                  </button>
                </form>
              {:else}
                <button
                  class="theia-thread-main"
                  type="button"
                  disabled={busy}
                  aria-current={thread.id === activeThreadId ? 'true' : undefined}
                  onclick={() => void selectThread(thread.id)}
                >
                  <span class="theia-thread-meta">
                    <span class="theia-thread-title">{displayTitle(thread)}</span>
                    {#if thread.preview}
                      <span class="theia-thread-preview">{thread.preview}</span>
                    {/if}
                    <span class="theia-thread-sub">
                      {#if thread.id === activeThreadId}
                        <span class="theia-thread-badge is-active">
                          {$translate('theia.thread_active')}
                        </span>
                      {/if}
                      {#if thread.archived}
                        <span class="theia-thread-badge">
                          {$translate('theia.thread_archived')}
                        </span>
                      {/if}
                      <span>
                        {$translate('theia.thread_updated', {
                          time: formatUpdated(thread.updatedAt),
                        })}
                      </span>
                    </span>
                  </span>
                </button>
                <button
                  class="theia-thread-actions-btn"
                  type="button"
                  aria-expanded={expandedId === thread.id}
                  aria-label={$translate('theia.thread_actions', { title: displayTitle(thread) })}
                  title={$translate('theia.thread_actions', { title: displayTitle(thread) })}
                  onclick={() => toggleActions(thread.id)}
                >
                  <span aria-hidden="true">⋯</span>
                </button>
              {/if}
            </div>

            {#if expandedId === thread.id && renamingId !== thread.id}
              <div
                class="theia-thread-actions"
                role="group"
                aria-label={$translate('theia.thread_actions', { title: displayTitle(thread) })}
              >
                <button
                  class="theia-mini-btn"
                  type="button"
                  disabled={busy}
                  onclick={() => void startRename(thread)}
                >
                  {$translate('theia.thread_rename')}
                </button>
                <button
                  class="theia-mini-btn"
                  type="button"
                  disabled={busy}
                  onclick={() => void forkThread(thread.id)}
                >
                  {$translate('theia.thread_fork')}
                </button>
                <button
                  class="theia-mini-btn"
                  type="button"
                  disabled={busy}
                  onclick={() => void archiveThread(thread)}
                >
                  {thread.archived
                    ? $translate('theia.thread_restore')
                    : $translate('theia.thread_archive')}
                </button>
                <button
                  class="theia-mini-btn"
                  type="button"
                  onclick={() => void exportThread(thread.id, 'json')}
                >
                  {$translate('theia.thread_export_json')}
                </button>
                <button
                  class="theia-mini-btn"
                  type="button"
                  onclick={() => void exportThread(thread.id, 'markdown')}
                >
                  {$translate('theia.thread_export_markdown')}
                </button>
                <button
                  class="theia-mini-btn is-danger"
                  type="button"
                  disabled={busy}
                  onclick={() => (confirmDeleteId = thread.id)}
                >
                  {$translate('theia.thread_delete')}
                </button>
              </div>
            {/if}

            {#if confirmDeleteId === thread.id}
              <div
                class="theia-delete-confirm"
                role="alertdialog"
                aria-label={$translate('theia.thread_delete')}
              >
                <p class="theia-delete-text">{$translate('theia.thread_delete_confirm')}</p>
                <div class="theia-delete-actions">
                  <button
                    class="theia-mini-btn is-danger"
                    type="button"
                    disabled={busy}
                    onclick={() => void confirmDelete(thread.id)}
                  >
                    {$translate('theia.thread_delete')}
                  </button>
                  <button
                    class="theia-mini-btn"
                    type="button"
                    onclick={() => (confirmDeleteId = null)}
                  >
                    {$translate('theia.thread_cancel')}
                  </button>
                </div>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </aside>
{/if}

<style>
  .theia-sheet-backdrop {
    position: fixed;
    inset: 0;
    z-index: 55;
    background: var(--bg-primary);
    opacity: 0.55;
  }
  .theia-sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 60;
    margin: 0 auto;
    width: min(560px, 100%);
    max-height: min(78dvh, 640px);
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 10px;
    border: 1px solid var(--border);
    border-bottom: 0;
    border-radius: 22px 22px 0 0;
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 14px 14px calc(14px + env(safe-area-inset-bottom, 0px));
    box-shadow: var(--shadow-sm);
    font-family: var(--font-sans);
  }
  .theia-sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .theia-sheet-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.25;
  }
  .theia-sheet-head-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .theia-sync-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .theia-sync-status {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    color: var(--text-muted);
    font-size: 0.72rem;
    line-height: 1.3;
  }
  .theia-sync-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--text-muted);
    flex-shrink: 0;
  }
  .theia-sync-dot.is-synced {
    background: var(--accent);
  }
  .theia-sync-dot.is-error {
    background: var(--danger-text);
  }
  .theia-sync-conflicts {
    color: var(--text-secondary);
  }
  .theia-new-btn,
  .theia-mini-btn {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: 6px 12px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-new-btn {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-new-btn:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-mini-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-mini-btn.is-primary {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-mini-btn.is-primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-mini-btn.is-danger {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-new-btn:disabled,
  .theia-mini-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .theia-close-btn,
  .theia-thread-actions-btn {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    cursor: pointer;
    line-height: 0;
  }
  .theia-close-btn:hover,
  .theia-thread-actions-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-new-btn:focus-visible,
  .theia-mini-btn:focus-visible,
  .theia-close-btn:focus-visible,
  .theia-thread-actions-btn:focus-visible,
  .theia-thread-main:focus-visible,
  .theia-rename-input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-sheet-note,
  .theia-sheet-empty {
    margin: 0;
    border-radius: 16px;
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 10px 12px;
    font-size: 0.82rem;
    line-height: 1.4;
    text-align: center;
  }
  .theia-archived-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    color: var(--text-secondary);
    font-size: 0.78rem;
    line-height: 1.3;
    cursor: pointer;
  }
  .theia-archived-toggle input {
    accent-color: var(--accent);
    margin: 0;
  }
  .theia-thread-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .theia-thread-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: 18px;
    background: var(--bg-tertiary);
    padding: 6px;
  }
  .theia-thread-item.is-active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .theia-thread-item.is-archived {
    opacity: 0.78;
  }
  .theia-thread-row {
    display: flex;
    align-items: stretch;
    gap: 6px;
    min-width: 0;
  }
  .theia-thread-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    border: 0;
    border-radius: 14px;
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 10px;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .theia-thread-main:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-thread-main:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .theia-thread-item.is-active .theia-thread-main {
    background: var(--bg-elevated);
  }
  .theia-thread-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .theia-thread-title {
    color: var(--text-primary);
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-thread-preview {
    color: var(--text-secondary);
    font-size: 0.78rem;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-thread-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    color: var(--text-muted);
    font-size: 0.7rem;
    line-height: 1.3;
  }
  .theia-thread-badge {
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    padding: 1px 7px;
    font-size: 0.66rem;
    font-weight: 600;
  }
  .theia-thread-badge.is-active {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-thread-actions-btn {
    width: 34px;
    height: auto;
    min-height: 34px;
    align-self: stretch;
    font-size: 1rem;
    line-height: 1;
  }
  .theia-thread-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 2px;
  }
  .theia-rename-form {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-rename-input {
    flex: 1;
    min-width: 120px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 7px 10px;
    font: inherit;
    font-size: 0.85rem;
  }
  .theia-rename-input::placeholder {
    color: var(--text-muted);
  }
  .theia-delete-confirm {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-radius: 14px;
    background: var(--danger-soft);
    padding: 8px 10px;
  }
  .theia-delete-text {
    margin: 0;
    color: var(--danger-text);
    font-size: 0.78rem;
    line-height: 1.4;
  }
  .theia-delete-actions {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
  }
  .theia-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
