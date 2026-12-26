<script lang="ts">
import { onDestroy, tick } from 'svelte';
import { primaryAddressForUsername } from '../../../shared/mail-address.ts';
import { t } from '../i18n.ts';
import {
  applyMessageAction,
  getMailUnreadCount,
  isMailNotImplemented,
  listAddresses,
  listDrafts,
  listThreads,
  type MailFolder,
  type MailSecurity,
} from '../mail/api.ts';
import {
  filterMailThreads,
  groupMailThreads,
  groupMarkPattern,
  MAIL_FOLDER_KEYS,
  type MailFilter,
  type MailGroupId,
  type MailRow,
  mailAvatarTintClass,
  mailThreadActionId,
  mailThreadActionIds,
} from '../mail/inbox.ts';
import { goToMailCompose, goToMailSettings, goToMailThread } from '../mail/navigation.ts';
import { MailReader } from '../mail/reader.ts';
import { formatMailDate, mailInitials, securityLabel, triggerPop } from '../mail/ui.ts';
import { mountVaultUnlock } from '../mail/vault-unlock.ts';
import { iconHtml } from '../post/icon-html.ts';
import { showToast } from '../toast.ts';
import { uniqueBy } from '../unique.ts';
import { tryDeviceUnlock } from '../vault/session.ts';
import MailThreadPage from './MailThreadPage.svelte';

interface Props {
  currentUser: { id: string; username: string } | null;
}

let { currentUser }: Props = $props();

const FOLDERS: Array<{ id: MailFolder; key: string; icon: string }> = [
  { id: 'inbox', key: 'mail.folder_inbox', icon: 'inbox' },
  { id: 'sent', key: 'mail.folder_sent', icon: 'send' },
  { id: 'drafts', key: 'mail.folder_drafts', icon: 'drafts' },
  { id: 'archive', key: 'mail.folder_archive', icon: 'archive' },
  { id: 'spam', key: 'mail.folder_spam', icon: 'warning' },
  { id: 'trash', key: 'mail.folder_trash', icon: 'trash' },
];

const FILTERS: Array<{ id: MailFilter; key: string; fallback: string }> = [
  { id: 'all', key: 'mail.filter_all', fallback: 'All mail' },
  { id: 'unread', key: 'mail.unread', fallback: 'Unread' },
  { id: 'starred', key: 'mail.filter_starred', fallback: 'Starred' },
  { id: 'attachments', key: 'mail.filter_attachments', fallback: 'With attachments' },
];

const GROUP_LABELS: Record<MailGroupId, { key: string; fallback: string }> = {
  needs: { key: 'mail.group_needs', fallback: 'Needs you' },
  starred: { key: 'mail.group_starred', fallback: 'Starred' },
  updates: { key: 'mail.group_updates', fallback: 'Updates' },
  all: { key: 'mail.filter_all', fallback: 'All mail' },
};

let folder = $state<MailFolder>('inbox');
let threads = $state<MailRow[]>([]);
let counts = $state<Partial<Record<MailFolder, number>>>({});
let unreadTotal = $state(0);
let search = $state('');
let filter = $state<MailFilter>('all');
let grouped = $state(true);
let collapsed = $state<Partial<Record<MailGroupId, boolean>>>({});
let address = $state('');
let active = $state(false);
let locked = $state(false);
let loading = $state(true);
let loadingMore = $state(false);
let nextCursor = $state('');
let notReady = $state(false);
let loadError = $state('');
let invalidUsername = $state(false);
let selected = $state<Record<string, boolean>>({});
let selectedThreadId = $state('');
let canInline = $state(false);
let bulkBusy = $state(false);
let selectAllEl = $state<HTMLInputElement | undefined>();
let filterDetails = $state<HTMLDetailsElement | undefined>();
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let destroyed = false;
let unlockHost: HTMLDivElement;
let unlockInstance: { destroy: () => void } | null = null;

const showSide = $derived(Boolean(currentUser) && !invalidUsername);
const visible = $derived(filterMailThreads(threads, { query: search, filter }));
const sections = $derived(groupMailThreads(visible, grouped));
const selectedRows = $derived(visible.filter((row) => selected[row.id]));
const allSelected = $derived(visible.length > 0 && selectedRows.length === visible.length);
const someSelected = $derived(selectedRows.length > 0 && !allSelected);
const allStarred = $derived(selectedRows.length > 0 && selectedRows.every((row) => row.starred));
const activeFilter = $derived(FILTERS.find((option) => option.id === filter) ?? FILTERS[0]);
const folderLabel = $derived(t(MAIL_FOLDER_KEYS[folder]));
const panelOpen = $derived(canInline && selectedThreadId !== '' && threads.some((row) => row.id === selectedThreadId));

