// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
// Keyboard shortcuts for the Flaxia Computers shell, ported from unkernel's
// web/src/keys.ts (MIT, Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
//
// The prefix is Ctrl-A as in GNU screen, then a key (COMMANDS). Ctrl-A twice
// sends one Ctrl-A on (readline's start of line, or a screen or tmux in the
// guest); in a text field of the page's with text in it, it is select all.
// On Apple devices the prefix is Cmd-J instead (twice only disarms it), so
// Ctrl-A always goes to the guest and to the page's fields, and Cmd-A is
// select all. Below, Ctrl-A stands for either prefix.
//
// Digits are terminals: Ctrl-A 0 or Ctrl-Shift-0 is the console, terminal 0;
// 1 to 9 (after Ctrl-A, and with Ctrl-Shift) are the other terminals.
// Ctrl-A o opens the app launcher, Ctrl-Shift-O everywhere, and Cmd-K on
// Apple devices. Ctrl-A and an arrow key snaps the focused window.
//
// The listener is on window in the capture phase, so the shortcuts work
// while a program holds the keyboard too.

/** macOS, iOS, iPadOS: Cmd shortcuts (Command.meta). */
const nav =
  typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userAgentData?: { platform?: string } });
export const APPLE = /mac|iphone|ipad|ipod|ios/i.test(
  nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '',
);
export const PREFIX = APPLE ? '⌘J' : 'Ctrl-A';
/** The prefix as the armed indicator shows it. */
export const PREFIX_SHORT = APPLE ? '⌘J' : '^A';
const isCtrlA = (e: KeyboardEvent) => e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyA';
/** By the letter typed (Dvorak's Cmd-H is on KeyJ), by the code on a layout without Latin letters. */
const isCmdJ = (e: KeyboardEvent) =>
  e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.shiftKey &&
  (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'j' : e.code === 'KeyJ');
const isPrefix = APPLE ? isCmdJ : isCtrlA;
export const CHORD = 'Ctrl-Shift';

/** A command's stable name: the chrome finds its key by it (keyFor()). */
export type CommandId =
  | 'console'
  | 'new-tab'
  | 'new-window'
  | 'close-tab'
  | 'system'
  | 'settings'
  | 'storage'
  | 'env'
  | 'log'
  | 'errors'
  | 'keys'
  | 'display'
  | 'wayland'
  | 'launcher'
  | 'preview'
  | 'copy'
  | 'reboot'
  | 'suspend'
  | 'about'
  | 'snap-left'
  | 'snap-right'
  | 'snap-up'
  | 'snap-down';

/**
 * What a command acts on, for the shortcuts HUD's tints: the terminals, the
 * windows (snap, bring to the front), the apps and the system's views, the
 * machine itself (suspend, reboot).
 */
export type CommandGroup = 'term' | 'window' | 'app' | 'machine';

export interface Command {
  id: CommandId;
  group: CommandGroup;
  /** After the prefix; the first is the one the chrome shows. */
  keys: string[];
  /** KeyboardEvent.code of the Ctrl-Shift chord, if it has one. */
  chord?: string;
  /** KeyboardEvent.code that runs it with Cmd alone on Apple devices (while the prefix is not armed). */
  meta?: string;
  label: string;
  /** Its word on its key in the shortcuts HUD while the prefix is armed (a short one: it is drawn on a key cap). */
  brief: string;
  /** Left off the HUD (none is, so far); its key still runs it. */
  hidden?: boolean;
  run: () => void;
}

/**
 * What the shell does for a command. The shell (windows, tabs, dialogs) is
 * not imported here: the caller passes it in, so this module stays testable
 * without a DOM or a running guest.
 */
export interface ShellActions {
  console(): void;
  newTab(): void;
  newWindow(): void;
  closeTab(): void;
  system(): void;
  settings(): void;
  storage(): void;
  env(): void;
  log(): void;
  errors(): void;
  keys(): void;
  display(): void;
  wayland(): void;
  launcher(): void;
  preview(): void;
  copyDiagnostics(): void;
  reboot(): void;
  suspend(): void;
  about(): void;
  snapLeft(): void;
  snapRight(): void;
  snapUp(): void;
  snapDown(): void;
  selectTerminal(n: number): void;
}

