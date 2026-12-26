// Single registry of live keyboard shortcuts.
//
// The shortcut sheet and the RightPanel search hint both read from here so
// the UI can never advertise a binding that has no handler (the previous
// state: the command palette was removed but ⌘K/N/T were still shown as
// live). Add a row only together with the handler that implements it.

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

/** Human-readable hint for the search shortcut (⌘K / Ctrl-K). */
export function commandShortcutLabel(): string {
  return isApplePlatform() ? '⌘K' : 'Ctrl K';
}

export interface ShortcutRow {
  keys: string;
  /** Locale key resolved by the caller. */
  labelKey: string;
}

/** Bindings that currently have live handlers, in sheet order. */
export function liveShortcutRows(): ShortcutRow[] {
  return [
    { keys: commandShortcutLabel(), labelKey: 'shortcuts.search' },
    { keys: 'Alt+1/2/3', labelKey: 'shortcuts.feed' },
  ];
}