function folderCount(id: MailFolder): number {
  return counts[id] ?? (id === 'inbox' ? unreadTotal : 0);
}

function securityIcon(security: MailSecurity): string {
  return security === 'e2ee' ? 'shield' : security === 'at_rest' ? 'lock' : 'mail-open';
}

function securityClass(security: MailSecurity): string {
  return security.replace('_', '-');
}

function shortSecurity(security: MailSecurity): string {
  if (security === 'e2ee') return t('mail.tag_e2ee') || 'E2EE';
  if (security === 'at_rest') return t('mail.tag_at_rest') || 'At rest';
  return t('mail.tag_tls') || 'TLS';
}

function clearSelection(): void {
  selected = {};
}

function toggleSelected(id: string, checked: boolean): void {
  if (checked) {
    selected = { ...selected, [id]: true };
    return;
  }
  const next = { ...selected };
  delete next[id];
  selected = next;
}

function toggleSelectAll(checked: boolean): void {
  if (!checked) {
    clearSelection();
    return;
  }
  const next: Record<string, boolean> = {};
  for (const row of visible) next[row.id] = true;
  selected = next;
}

function toggleGroup(id: MailGroupId): void {
  collapsed = { ...collapsed, [id]: !collapsed[id] };
}

function setFilter(next: MailFilter): void {
  filter = next;
  clearSelection();
  if (filterDetails) filterDetails.open = false;
}

function toggleSideFilter(next: MailFilter): void {
  filter = filter === next ? 'all' : next;
  clearSelection();
}

function selectFolder(next: MailFolder): void {
  folder = next;
  search = '';
  filter = 'all';
  clearSelection();
  selectedThreadId = '';
  void loadThreads();
}

function scheduleSearch(): void {
  clearSelection();
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    if (destroyed || locked || !active) return;
    void loadThreads(true);
  }, 260);
}

async function loadThreads(background = false): Promise<void> {
  if (destroyed) return;
  if (locked) {
    loading = false;
    return;
  }
  if (!background) {
    loading = true;
    nextCursor = '';
  }
  loadError = '';
  notReady = false;
  try {
    const result =
      folder === 'drafts'
        ? await encryptedDraftList()
        : await listThreads({ folder, limit: 30, q: search.trim() || undefined });
    const reader = new MailReader(address);
    const decrypted = await reader.decryptThreadList(result);
    if (destroyed) return;
    threads = uniqueBy(decrypted.threads, (t) => t.id);
    counts = decrypted.counts ?? result.counts ?? counts;
    nextCursor = folder === 'drafts' ? '' : (result.next_cursor ?? '');
    if (folder === 'inbox') unreadTotal = counts.inbox ?? unreadTotal;
    if (result.threads.length > 0 && decrypted.threads.length === 0) {
      loadError = t('mail.key_unavailable') || 'Encrypted mail could not be opened on this device.';
    }
    if (selectedThreadId && !threads.some((row) => row.id === selectedThreadId)) {
      selectedThreadId = '';
    }
  } catch (error) {
    if (isMailNotImplemented(error)) notReady = true;
    else loadError = t('mail.load_failed') || 'Could not load mail.';
  } finally {
    if (!destroyed) loading = false;
  }
}

async function loadMore(): Promise<void> {
  if (!nextCursor || loadingMore || folder === 'drafts' || locked) return;
  loadingMore = true;
  try {
    const result = await listThreads({
      folder,
      cursor: nextCursor,
      limit: 30,
      q: search.trim() || undefined,
    });
    const reader = new MailReader(address);
    const decrypted = await reader.decryptThreadList(result);
    if (destroyed) return;
    threads = uniqueBy([...threads, ...decrypted.threads], (row) => row.id);
    nextCursor = result.next_cursor ?? '';
    counts = decrypted.counts ?? result.counts ?? counts;
  } catch {
    showToast(t('mail.load_failed'), true);
  } finally {
    loadingMore = false;
  }
}

