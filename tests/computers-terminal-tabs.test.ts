// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeTab, noTabs, openTab, selectTab } from '../src/lib/computers/shell/terminal-tabs.ts';

test('terminal tabs: open makes it active, with the command as its title', () => {
  const a = openTab(noTabs);
  assert.deepEqual(
    a.tabs.map((t) => [t.id, t.title, t.command]),
    [['t1', 'Terminal', undefined]],
  );
  assert.equal(a.active, 't1');
  const b = openTab(a, 'wland sh /home/user/run.sh');
  assert.deepEqual(
    b.tabs.map((t) => t.id),
    ['t1', 't2'],
  );
  assert.equal(b.tabs[1]!.title, 'wland');
  assert.equal(b.active, 't2');
  assert.equal(b.next, 3);
});

test('terminal tabs: select is 1-based and ignores a missing tab', () => {
  const s = openTab(openTab(noTabs), 'htop');
  const one = selectTab(s, 1);
  assert.equal(one.active, 't1');
  assert.equal(selectTab(one, 1), one); // the same state when it is active already
  assert.equal(selectTab(s, 9).active, 't2');
});

test('terminal tabs: close activates the one before, else the one after', () => {
  const s = openTab(openTab(openTab(noTabs, 'a')), 'b'); // t1 a, t2 b, t3 active
  const two = closeTab(s, 't3');
  assert.deepEqual(
    two.tabs.map((t) => t.id),
    ['t1', 't2'],
  );
  assert.equal(two.active, 't2');
  const one = closeTab(two, 't2');
  assert.equal(one.active, 't1');
  const none = closeTab(one, 't1');
  assert.deepEqual(none.tabs, []);
  assert.equal(none.active, null);
  // closing an inactive tab keeps the active one
  const s2 = openTab(openTab(noTabs, 'a'), 'b');
  assert.equal(closeTab(s2, 't1').active, 't2');
  // an unknown id is the same state
  assert.equal(closeTab(s2, 'nope'), s2);
});
