<script lang="ts">
import { onMount } from 'svelte';
import { filterPaletteItems, type PaletteMatchable } from '../command-palette/filter.ts';
import { t } from '../i18n.ts';
import { navigate } from '../navigation.ts';
import { openShortcutSheet } from '../shortcut-sheet.ts';
import { setTheme, type Theme } from '../theme.ts';
import Dialog from './ui/Dialog.svelte';

/**
 * Global ⌘K/Ctrl-K command palette, modelled on cmdk's interaction contract
 * (grouped items, keyword aliases, nested pages, keyboard-first navigation)
 * as a Svelte component — no React/Radix runtime. Open/close is instant:
 * keyboard-initiated surfaces must not animate.
 */

interface PaletteCommand extends PaletteMatchable {
  id: string;
  group: 'navigate' | 'actions';
  run: () => void;
}

type Page = 'root' | 'theme';

let open = $state(false);
let query = $state('');
let page = $state<Page>('root');
let activeIndex = $state(0);
let inputEl = $state<HTMLInputElement>();

const listId = 'fx-cmdk-list';

function closePalette(): void {
  open = false;
}

function resetPalette(): void {
  query = '';
  page = 'root';
  activeIndex = 0;
}

function go(path: string): void {
  closePalette();
  void navigate(path);
}

const rootItems: PaletteCommand[] = [
  {
    id: 'nav:home',
    group: 'navigate',
    text: t('nav.home'),
    keywords: ['ホーム', 'timeline', 'feed'],
    run: () => go('/home'),
  },
  {
    id: 'nav:explore',
    group: 'navigate',
    text: t('nav.explore'),
    keywords: ['探索', 'discover'],
    run: () => go('/explore'),
  },
  {
    id: 'nav:arcade',
    group: 'navigate',
    text: t('nav.arcade'),
    keywords: ['アーケード', 'games'],
    run: () => go('/arcade'),
  },
  {
    id: 'nav:notifications',
    group: 'navigate',
    text: t('nav.notifications'),
    keywords: ['通知', 'notices'],
    run: () => go('/notifications'),
  },
  {
    id: 'nav:bookmarks',
    group: 'navigate',
    text: t('nav.bookmarks'),
    keywords: ['ブックマーク'],
    run: () => go('/bookmarks'),
  },
  { id: 'nav:mail', group: 'navigate', text: t('nav.mail'), keywords: ['メール', 'messages'], run: () => go('/mail') },
  { id: 'nav:maps', group: 'navigate', text: t('nav.maps'), keywords: ['マップ', '地図'], run: () => go('/maps') },
  {
    id: 'nav:theia',
    group: 'navigate',
    text: t('nav.theia'),
    keywords: ['テリア', 'terminal'],
    run: () => go('/theia'),
  },
  {
    id: 'nav:settings',
    group: 'navigate',
    text: t('nav.settings'),
    keywords: ['設定', 'preferences'],
    run: () => go('/settings'),
  },
  {
    id: 'nav:docs',
    group: 'navigate',
    text: t('docs.title'),
    keywords: ['ドキュメント', 'documentation'],
    run: () => go('/docs'),
  },
  {
    id: 'action:theme',
    group: 'actions',
    text: t('command_palette.theme'),
    keywords: ['テーマ', 'dark', 'light', 'ダーク', 'ライト'],
    run: () => {
      page = 'theme';
      query = '';
      activeIndex = 0;
    },
  },
  {
    id: 'action:shortcuts',
    group: 'actions',
    text: t('shortcuts.title'),
    keywords: ['ショートカット', 'キーボード', 'keys'],
    run: () => {
      closePalette();
      openShortcutSheet();
    },
  },
];

const themeItems: PaletteCommand[] = [
  {
    id: 'theme:light',
    group: 'actions',
    text: t('theme.light'),
    keywords: ['ライト'],
    run: () => {
      setTheme('light');
      closePalette();
    },
  },
  {
    id: 'theme:dark',
    group: 'actions',
    text: t('theme.dark'),
    keywords: ['ダーク'],
    run: () => {
      setTheme('dark');
      closePalette();
    },
  },
  {
    id: 'theme:system',
    group: 'actions',
    text: t('theme.system'),
    keywords: ['システム'],
    run: () => {
      setTheme('system');
      closePalette();
    },
  },
];

const searchItem: PaletteCommand = $derived({
  id: 'action:search',
  group: 'actions',
  text: t('command_palette.search_for', { query: query.trim() }),
  keywords: [],
  run: () => go(`/search?q=${encodeURIComponent(query.trim())}&type=posts`),
});

const visible: PaletteCommand[] = $derived.by(() => {
  if (page === 'theme') return filterPaletteItems(themeItems, query);
  const filtered = filterPaletteItems(rootItems, query);
  return query.trim() ? [searchItem, ...filtered] : filtered;
});

