<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: types and markup-only helpers
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onMount, tick } from 'svelte';
import { loadSettingsCategories, type SettingsCategory } from '../../components/SettingsPage.ts';
import { t } from '../i18n.ts';
import { attachIcons } from '../icons.ts';
import { groupSettingsCategories } from '../settings/categories.ts';

interface Props {
  currentUser?: Record<string, unknown> | null;
  initialCategory?: string | null;
}
let { currentUser = null, initialCategory = null }: Props = $props();

let root: HTMLDivElement;
let categories = $state<SettingsCategory[]>([]);
let active = $state<string | null>(null);
let content: { categories: SettingsCategory[]; destroy: () => void } | null = null;
const panels = new Map<string, HTMLElement>();
const buttons = new Map<string, HTMLButtonElement>();
let overviewScrollY = 0;

const groups = $derived(groupSettingsCategories(categories));
const activeCategory = $derived(categories.find((category) => category.id === active) ?? null);

function showCategory(id: string, moveFocus = true): void {
  if (!categories.some((category) => category.id === id)) return;
  if (active === null) overviewScrollY = window.scrollY;
  active = id;
  if (!moveFocus) return;
  void tick().then(() => {
    window.scrollTo({ top: 0 });
    panels.get(id)?.focus({ preventScroll: true });
  });
}

function goBack(): void {
  if (active === null) {
    window.history.back();
    return;
  }
  const previous = active;
  active = null;
  void tick().then(() => {
    buttons.get(previous)?.focus({ preventScroll: true });
    window.scrollTo({ top: overviewScrollY });
  });
}

function registerButton(node: HTMLButtonElement, id: string) {
  buttons.set(id, node);
  return {
    destroy() {
      buttons.delete(id);
    },
  };
}

function registerPanel(node: HTMLElement, id: string) {
  panels.set(id, node);
  return {
    destroy() {
      panels.delete(id);
    },
  };
}

/** Adopt the section DOM the settings adapter built for this category. */
function appendSections(node: HTMLElement, sections: HTMLElement[]) {
  for (const section of sections) node.appendChild(section);
  return {
    destroy() {
      for (const section of sections) section.remove();
    },
  };
}

onMount(() => {
  content = loadSettingsCategories({ currentUser } as never);
  const loaded = content.categories;
  categories = loaded;
  active = initialCategory && loaded.some((category) => category.id === initialCategory) ? initialCategory : null;
  void tick().then(() => {
    if (root) attachIcons(root);
  });
  return () => {
    content?.destroy();
    content = null;
    panels.clear();
    buttons.clear();
  };
});
</script>

<div class="settings-page" bind:this={root}>
  <header class="settings-header">
    <button
      type="button"
      class="settings-back"
      aria-label={active ? t('settings.back_to_overview') : t('common.back')}
      onclick={goBack}
    >
      ←
    </button>
    <h1 tabindex="-1">
      <span class="settings-title-icon" data-icon="settings" aria-hidden="true"></span>
      {activeCategory ? t(activeCategory.titleKey) : t('settings.title')}
    </h1>
  </header>

  <nav class="settings-overview" aria-label={t('settings.title')} hidden={active !== null}>
    <p class="settings-introduction">{t('settings.introduction')}</p>
    {#each groups as group (group.key)}
      <section class="settings-group">
        <h2 class="settings-group-title">{t(group.key)}</h2>
        <div class="settings-category-list">
          {#each group.items as category (category.id)}
            <button
              type="button"
              class="settings-category"
              use:registerButton={category.id}
              onclick={() => showCategory(category.id)}
            >
              <span class="settings-category-icon" data-icon={category.iconName} aria-hidden="true"></span>
              <span class="settings-category-text">
                <span class="settings-category-label">{t(category.titleKey)}</span>
                <span class="settings-category-description">{t(category.descriptionKey)}</span>
              </span>
              <span class="settings-category-chevron" aria-hidden="true">›</span>
            </button>
          {/each}
        </div>
      </section>
    {/each}
  </nav>

  <div class="settings-content" hidden={active === null}>
    {#each categories as category (category.id)}
      <section
        class="settings-panel"
        aria-label={t(category.titleKey)}
        tabindex="-1"
        hidden={active !== category.id}
        use:registerPanel={category.id}
        use:appendSections={category.sections}
      >
        <p class="settings-panel-description">{t(category.descriptionKey)}</p>
      </section>
    {/each}
  </div>
</div>