async function encryptedDraftList() {
  const result = await listDrafts();
  return {
    threads: result.drafts.map((d) => ({
      id: d.id,
      folder: 'drafts' as const,
      subject: '',
      snippet: '',
      from_name: '',
      from_address: d.from_addr,
      date: d.received_at,
      unread: false,
      starred: false,
      has_attachment: d.has_attachments,
      message_count: 1,
      security: 'e2ee' as const,
      messageId: d.id,
    })),
    counts,
  };
}

function applyLocalRead(thread: MailRow): void {
  if (!thread.unread) return;
  thread.unread = false;
  unreadTotal = Math.max(0, unreadTotal - 1);
  if (folder === 'inbox') counts = { ...counts, inbox: Math.max(0, unreadTotal) };
}

function markRead(thread: MailRow): void {
  if (!thread.unread) return;
  applyLocalRead(thread);
  void applyMessageAction('read', [mailThreadActionId(thread)]).catch(() => undefined);
}

function toggleStar(thread: MailRow, starEl?: HTMLElement): void {
  const next = !thread.starred;
  thread.starred = next;
  if (next && starEl) triggerPop(starEl);
  void applyMessageAction(next ? 'star' : 'unstar', [mailThreadActionId(thread)]).catch(() => {
    thread.starred = !next;
    showToast(t('mail.action_failed'), true);
  });
}

function openThread(thread: MailRow): void {
  if (thread.folder === 'drafts') {
    goToMailCompose(thread.messageId ?? thread.id);
    return;
  }
  markRead(thread);
  if (canInline) {
    selectedThreadId = thread.id;
    return;
  }
  goToMailThread(thread.id);
}

function closePanel(): void {
  selectedThreadId = '';
  void loadThreads(true);
}

type BulkAction = 'read' | 'star' | 'unstar' | 'archive' | 'trash';

async function runBulk(action: BulkAction): Promise<void> {
  const rows = selectedRows.slice();
  if (rows.length === 0 || bulkBusy) return;
  bulkBusy = true;
  try {
    await applyMessageAction(action, mailThreadActionIds(rows));
    if (action === 'archive' || action === 'trash') {
      const ids = new Set(rows.map((row) => row.id));
      threads = threads.filter((row) => !ids.has(row.id));
      if (selectedThreadId && ids.has(selectedThreadId)) selectedThreadId = '';
    } else if (action === 'star' || action === 'unstar') {
      for (const row of rows) row.starred = action === 'star';
    } else if (action === 'read') {
      for (const row of rows) applyLocalRead(row);
    }
    clearSelection();
    await loadThreads(true);
  } catch (error) {
    showToast(
      isMailNotImplemented(error)
        ? t('mail.not_ready_action') || 'This action arrives with the next Mail release.'
        : t('mail.action_failed') || 'Could not apply this action.',
      true,
    );
  } finally {
    bulkBusy = false;
  }
}

// The session is adopted by MailView in its onMount, which can run after this
// child's onMount. React to the prop instead of assuming it is set at mount.
let started = false;
$effect(() => {
  if (!currentUser || started || destroyed) return;
  started = true;
  void (async () => {
    try {
      address = primaryAddressForUsername(currentUser.username);
    } catch {
      invalidUsername = true;
      return;
    }
    const [addresses, unread] = await Promise.all([
      listAddresses().catch(() => ({ addresses: [] })),
      getMailUnreadCount().catch(() => 0),
    ]);
    if (destroyed) return;
    unreadTotal = unread;
    const mine = addresses.addresses.find((a) => a.address === address);
    active = mine?.state === 'active';
    if (!active) {
      loading = false;
      return;
    }
    await tryDeviceUnlock();
    if (destroyed) return;
    locked = !(await import('../vault/session.ts').then((m) => m.isVaultUnlocked()));
    if (destroyed) return;
    if (locked) {
      loading = false;
      // The unlock host only exists after Svelte renders the locked branch.
      await tick();
      if (destroyed) return;
      if (unlockHost) {
        unlockInstance = mountVaultUnlock(unlockHost, () => {
          if (destroyed) return;
          locked = false;
          void loadThreads();
        });
      }
      return;
    }
    if (!destroyed) await loadThreads();
  })();
});