const clampedIndex = $derived(Math.min(activeIndex, Math.max(0, visible.length - 1)));
const activeId = $derived(visible[clampedIndex] ? `fx-cmdk-item-${visible[clampedIndex].id}` : undefined);

type Row = { type: 'heading'; label: string } | { type: 'item'; item: PaletteCommand; index: number };

const rows: Row[] = $derived.by(() => {
  const out: Row[] = [];
  let currentGroup: string | null = null;
  visible.forEach((item, index) => {
    if (page === 'root' && item.group !== currentGroup) {
      currentGroup = item.group;
      out.push({
        type: 'heading',
        label: item.group === 'navigate' ? t('command_palette.navigate') : t('command_palette.actions'),
      });
    }
    out.push({ type: 'item', item, index });
  });
  return out;
});

// Keep the active row visible while arrowing through a long list.
$effect(() => {
  if (!open || !activeId) return;
  document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
});

// Reset the cursor whenever the query or page changes.
$effect(() => {
  query;
  page;
  activeIndex = 0;
});

// The palette owns focus of its search input: Dialog no longer moves focus.
$effect(() => {
  if (!open) return;
  inputEl?.focus({ preventScroll: true });
});

function runActive(): void {
  visible[clampedIndex]?.run();
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (visible.length === 0) return;
    const dir = event.key === 'ArrowDown' ? 1 : -1;
    activeIndex = (clampedIndex + dir + visible.length) % visible.length;
    return;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    activeIndex = 0;
    return;
  }
  if (event.key === 'End') {
    event.preventDefault();
    activeIndex = Math.max(0, visible.length - 1);
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    runActive();
    return;
  }
  if (event.key === 'Backspace' && page === 'theme' && query === '') {
    page = 'root';
    activeIndex = 0;
  }
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.repeat) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (open) {
      closePalette();
    } else {
      resetPalette();
      open = true;
    }
  }
}

onMount(() => {
  window.addEventListener('keydown', onGlobalKeydown);
  return () => window.removeEventListener('keydown', onGlobalKeydown);
});
</script>

<Dialog
  bind:open
  animate={false}
  class="fx-command-palette-dialog"
  ariaLabel={t('shortcuts.search')}
  onClose={resetPalette}
  onEscape={() => {
    // Escape on the theme subpage returns to the root page instead of closing.
    if (page !== 'theme') return false;
    page = 'root';
    query = '';
    activeIndex = 0;
    return true;
  }}
>
  <div class="fx-cmdk">
    <input
      bind:this={inputEl}
      class="fx-cmdk__input"
      type="text"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-activedescendant={activeId}
      aria-label={t('shortcuts.search')}
      placeholder={t('shortcuts.search')}
      autocomplete="off"
      spellcheck={false}
      value={query}
      oninput={(e) => {
        query = e.currentTarget.value;
      }}
      onkeydown={onInputKeydown}
    />
    <ul id={listId} role="listbox" class="fx-cmdk__list" aria-label={t('shortcuts.search')}>
      {#each rows as row (row.type === 'heading' ? `h:${row.label}` : row.item.id)}
        {#if row.type === 'heading'}
          <li class="fx-cmdk__group" role="presentation">{row.label}</li>
        {:else}
          <li
            id={`fx-cmdk-item-${row.item.id}`}
            class="fx-cmdk__item"
            role="option"
            aria-selected={row.index === clampedIndex}
            onclick={() => row.item.run()}
            onpointerenter={() => {
              activeIndex = row.index;
            }}
          >
            {row.item.text}
          </li>
        {/if}
      {/each}
      {#if visible.length === 0}
        <li class="fx-cmdk__empty" role="presentation">{t('command_palette.empty')}</li>
      {/if}
    </ul>
  </div>
</Dialog>

<style>
  .fx-cmdk__input {
    width: 100%;
    box-sizing: border-box;
    padding: 14px 16px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--text-primary);
    font-size: 1rem;
    outline: none;
  }

  .fx-cmdk__list {
    max-height: 320px;
    margin: 0;
    padding: 6px;
    overflow-y: auto;
    list-style: none;
  }

  .fx-cmdk__group {
    padding: 8px 8px 4px;
    color: var(--text-muted);
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: var(--tracking-wide, 0.04em);
    text-transform: uppercase;
  }

  .fx-cmdk__item {
    padding: 8px;
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: 0.875rem;
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .fx-cmdk__item[aria-selected='true'] {
    background: var(--bg-hover);
  }

  .fx-cmdk__empty {
    padding: 16px 8px;
    color: var(--text-muted);
    font-size: 0.875rem;
    text-align: center;
  }
</style>
