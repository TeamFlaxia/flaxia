// Flaxia Computers: the desktop's wallpapers (the shell's own, XP-flavoured).
//
// A port of unkernel's wallpaper picker idea (web/src/components/
// DesktopSettings.tsx), without the photo library: the XP desktop's CSS
// sky and hill, a few calm gradients, and a flat XP blue. Each is plain CSS,
// so no copyrighted wallpaper asset ships.

import type { WallpaperId } from './prefs.ts';

export interface Wallpaper {
  id: WallpaperId;
  title: string;
  /** The desktop background. */
  css: string;
}

export const WALLPAPERS: readonly Wallpaper[] = [
  {
    id: 'bliss',
    title: 'Bliss',
    css: [
      'radial-gradient(90% 60% at 78% 18%, #bfe3ff 0%, transparent 60%)',
      'linear-gradient(180deg, #2369b3 0%, #5aa5dc 52%, #77bd5b 52.5%, #2f7434 100%)',
    ].join(', '),
  },
  {
    id: 'azure',
    title: 'Azure',
    css: 'linear-gradient(160deg, #0b3a75 0%, #1768b8 45%, #63b1ea 100%)',
  },
  {
    id: 'dusk',
    title: 'Dusk',
    css: 'radial-gradient(120% 80% at 50% 0%, #31418f 0%, #141a33 55%, #07080f 100%)',
  },
  {
    id: 'solid',
    title: 'XP Blue',
    css: '#3a6ea5',
  },
];

const BY_ID = new Map(WALLPAPERS.map((w) => [w.id, w]));

/** A wallpaper's CSS, or the XP sky for an unknown id. */
export function wallpaperCss(id: WallpaperId): string {
  return (BY_ID.get(id) ?? WALLPAPERS[0]).css;
}

/** The wallpaper's readable title. */
export function wallpaperTitle(id: WallpaperId): string {
  return (BY_ID.get(id) ?? WALLPAPERS[0]).title;
}