/** Run one command against the shell. */
function runAction(id: CommandId, actions: ShellActions): void {
  switch (id) {
    case 'console':
      actions.console();
      break;
    case 'new-tab':
      actions.newTab();
      break;
    case 'new-window':
      actions.newWindow();
      break;
    case 'close-tab':
      actions.closeTab();
      break;
    case 'system':
      actions.system();
      break;
    case 'settings':
      actions.settings();
      break;
    case 'storage':
      actions.storage();
      break;
    case 'env':
      actions.env();
      break;
    case 'log':
      actions.log();
      break;
    case 'errors':
      actions.errors();
      break;
    case 'keys':
      actions.keys();
      break;
    case 'display':
      actions.display();
      break;
    case 'wayland':
      actions.wayland();
      break;
    case 'launcher':
      actions.launcher();
      break;
    case 'preview':
      actions.preview();
      break;
    case 'copy':
      actions.copyDiagnostics();
      break;
    case 'reboot':
      actions.reboot();
      break;
    case 'suspend':
      actions.suspend();
      break;
    case 'about':
      actions.about();
      break;
    case 'snap-left':
      actions.snapLeft();
      break;
    case 'snap-right':
      actions.snapRight();
      break;
    case 'snap-up':
      actions.snapUp();
      break;
    case 'snap-down':
      actions.snapDown();
      break;
  }
}

/** The table without its runs: the runs need a shell (commandsFor()). */
type CommandSpec = Omit<Command, 'run'>;

/** After the prefix, and the chords; the same table as unkernel's keys.ts. */
const SPECS: CommandSpec[] = [
  {
    id: 'console',
    group: 'term',
    keys: ['0', 't'],
    chord: 'Digit0',
    label: 'Terminal 0: the console',
    brief: 'console',
  },
  {
    id: 'new-tab',
    group: 'term',
    keys: ['n', 'c'],
    label: 'New terminal tab (1 to 9: its own shell) in the current Terminal window',
    brief: 'new tab',
  },
  {
    id: 'new-window',
    group: 'term',
    keys: ['N'],
    label: 'New Terminal window, with a new terminal in it',
    brief: 'new window',
  },
  { id: 'close-tab', group: 'term', keys: ['x'], label: 'Close the current terminal tab (asks first)', brief: 'close' },
  { id: 'system', group: 'app', keys: ['s'], label: 'System: the state, the boot, the environment', brief: 'system' },
  {
    id: 'settings',
    group: 'app',
    keys: [','],
    label: 'Settings: the machine, distro, storage, network, display, session',
    brief: 'settings',
  },
  { id: 'storage', group: 'app', keys: ['g'], label: 'Settings, Storage: the data disk', brief: 'disk' },
  {
    id: 'env',
    group: 'app',
    keys: ['i'],
    label: 'System, Environment: browser, memory, storage, JIT',
    brief: 'memory',
  },
  { id: 'log', group: 'app', keys: ['l'], label: 'System, Kernel log', brief: 'log' },
  { id: 'errors', group: 'app', keys: ['e'], label: 'System, Errors', brief: 'errors' },
  { id: 'keys', group: 'app', keys: ['?'], chord: 'Slash', label: 'Settings, Keyboard: this list', brief: 'keys' },
  {
    id: 'display',
    group: 'window',
    keys: ['d'],
    label: 'The display: bring its window to the front, or minimize it',
    brief: 'display',
  },
  {
    id: 'wayland',
    group: 'window',
    keys: ['w'],
    label: "Switch between the Wayland apps' windows and the other windows",
    brief: 'wayland',
  },
  {
    id: 'launcher',
    group: 'app',
    keys: ['o'],
    chord: 'KeyO',
    meta: 'KeyK',
    label: 'Apps: the launcher (again closes it)',
    brief: 'apps',
  },
  {
    id: 'preview',
    group: 'app',
    keys: ['p'],
    label: 'Browser: a web server in the guest (the last port, or 8000; in front, minimizes it)',
    brief: 'browser',
  },
  { id: 'copy', group: 'app', keys: ['y'], label: 'Copy diagnostics', brief: 'copy' },
  { id: 'reboot', group: 'machine', keys: ['r'], label: 'Reboot (asks first)', brief: 'reboot' },
  {
    id: 'suspend',
    group: 'machine',
    keys: ['z'],
    label: 'Suspend: save the system in this browser and stop (Resume, or the next load, resumes it)',
    brief: 'suspend',
  },
  { id: 'about', group: 'app', keys: ['a'], label: 'About: credits and the build (in Settings)', brief: 'about' },
  {
    id: 'snap-left',
    group: 'window',
    keys: ['←'],
    label: 'Snap the window to the left half (from a right quarter, the left one)',
    brief: 'snap',
  },
  {
    id: 'snap-right',
    group: 'window',
    keys: ['→'],
    label: 'Snap the window to the right half (from a left quarter, the right one)',
    brief: 'snap',
  },
  {
    id: 'snap-up',
    group: 'window',
    keys: ['↑'],
    label: 'Maximize the window (a half: its top quarter; a bottom quarter: its half)',
    brief: 'snap',
  },
  {
    id: 'snap-down',
    group: 'window',
    keys: ['↓'],
    label: "Restore the window's own size (a half: its bottom quarter; a top quarter: its half)",
    brief: 'snap',
  },
];