$effect(() => {
  if (typeof window === 'undefined') return;
  const media = window.matchMedia('(min-width: 1280px)');
  const sync = () => {
    canInline = media.matches;
    if (!media.matches) selectedThreadId = '';
  };
  sync();
  media.addEventListener('change', sync);
  return () => media.removeEventListener('change', sync);
});

$effect(() => {
  if (selectAllEl) selectAllEl.indeterminate = someSelected;
});

$effect(() => {
  if (typeof window === 'undefined') return;
  const closeOnClick = (event: MouseEvent) => {
    if (filterDetails?.open && !filterDetails.contains(event.target as Node)) filterDetails.open = false;
  };
  const closeOnKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && filterDetails?.open) filterDetails.open = false;
  };
  document.addEventListener('click', closeOnClick);
  document.addEventListener('keydown', closeOnKey);
  return () => {
    document.removeEventListener('click', closeOnClick);
    document.removeEventListener('keydown', closeOnKey);
  };
});

onDestroy(() => {
  destroyed = true;
  if (searchTimer) clearTimeout(searchTimer);
  // mountVaultUnlock returns a destroy handle, not a Svelte mount instance.
  unlockInstance?.destroy();
  unlockInstance = null;
});
</script>

<div
  class="mail-page"
  class:mail-page--panel={panelOpen}
  class:mail-page--bare={!showSide}
