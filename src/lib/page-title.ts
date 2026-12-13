// Document title per route. The SPA owns one <title> in the root layout; the
// static index.html title would otherwise stay "Flaxia" on every page.
import { t } from './i18n.ts';

const TITLES: Array<[RegExp, () => string]> = [
  [/^\/$|^\/home\/?$/, () => ''],
  [/^\/explore/, () => t('nav.explore')],
  [/^\/search/, () => t('page_title.search')],
  [/^\/arcade/, () => t('nav.arcade')],
  [/^\/thread\//, () => t('thread.title')],
  [/^\/notifications/, () => t('nav.notifications')],
  [/^\/bookmarks/, () => t('nav.bookmarks')],
  [/^\/settings/, () => t('nav.settings')],
  [/^\/mail/, () => t('mail.title')],
  [/^\/maps/, () => t('nav.maps')],
  [/^\/translate/, () => t('nav.translate')],
  [/^\/docs/, () => t('docs.title')],
  [/^\/aboutus/, () => t('aboutus.title')],
  [/^\/about/, () => t('legal.about_title')],
  [/^\/terms/, () => t('legal.terms_title')],
  [/^\/privacy/, () => t('legal.privacy_title')],
  [/^\/child-safety/, () => t('legal.child_safety_title')],
  [/^\/download/, () => t('app_download.title')],
  [/^\/computers/, () => t('page_title.computers')],
  [/^\/admin/, () => t('page_title.admin')],
  [/^\/billing\//, () => t('page_title.billing')],
  [/^\/login/, () => t('nav.login')],
  [/^\/register/, () => t('nav.register')],
];

function profileLabel(pathname: string): string | null {
  const match = pathname.match(/^\/(?:profile|users)\/([^/]+)/);
  if (!match?.[1]) return null;
  try {
    return `${t('nav.profile')} · @${decodeURIComponent(match[1])}`;
  } catch {
    return t('nav.profile');
  }
}

export function pageTitle(pathname: string): string {
  const profile = profileLabel(pathname);
  if (profile) return `Flaxia - ${profile}`;
  for (const [pattern, label] of TITLES) {
    if (!pattern.test(pathname)) continue;
    const text = label();
    return text ? `Flaxia - ${text}` : 'Flaxia';
  }
  return 'Flaxia';
}
