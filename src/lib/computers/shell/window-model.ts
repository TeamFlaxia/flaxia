// Flaxia Computers: the taskbar's model.
//
// unkernel's Dock lists every window of its desktop (the page's own and the
// guest's Wayland windows) as one tile each, in the order they opened, with a
// running dot and the focused one pressed (web/src/components/Dock.tsx). This
// is the same list for Flaxia's XP taskbar: the page windows first (they are
// the pinned apps), then the guest's windows, each entry carrying what the
// button shows.

/** A window the page owns (terminal, display, logs, settings, about). */
export interface PageWindowInfo {
  id: string;
  title: string;
  icon: string;
  open: boolean;
  minimized: boolean;
  focused: boolean;
}

/** A window of the guest's Wayland desktop (wland's WindowEntry, narrowed). */
export interface GuestWindowInfo {
  key: string;
  title: string;
  appId: string;
  focused: boolean;
  minimized: boolean;
}

export interface TaskbarEntry {
  /** `page:<id>` or `guest:<key>`. */
  id: string;
  title: string;
  icon: string;
  /** It has the focus and is not minimized: the pressed button. */
  active: boolean;
  minimized: boolean;
  kind: 'page' | 'guest';
  /** The wland key for a guest window. */
  guestKey?: string;
}

export interface TaskbarModelOptions {
  /** The icon for a guest window (its app id, then its title). */
  guestIcon?: (appId: string, title: string) => string;
  /** The title for a guest window (defaults to its own). */
  guestTitle?: (appId: string, title: string) => string;
  /** The icon for a page window without one of its own. */
  pageIcon?: (id: string) => string;
}

const DEFAULT_GUEST_ICON = (appId: string): string => {
  if (/firefox|chrom|browser/.test(appId)) return 'explore';
  if (/term|console|opencode|shell|htop|top|vim|nvim|tmux|mc$/.test(appId)) return 'terminal';
  if (/game|minecraft/.test(appId)) return 'game';
  return 'desktop';
};

/**
 * The taskbar's buttons: the open page windows (in `pages`' order), then the
 * guest's windows (in wland's order, which is the order they opened).
 */
export function taskbarEntries(
  pages: readonly PageWindowInfo[],
  guests: readonly GuestWindowInfo[],
  opts: TaskbarModelOptions = {},
): TaskbarEntry[] {
  const guestIcon = opts.guestIcon ?? DEFAULT_GUEST_ICON;
  const guestTitle = opts.guestTitle ?? ((_appId, title) => title);
  const pageIcon = opts.pageIcon ?? ((id) => id);
  const out: TaskbarEntry[] = [];
  for (const page of pages) {
    if (!page.open) continue;
    out.push({
      id: `page:${page.id}`,
      title: page.title,
      icon: page.icon || pageIcon(page.id),
      active: page.focused && !page.minimized,
      minimized: page.minimized,
      kind: 'page',
    });
  }
  for (const guest of guests) {
    out.push({
      id: `guest:${guest.key}`,
      title: guestTitle(guest.appId, guest.title) || guest.appId || 'untitled',
      icon: guestIcon(guest.appId, guest.title),
      active: guest.focused && !guest.minimized,
      minimized: guest.minimized,
      kind: 'guest',
      guestKey: guest.key,
    });
  }
  return out;
}