>
  {#if showSide}
    <aside class="mail-side" aria-label={t('mail.title') || 'Mail'}>
      <div class="mail-account">
        <span class="mail-avatar mail-avatar--green" aria-hidden="true">
          {mailInitials(currentUser?.username || '?')}
        </span>
        <span class="mail-account__text">
          <b title={currentUser?.username}>{currentUser?.username}</b>
          <small title={address}>{address}</small>
        </span>
      </div>

      <nav class="mail-folder-tabs" aria-label={t('mail.folders') || 'Folders'}>
        {#each FOLDERS as f (f.id)}
          <button
            type="button"
            class="mail-folder-tab"
            class:active={folder === f.id}
            data-folder={f.id}
            aria-current={folder === f.id ? 'page' : undefined}
            onclick={() => selectFolder(f.id)}
          >
            {@html iconHtml(f.icon as never, 15)}
            <span class="mail-folder-label">{t(f.key) || f.id}</span>
            <span
              class="mail-count"
              class:mail-count--visible={folderCount(f.id) > 0}
              data-count={f.id}
            >
              {folderCount(f.id) > 99 ? '99+' : folderCount(f.id) > 0 ? folderCount(f.id) : ''}
            </span>
          </button>
        {/each}
      </nav>

      <div class="mail-side__group">
        <span class="mail-side__label">{t('mail.filters') || 'Filters'}</span>
        <button
          type="button"
          class="mail-side__filter"
          class:active={filter === 'unread'}
          aria-pressed={filter === 'unread'}
          onclick={() => toggleSideFilter('unread')}
        >
          {@html iconHtml('mail', 14)}
          <span>{t('mail.unread') || 'Unread'}</span>
        </button>
        <button
          type="button"
          class="mail-side__filter"
          class:active={filter === 'starred'}
          aria-pressed={filter === 'starred'}
          onclick={() => toggleSideFilter('starred')}
        >
          {@html iconHtml('star', 14)}
          <span>{t('mail.filter_starred') || 'Starred'}</span>
        </button>
        <button
          type="button"
          class="mail-side__filter"
          class:active={filter === 'attachments'}
          aria-pressed={filter === 'attachments'}
          onclick={() => toggleSideFilter('attachments')}
        >
          {@html iconHtml('paperclip', 14)}
          <span>{t('mail.filter_attachments') || 'With attachments'}</span>
        </button>
      </div>

      <div class="mail-side__foot">
        <button type="button" class="mail-side__settings" onclick={() => goToMailSettings()}>
          {@html iconHtml('settings', 15)}
          <span>{t('mail.settings') || 'Mail settings'}</span>
        </button>
      </div>
    </aside>
  {/if}

  <section class="mail-main" aria-label={t('mail.title') || 'Mail'}>
    <header class="mail-head">
      <h1 class="mail-path">
        <span>{t('mail.title') || 'Mail'}</span>
        <i aria-hidden="true">/</i>
        <span>{folderLabel}</span>
      </h1>
      <div class="mail-topbar-actions">
        <button class="mail-compose-button" type="button" onclick={() => goToMailCompose()}>
          {@html iconHtml('compose', 15)}
          <span>{t('mail.new_mail') || 'New mail'}</span>
        </button>
        <button
          type="button"
          class="mail-icon-button"
          aria-label={t('mail.settings') || 'Mail settings'}
          title={t('mail.settings') || 'Mail settings'}
          onclick={() => goToMailSettings()}
        >
          {@html iconHtml('settings', 17)}
        </button>
      </div>
    </header>

    {#if showSide}
      <div class="mail-tools">
        <button
          type="button"
          class="mail-box"
          aria-label={t('mail.settings_mailbox') || 'Mailbox'}
          title={address}
          onclick={() => goToMailSettings()}
        >
          {@html iconHtml('inbox', 15)}
          <span dir="auto">{address}</span>
          {@html iconHtml('chevron-down', 12)}
        </button>
        <span class="mail-tools__sep" aria-hidden="true"></span>
        <details class="mail-menu" bind:this={filterDetails}>
          <summary class="mail-tool">
            {@html iconHtml('sliders', 15)}
            <span>{t(activeFilter.key) || activeFilter.fallback}</span>
            {@html iconHtml('chevron-down', 12)}
          </summary>
          <div class="mail-menu__panel" role="menu" aria-label={t('mail.filter') || 'Filter'}>
            {#each FILTERS as option (option.id)}
              <button
                type="button"
                class="mail-menu__item"
                role="menuitemradio"
                aria-checked={filter === option.id}
                onclick={() => setFilter(option.id)}
              >
                <span class="mail-menu__check" aria-hidden="true">
                  {#if filter === option.id}{@html iconHtml('check', 12)}{/if}
                </span>
                <span>{t(option.key) || option.fallback}</span>
              </button>
            {/each}
          </div>
        </details>
        <label class="mail-search mail-search--compact">
          {@html iconHtml('search', 15)}
          <input
            type="search"
            placeholder={t('mail.search_placeholder') || 'Search mail'}
            aria-label={t('mail.search_placeholder') || 'Search mail'}
            bind:value={search}
            oninput={() => scheduleSearch()}
          />
        </label>
        <span class="mail-tools__end">
          <label class="mail-switch" title={t('mail.group_inbox') || 'Group inbox'}>
            <span class="mail-switch__label">{t('mail.group_inbox') || 'Group inbox'}</span>
            <input
              type="checkbox"
              class="mail-switch__input"
              role="switch"
              aria-label={t('mail.group_inbox') || 'Group inbox'}
              bind:checked={grouped}
            />
            <span class="mail-switch__track" aria-hidden="true">
              <span class="mail-switch__thumb"></span>
            </span>
          </label>
        </span>
      </div>

      {#if selectedRows.length > 0}
        <div class="mail-bulk" role="toolbar" aria-label={t('mail.bulk_actions') || 'Mail actions'}>
          <span class="mail-bulk__count">
            {t('mail.selected', { count: selectedRows.length })}
          </span>
          <button type="button" class="mail-act" disabled={bulkBusy} onclick={() => void runBulk('read')}>
            {@html iconHtml('check', 14)}
            <span>{t('mail.mark_read') || 'Mark as read'}</span>
          </button>
          <button
            type="button"
            class="mail-act"
            disabled={bulkBusy}
            onclick={() => void runBulk(allStarred ? 'unstar' : 'star')}
          >
            {@html iconHtml('star', 14)}
            <span>{allStarred ? t('mail.unstar') || 'Unstar' : t('mail.star') || 'Star'}</span>
          </button>
          <button type="button" class="mail-act" disabled={bulkBusy} onclick={() => void runBulk('archive')}>
            {@html iconHtml('archive', 14)}
            <span>{t('mail.archive') || 'Archive'}</span>
          </button>
          <button type="button" class="mail-act" disabled={bulkBusy} onclick={() => void runBulk('trash')}>
            {@html iconHtml('trash', 14)}
            <span>{t('mail.delete') || 'Delete'}</span>
          </button>
          <button type="button" class="mail-act mail-act--quiet" onclick={clearSelection}>
            {t('mail.clear_selection') || 'Clear selection'}
          </button>
        </div>
      {/if}
    {/if}

    <div class="mail-list">
      {#if !currentUser}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">{t('mail.requires_login') || 'Sign in to use Mail.'}</p>
        </div>
      {:else if invalidUsername}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">
            {t('mail.invalid_username') || 'Your username cannot be a Mail address.'}
          </p>
        </div>
      {:else if !active}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">{t('mail.not_activated') || 'Mail is not activated yet.'}</p>
          <p>{t('mail.activate_hint') || ''}</p>
          <button type="button" class="mail-button mail-button--primary" onclick={() => goToMailSettings()}>
            {t('mail.open_settings') || 'Open Mail settings'}
          </button>
        </div>
      {:else if locked}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">{t('mail.unlock_to_read') || 'Unlock to read mail'}</p>
          <div bind:this={unlockHost}></div>
        </div>
      {:else if loading}
        <div class="mail-scroll mail-list-loading">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="mail-skeleton-row">
              <span class="mail-skeleton-line mail-skeleton-check"></span>
              <span class="mail-skeleton-avatar"></span>
              <span class="mail-skeleton-body">
                <span class="mail-skeleton-line" style="width: 45%"></span>
                <span class="mail-skeleton-line" style="width: 78%"></span>
              </span>
              <span class="mail-skeleton-line" style="width: 60%"></span>
              <span class="mail-skeleton-line" style="width: 70%"></span>
            </div>
          {/each}
        </div>
      {:else if loadError}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">{t('mail.load_failed_title') || 'Could not load mail'}</p>
          <p>{loadError}</p>
          <button type="button" onclick={() => void loadThreads()}>{t('common.retry') || 'Retry'}</button>
        </div>
      {:else if notReady}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">{t('mail.not_ready_title') || 'Mailbox is getting ready'}</p>
          <p>{t('mail.not_ready_desc') || ''}</p>
        </div>
      {:else if visible.length === 0}
        <div class="page-empty">
          <span class="page-empty-icon"></span>
          <p class="page-empty-title fx-display">
            {search || filter !== 'all'
              ? t('mail.filter_empty_title') || 'No mail matches this view'
              : folder === 'inbox'
                ? t('mail.empty_inbox_title') || 'Your inbox is quiet'
                : folderLabel || 'Mail'}
          </p>
          <p>
            {search || filter !== 'all'
              ? t('mail.filter_empty_desc') || 'Try a different search or filter.'
              : folder === 'inbox'
                ? t('mail.empty_inbox_desc') || 'New mail will appear here.'
                : t('mail.empty_desc') || 'There are no messages in this folder.'}
          </p>
        </div>
      {:else}
        <div class="mail-table" role="table" aria-label={folderLabel || 'Mail'}>
          <div class="mail-scroll" role="rowgroup">
            <div class="mail-table__head" role="row">
              <span class="mail-check-cell" role="columnheader">
                <input
                  bind:this={selectAllEl}
                  type="checkbox"
                  class="mail-check"
                  aria-label={t('mail.select_all') || 'Select all mail in view'}
                  checked={allSelected}
                  onchange={(event) => toggleSelectAll(event.currentTarget.checked)}
                />
              </span>
              <span role="columnheader">{t('mail.from') || 'From'}</span>
              <span class="mail-col-msg" role="columnheader">{t('mail.col_message') || 'Message'}</span>
              <span class="mail-col-label" role="columnheader">{t('mail.col_label') || 'Label'}</span>
              <span class="mail-col-time" role="columnheader">{t('mail.col_received') || 'Received'}</span>
            </div>

            {#each sections as section (section.id)}
              <div class="mail-group-row" role="row">
                <div class="mail-group-cell" role="cell">
                  <button
                    type="button"
                    class="mail-group-toggle"
                    aria-expanded={!collapsed[section.id]}
                    onclick={() => toggleGroup(section.id)}
                  >
                    <span class="mail-chev" data-open={!collapsed[section.id] ? 'true' : undefined}>
                      {@html iconHtml('chevron-down', 13)}
                    </span>
                    {#if section.id !== 'all'}
                      <span class={`mail-group__mark mail-group__mark--${section.id}`} aria-hidden="true">
                        {#each groupMarkPattern(section.id) as on, index (index)}
                          <i data-on={on ? '' : undefined}></i>
                        {/each}
                      </span>
                    {/if}
                    <span class="mail-group__name">
                      {t(GROUP_LABELS[section.id].key) || GROUP_LABELS[section.id].fallback}
                    </span>
                    <span class="mail-group__count">{section.count}</span>
                  </button>
                </div>
              </div>

              {#if !collapsed[section.id]}
                {#each section.threads as thread (thread.id)}
                  {@const sender = thread.from_name || thread.from_address || '?'}
                  {@const subject = thread.subject || t('mail.no_subject') || '(No subject)'}
                  {@const picked = Boolean(selected[thread.id])}
                  <div
                    class="mail-thread-row"
                    class:mail-thread-row--unread={thread.unread}
                    data-thread-id={thread.id}
                    data-picked={picked ? 'true' : undefined}
                    data-selected={selectedThreadId === thread.id ? 'true' : undefined}
                    role="row"
                    aria-selected={picked}
                    tabindex="0"
                    onclick={() => openThread(thread)}
                    onkeydown={(event) => {
                      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openThread(thread);
                      }
                    }}
                  >
                    <span class="mail-check-cell" role="cell">
                      <input
                        type="checkbox"
                        class="mail-check"
                        checked={picked}
                        aria-label={(t('mail.select_thread') || 'Select mail from {name}').replace(
                          '{name}',
                          sender,
                        )}
                        onclick={(event) => event.stopPropagation()}
                        onchange={(event) => toggleSelected(thread.id, event.currentTarget.checked)}
                      />
                    </span>
                    <span class="mail-from-cell" role="cell">
                      <span class={`mail-avatar ${mailAvatarTintClass(sender)}`} aria-hidden="true">
                        {mailInitials(sender)}
                      </span>
                      <b class="mail-sender" dir="auto" title={sender}>{sender}</b>
                      {#if thread.unread}
                        <span class="mail-unread-dot" aria-label={t('mail.unread') || 'Unread'}></span>
                      {/if}
                    </span>
                    <span class="mail-msg-cell" role="cell">
                      <span class="mail-row-line">
                        {#if thread.folder === 'drafts'}
                          <span class="mail-draft-badge">{t('mail.draft_badge') || 'Draft'}</span>
                        {/if}
                        <b class="mail-row-subject" dir="auto" title={subject}>{subject}</b>
                        <span class="mail-row-snippet" dir="auto">{thread.snippet}</span>
                      </span>
                    </span>
                    <span class="mail-label-cell" role="cell">
                      <span
                        class={`mail-tag mail-tag--${securityClass(thread.security)}`}
                        title={securityLabel(thread.security)}
                      >
                        {@html iconHtml(securityIcon(thread.security), 11)}
                        <span>{shortSecurity(thread.security)}</span>
                      </span>
                      {#if thread.has_attachment}
                        <span
                          class="mail-clip"
                          aria-label={t('mail.has_attachment') || 'Has attachment'}
                          title={t('mail.has_attachment') || 'Has attachment'}
                        >
                          {@html iconHtml('paperclip', 14)}
                        </span>
                      {/if}
                    </span>
                    <span class="mail-time-cell" role="cell">
                      <button
                        type="button"
                        class="mail-row-action mail-star"
                        class:mail-star--active={thread.starred}
                        aria-label={thread.starred
                          ? t('mail.unstar') || 'Unstar'
                          : t('mail.star') || 'Star'}
                        aria-pressed={thread.starred}
                        onclick={(event) => {
                          event.stopPropagation();
                          toggleStar(thread, event.currentTarget);
                        }}
                      >
                        {@html iconHtml('star', 15)}
                      </button>
                      <time class="mail-thread-date" datetime={thread.date}>
                        {formatMailDate(thread.date)}
                      </time>
                    </span>
                  </div>
                {/each}
              {/if}
            {/each}

            {#if nextCursor}
              <div class="mail-more">
                <button
                  type="button"
                  class="mail-button mail-button--secondary"
                  disabled={loadingMore}
                  onclick={() => void loadMore()}
                >
                  {t('mail.load_more') || 'Load more'}
                </button>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </section>

  {#if panelOpen}
    <aside class="mail-panel" aria-label={t('mail.message_view') || 'Message'}>
      {#key selectedThreadId}
        <MailThreadPage
          {currentUser}
          threadId={selectedThreadId}
          panel
          onClose={closePanel}
          onRefresh={() => void loadThreads(true)}
        />
      {/key}
    </aside>
  {/if}
</div>