function bind(actions: ShellActions): Command[] {
  return SPECS.map((spec) => ({
    ...spec,
    keys: [...spec.keys],
    run: () => runAction(spec.id, actions),
  }));
}

/**
 * The table's runs with no shell behind them: they throw. Use
 * commandsFor(actions) (or installShortcuts()) to run a command. The
 * metadata (ids, keys, labels) is still good for hints.
 */
const UNBOUND: ShellActions = new Proxy({} as ShellActions, {
  get(_target, prop) {
    return () => {
      throw new Error(`No ShellActions bound: use commandsFor(actions) instead of COMMANDS.run (${String(prop)})`);
    };
  },
});

export const COMMANDS: Command[] = bind(UNBOUND);

/** The command table with its runs bound to `actions`. */
export function commandsFor(actions: ShellActions): Command[] {
  return bind(actions);
}

/** The command with this id. */
export const command = (id: CommandId): Command => COMMANDS.find((c) => c.id === id)!;
/** A command's key after the prefix, as the chrome shows it (its first). */
export function keyFor(id: CommandId, actions?: ShellActions): string {
  const cmd = actions ? commandsFor(actions).find((c) => c.id === id) : command(id);
  return cmd!.keys[0]!;
}
/** Terminal n's key after the prefix: its digit (1 to 9 are dispatched apart from the table; 0 is the console's command). */
export const terminalKey = (n: number): string => (n === 0 ? keyFor('console') : String(n));
/** The command's keys without the prefix, as shown: Cmd and a key on Apple devices, the Ctrl-Shift chord. */
export const directKeys = (c: Command): string[] =>
  [APPLE && c.meta ? `⌘${codeLabel(c.meta)}` : '', c.chord ? `${CHORD}-${codeLabel(c.chord)}` : ''].filter(Boolean);

/**
 * A key bound after the prefix: a command's (`alias`: not its first key),
 * or a digit 1 to 9, terminal `term`.
 */
export type Binding =
  | { key: string; group: CommandGroup; cmd: Command; alias: boolean; term?: undefined }
  | { key: string; group: 'term'; term: number; cmd?: undefined; alias?: undefined };

/**
 * Every key bound after the prefix, as the dispatch reads them (runKey()):
 * the table's keys in its order (a key a command before it took is left
 * out, as the dispatch never reaches it), then the digits 1 to 9 that no
 * command takes. Hidden commands are left out, their keys still taken.
 */
export function prefixBindings(actions?: ShellActions): Binding[] {
  const table = actions ? commandsFor(actions) : COMMANDS;
  const out: Binding[] = [];
  const taken = new Set<string>();
  for (const c of table) {
    c.keys.forEach((key, i) => {
      if (taken.has(key)) return;
      taken.add(key);
      if (!c.hidden) out.push({ key, group: c.group, cmd: c, alias: i > 0 });
    });
  }
  for (let n = 1; n <= 9; n++) if (!taken.has(String(n))) out.push({ key: String(n), group: 'term', term: n });
  return out;
}

/**
 * Run what `key` does after the prefix (a COMMANDS key, as the table names
 * it: ← for ArrowLeft; a digit 1 to 9: that terminal); false when nothing
 * is bound to it. installShortcuts() disarms the prefix before calling it;
 * a click on a key of the shortcuts HUD comes here too.
 */
export function runKey(key: string, actions: ShellActions): boolean {
  const cmd = COMMANDS.find((c) => c.keys.includes(key));
  if (cmd) runAction(cmd.id, actions);
  else if (/^[1-9]$/.test(key)) actions.selectTerminal(Number(key));
  else return false;
  return true;
}

