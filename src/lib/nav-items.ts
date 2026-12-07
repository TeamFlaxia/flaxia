// Primary navigation model.
//
// Shared by the Svelte LeftNav so guest and signed-in navigation cannot drift.
// deliberately limited to the public sections: Maps and Translate are account
// features and are not advertised to logged-out visitors.
import type { IconName } from './icons.js';

export interface NavItemDef {
  id: string;
  /** Locale key; the caller resolves it so this module stays DOM/i18n-free. */
  labelKey: string;
  icon: IconName;
}

export interface NavItemsOptions {
  /** Opt-in experimental features; Computers is hidden until enabled. */
  experimentalFeatures?: boolean;
}

export function navItemsFor(signedIn: boolean, { experimentalFeatures = false }: NavItemsOptions = {}): NavItemDef[] {
  const items: NavItemDef[] = [
    { id: 'home', labelKey: 'nav.home', icon: 'home' },
    { id: 'explore', labelKey: 'nav.explore', icon: 'explore' },
    { id: 'arcade', labelKey: 'nav.arcade', icon: 'arcade' },
  ];

  if (signedIn) {
    items.push(
      { id: 'notifications', labelKey: 'nav.notifications', icon: 'notifications' },
      { id: 'bookmarks', labelKey: 'nav.bookmarks', icon: 'bookmark' },
    );
    if (experimentalFeatures) {
      items.push({ id: 'computers', labelKey: 'nav.computers', icon: 'monitor' });
    }
  }

  return items;
}

/**
 * Tools menu entries shown above the account row. These are account features,
 * so guests get an empty list and the toolbox is not rendered for them.
 */
export function navToolItemsFor(
  signedIn: boolean,
  { experimentalFeatures = false }: NavItemsOptions = {},
): NavItemDef[] {
  if (!signedIn) return [];
  const items: NavItemDef[] = [
    { id: 'mail', labelKey: 'nav.mail', icon: 'mail' },
    { id: 'translate', labelKey: 'nav.translate', icon: 'translate' },
    { id: 'maps', labelKey: 'nav.maps', icon: 'maps' },
  ];
  if (experimentalFeatures) {
    items.push({ id: 'computers', labelKey: 'nav.computers', icon: 'monitor' });
  }
  return items;
}

/** Sections that are account-only and must never appear in the guest rail. */
export const ACCOUNT_ONLY_NAV_IDS = ['maps', 'translate', 'notifications', 'bookmarks', 'computers'] as const;
