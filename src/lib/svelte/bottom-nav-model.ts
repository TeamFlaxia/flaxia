// Pure data for the mobile bottom navigation. The Svelte component renders it;
// keeping the tab table here makes the order and icon names explicit.
import type { IconName } from '../icons.ts';

export interface BottomNavItem {
  id: string;
  labelKey: string;
  iconName: IconName;
}

export const BOTTOM_NAV_ITEMS = [
  { id: 'home', labelKey: 'nav.home', iconName: 'home' },
  { id: 'explore', labelKey: 'nav.explore', iconName: 'explore' },
  { id: 'arcade', labelKey: 'nav.arcade', iconName: 'arcade' },
  { id: 'notifications', labelKey: 'nav.notifications', iconName: 'notifications' },
] as const satisfies readonly BottomNavItem[];

export interface BottomNavOptions {
  /** Opt-in experimental features; Computers is hidden until enabled. */
  experimentalFeatures?: boolean;
  /** Computers is account-only, like its left-rail entry. */
  signedIn?: boolean;
}

/** Tabs for the mobile bar: the fixed tabs plus Computers for opted-in users. */
export function bottomNavItemsFor({
  experimentalFeatures = false,
  signedIn = false,
}: BottomNavOptions = {}): BottomNavItem[] {
  const items: BottomNavItem[] = [...BOTTOM_NAV_ITEMS];
  if (signedIn && experimentalFeatures) {
    items.push({ id: 'computers', labelKey: 'nav.computers', iconName: 'monitor' });
  }
  return items;
}

const AVATAR_KEY = /^avatar\/[A-Za-z0-9_-]{1,128}$/;

/**
 * The avatar image is a server-minted key. Reject anything that could escape
 * the key shape before it is interpolated into a CSS `url()`.
 */
export function bottomNavAvatarKey(avatarKey?: string | null): string | null {
  return avatarKey && AVATAR_KEY.test(avatarKey) ? avatarKey : null;
}

/** First grapheme, upper-cased; the text fallback for a missing avatar. */
export function bottomNavInitial(name?: string | null): string {
  return Array.from(name || '?')[0]?.toUpperCase() ?? '?';
}