/** In the system apps' windows (Settings, System), without the prefix. */
export const DIALOG_KEYS: Array<[string, string]> = [
  ['↑ ↓  ← →', 'Previous, next section (on the section list)'],
  ['Home  End', 'First, last section'],
  ['Tab  ⇧Tab', 'Move between the list and the controls'],
  ['Esc', 'Close the window (focus goes back where it was)'],
];

/** The arrow keys as COMMANDS names them (KeyboardEvent.key to its arrow). */
const ARROW_KEYS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
/** A key code as the Keys tab shows it: KeyO is O, Digit0 is 0, Slash is /. */
export const codeLabel = (code: string) => (code === 'Slash' ? '/' : code.replace(/^(Key|Digit)/, ''));
const swallow = (e: KeyboardEvent) => {
  e.preventDefault();
  e.stopImmediatePropagation();
};
/** The page's text fields (a terminal's input is the guest's, not the page's). */
const FIELDS = 'input:not([type=checkbox], [type=radio], [type=range], [type=file]), textarea';
const TERMINALS = '#term, .term-pty, .wterm, [data-app="terminal"]';
/** A text field of the page's with text in it, where Ctrl-A is select all and not the prefix. */
function hasText(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return false;
  const field = el.closest<HTMLInputElement | HTMLTextAreaElement>(FIELDS);
  return !!field && field.value !== '' && !field.closest(TERMINALS);
}

export interface ShortcutOptions {
  /** Where the listener goes (default: window). Capture phase either way. */
  target?: Window;
  /** The prefix armed or disarmed (the Dock and top bar show each item's key while armed). */
  onPrefix?: (armed: boolean) => void;
}

/**
 * Listen for the shell's shortcuts on `opts.target` (window by default) in
 * the capture phase; returns the cleanup that removes the listener.
 *
 * Ctrl-A arms the prefix; the next key runs a command (or a digit selects a
 * terminal). A second Ctrl-A disarms it and is not swallowed: as in the
 * source, it is send-prefix, so a terminal still receives it. Ctrl-Shift
 * chords and, on Apple devices, Cmd chords run without the prefix. Ctrl-A
 * in a page text field with text in it is select-all, not the prefix.
 */
export function installShortcuts(actions: ShellActions, opts: ShortcutOptions = {}): () => void {
  const target = opts.target ?? (typeof window === 'undefined' ? undefined : window);
  if (!target) return () => {};
  let armed = false;
  const setPrefix = (next: boolean) => {
    if (armed === next) return;
    armed = next;
    opts.onPrefix?.(next);
  };

  function onKeyDown(e: KeyboardEvent) {
    if (armed) {
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      if (APPLE && isPrefix(e)) {
        // Cmd-J is never the guest's: it only disarms (a held one's repeats do nothing).
        swallow(e);
        if (!e.repeat) setPrefix(false);
        return;
      }
      setPrefix(false);
      if (isPrefix(e)) return; // send-prefix: this one goes through
      if (!(APPLE && (e.metaKey || isCtrlA(e)))) {
        // There a Cmd key (Cmd-A, Cmd-C) or Ctrl-A is no command key: handled below, as without the prefix.
        swallow(e);
        runKey(ARROW_KEYS[e.key] ?? e.key, actions);
        return;
      }
    }
    if (APPLE && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const cmd = COMMANDS.find((c) => c.meta === e.code);
      if (cmd) {
        swallow(e);
        if (!e.repeat) runAction(cmd.id, actions);
        return;
      }
    }
    if (isPrefix(e) && (APPLE || (!e.repeat && !hasText(e.target)))) {
      // Ctrl-A in a field with text is select all.
      swallow(e);
      if (!e.repeat) setPrefix(true);
      return;
    }
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      const cmd = COMMANDS.find((c) => c.chord === e.code);
      if (cmd) {
        swallow(e);
        if (!e.repeat) runAction(cmd.id, actions);
        return;
      }
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit) {
        swallow(e);
        if (!e.repeat) actions.selectTerminal(Number(digit[1]));
        return;
      }
    }
  }

  target.addEventListener('keydown', onKeyDown as EventListener, true);
  return () => target.removeEventListener('keydown', onKeyDown as EventListener, true);
}
