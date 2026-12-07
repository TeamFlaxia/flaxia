// Flaxia Computers: shell keyboard shortcuts (ported from unkernel's keys.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';
import type { ShellActions } from '../src/lib/computers/shell/keys.ts';
import {
  APPLE,
  COMMANDS,
  commandsFor,
  directKeys,
  installShortcuts,
  keyFor,
  PREFIX,
  prefixBindings,
  runKey,
  terminalKey,
} from '../src/lib/computers/shell/keys.ts';

function fakeActions() {
  const calls: string[] = [];
  const actions: ShellActions = {
    console: () => calls.push('console'),
    newTab: () => calls.push('new-tab'),
    newWindow: () => calls.push('new-window'),
    closeTab: () => calls.push('close-tab'),
    system: () => calls.push('system'),
    settings: () => calls.push('settings'),
    storage: () => calls.push('storage'),
    env: () => calls.push('env'),
    log: () => calls.push('log'),
    errors: () => calls.push('errors'),
    keys: () => calls.push('keys'),
    display: () => calls.push('display'),
    wayland: () => calls.push('wayland'),
    launcher: () => calls.push('launcher'),
    preview: () => calls.push('preview'),
    copyDiagnostics: () => calls.push('copy'),
    reboot: () => calls.push('reboot'),
    suspend: () => calls.push('suspend'),
    about: () => calls.push('about'),
    snapLeft: () => calls.push('snap-left'),
    snapRight: () => calls.push('snap-right'),
    snapUp: () => calls.push('snap-up'),
    snapDown: () => calls.push('snap-down'),
    selectTerminal: (n) => calls.push(`terminal:${n}`),
  };
  return { actions, calls };
}

function keydown(win: Window, init: Record<string, unknown>): KeyboardEvent {
  return new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent;
}

function setup() {
  const win = new Window();
  const { actions, calls } = fakeActions();
  const armed: boolean[] = [];
  const cleanup = installShortcuts(actions, {
    target: win as unknown as Window,
    onPrefix: (value) => armed.push(value),
  });
  return { win, actions, calls, armed, cleanup };
}

describe('Flaxia Computers shell keys', () => {
  it('uses the unkernel key model on a non-Apple platform', () => {
    assert.equal(APPLE, false);
    assert.equal(PREFIX, 'Ctrl-A');
    assert.equal(keyFor('launcher'), 'o');
    assert.equal(keyFor('console'), '0');
    assert.equal(terminalKey(0), '0');
    assert.equal(terminalKey(3), '3');
    assert.deepEqual(directKeys(COMMANDS.find((c) => c.id === 'launcher')!), ['Ctrl-Shift-O']);
  });

  it('keeps every command id, key, chord, label and brief from the source table', () => {
    const ids = COMMANDS.map((c) => c.id);
    assert.equal(ids.length, 23);
    assert.equal(new Set(ids).size, 23);
    const launcher = COMMANDS.find((c) => c.id === 'launcher')!;
    assert.deepEqual(launcher.keys, ['o']);
    assert.equal(launcher.chord, 'KeyO');
    assert.equal(launcher.meta, 'KeyK');
    assert.equal(launcher.label, 'Apps: the launcher (again closes it)');
    assert.equal(launcher.brief, 'apps');
    const keys = COMMANDS.find((c) => c.id === 'keys')!;
    assert.deepEqual(keys.keys, ['?']);
    assert.equal(keys.chord, 'Slash');
  });

  it('binds runs to the provided ShellActions', () => {
    const { actions, calls } = fakeActions();
    const launcher = commandsFor(actions).find((c) => c.id === 'launcher')!;
    launcher.run();
    assert.deepEqual(calls, ['launcher']);
    assert.throws(() => COMMANDS.find((c) => c.id === 'launcher')!.run(), /No ShellActions bound/);
  });

  it('arms the prefix with Ctrl-A and runs launcher on o', () => {
    const { win, calls, armed, cleanup } = setup();
    win.dispatchEvent(keydown(win, { key: 'a', code: 'KeyA', ctrlKey: true }));
    assert.deepEqual(armed, [true]);
    win.dispatchEvent(keydown(win, { key: 'o', code: 'KeyO' }));
    assert.deepEqual(calls, ['launcher']);
    assert.deepEqual(armed, [true, false]);
    cleanup();
  });

  it('disarms on a second Ctrl-A without running a command', () => {
    const { win, calls, armed, cleanup } = setup();
    win.dispatchEvent(keydown(win, { key: 'a', code: 'KeyA', ctrlKey: true }));
    win.dispatchEvent(keydown(win, { key: 'a', code: 'KeyA', ctrlKey: true }));
    assert.deepEqual(armed, [true, false]);
    // The second Ctrl-A is send-prefix (not swallowed), so o is plain text now.
    win.dispatchEvent(keydown(win, { key: 'o', code: 'KeyO' }));
    assert.deepEqual(calls, []);
    cleanup();
  });

  it('returns false from runKey for an unknown key and true for a bound one', () => {
    const { actions, calls } = fakeActions();
    assert.equal(runKey('q', actions), false);
    assert.deepEqual(calls, []);
    assert.equal(runKey('o', actions), true);
    assert.deepEqual(calls, ['launcher']);
    assert.equal(runKey('7', actions), true);
    assert.deepEqual(calls, ['launcher', 'terminal:7']);
  });

  it('binds digits 1-9 to terminals when no command takes them', () => {
    const bindings = prefixBindings();
    for (let n = 1; n <= 9; n++) {
      assert.ok(!COMMANDS.some((c) => c.keys.includes(String(n))));
      const binding = bindings.find((b) => b.key === String(n));
      assert.ok(binding);
      assert.equal(binding.group, 'term');
      assert.equal(binding.term, n);
    }
    const launcher = bindings.find((b) => b.key === 'o');
    assert.ok(launcher && launcher.cmd?.id === 'launcher' && launcher.alias === false);
  });

  it('dispatches the Ctrl-Shift chord without the prefix', () => {
    const { win, calls, armed, cleanup } = setup();
    win.dispatchEvent(keydown(win, { key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true }));
    assert.deepEqual(calls, ['launcher']);
    assert.deepEqual(armed, []);
    cleanup();
  });

  it('dispatches Ctrl-Shift digits to terminals', () => {
    const { win, calls, cleanup } = setup();
    win.dispatchEvent(keydown(win, { key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true }));
    assert.deepEqual(calls, ['terminal:1']);
    cleanup();
  });

  it('dispatches arrows after the prefix as snap commands', () => {
    const { win, calls, cleanup } = setup();
    win.dispatchEvent(keydown(win, { key: 'a', code: 'KeyA', ctrlKey: true }));
    win.dispatchEvent(keydown(win, { key: 'ArrowLeft', code: 'ArrowLeft' }));
    assert.deepEqual(calls, ['snap-left']);
    cleanup();
  });

  it('removes the listener on cleanup', () => {
    const { win, calls, armed, cleanup } = setup();
    cleanup();
    win.dispatchEvent(keydown(win, { key: 'a', code: 'KeyA', ctrlKey: true }));
    win.dispatchEvent(keydown(win, { key: 'o', code: 'KeyO' }));
    win.dispatchEvent(keydown(win, { key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true }));
    assert.deepEqual(calls, []);
    assert.deepEqual(armed, []);
  });
});
