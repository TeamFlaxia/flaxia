// SPDX-License-Identifier: AGPL-3.0-only
// Flaxia Computers: the launcher's model (search, grid entries, navigation).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { App, Group } from '../src/lib/computers/apps/types.ts';
import {
  flatten,
  folderApps,
  type LauncherEntry,
  matches,
  nextIndex,
  optId,
} from '../src/lib/computers/shell/launcher-model.ts';

/** A minimal app; the launcher's model only reads id, title, desc, group and hidden. */
function app(id: string, extra: Partial<App> = {}): App {
  return { id, title: id, desc: '', group: 'tools', commands: [], ...extra } as unknown as App;
}

function group(id: string, apps: App[], inline = false): Group {
  return { id, title: id[0]!.toUpperCase() + id.slice(1), apps, inline };
}

/** The entries as ids: an app's id, or folder:<group id>. */
function entryIds(entries: LauncherEntry[]): string[] {
  return entries.map((entry) => (entry.kind === 'folder' ? `folder:${entry.group.id}` : entry.app.id));
}

/** The folder entry for a group, asserted to be there. */
function folderOf(entries: LauncherEntry[], id: string): Extract<LauncherEntry, { kind: 'folder' }> {
  const entry = entries.find(
    (candidate): candidate is Extract<LauncherEntry, { kind: 'folder' }> =>
      candidate.kind === 'folder' && candidate.group.id === id,
  );
  assert.ok(entry, `the ${id} folder is shown`);
  return entry;
}

describe('launcher search', () => {
  it('matches a title, an id, a description or a group, ignoring case and surrounding spaces', () => {
    const zed = app('zed', { title: 'Zed', desc: 'A fast editor', group: 'tools' });
    assert.equal(matches(zed, ''), true, 'an empty query matches all');
    assert.equal(matches(zed, 'ZED'), true, 'a title');
    assert.equal(matches(zed, '  zed '), true, 'an id, trimmed');
    assert.equal(matches(zed, 'fast'), true, 'a description');
    assert.equal(matches(zed, 'tools'), true, 'a group');
    assert.equal(matches(zed, 'vim'), false, 'nothing');
  });
});

describe('launcher grid entries', () => {
  it('shows inline apps first, then folders, in group order', () => {
    const terminal = app('terminal', { group: 'system' });
    const git = app('git');
    const zed = app('zed');
    const groups = [group('tools', [git, zed]), group('system', [terminal], true), group('empty', [])];
    const entries = flatten(groups);
    assert.deepEqual(
      entryIds(entries),
      ['terminal', 'folder:tools'],
      'inline apps come first, empty groups are left out',
    );
    assert.deepEqual(
      folderOf(entries, 'tools').apps.map((a) => a.id),
      ['git', 'zed'],
      'a folder keeps its apps in order',
    );
  });

  it('leaves out hidden apps', () => {
    const shown = app('shown');
    const hidden = app('hidden', { hidden: true });
    assert.deepEqual(entryIds(flatten([group('tools', [shown, hidden])])), ['folder:tools']);
    assert.deepEqual(
      folderOf(flatten([group('tools', [shown, hidden])]), 'tools').apps.map((a) => a.id),
      ['shown'],
    );
    assert.deepEqual(
      flatten([group('system', [hidden], true)]),
      [],
      'an inline group with only hidden apps shows nothing',
    );
  });

  it('filters inside folders too, and leaves out folders without a match', () => {
    const terminal = app('terminal', { title: 'Terminal', group: 'system' });
    const git = app('git', { title: 'Git' });
    const zed = app('zed', { title: 'Zed', desc: 'editor' });
    const groups = [group('system', [terminal], true), group('tools', [git, zed])];
    const entries = flatten(groups, 'edit');
    assert.deepEqual(entryIds(entries), ['folder:tools'], 'only the folder with a match');
    assert.deepEqual(
      folderOf(entries, 'tools').apps.map((a) => a.id),
      ['zed'],
      'the folder holds only the match',
    );
    assert.deepEqual(
      folderApps(groups[1]!, 'git').map((a) => a.id),
      ['git'],
      'folderApps filters one group',
    );
    assert.deepEqual(
      folderApps(groups[1]!, '').map((a) => a.id),
      ['git', 'zed'],
      'no query: all its apps',
    );
  });
});

describe('launcher keyboard navigation', () => {
  it('steps left and right, clamped at the ends', () => {
    assert.equal(nextIndex(0, 'ArrowLeft', 4, 10), 0, 'left at the start stays');
    assert.equal(nextIndex(3, 'ArrowRight', 4, 10), 4, 'right steps one');
    assert.equal(nextIndex(9, 'ArrowRight', 4, 10), 9, 'right at the end stays');
  });

  it('moves up and down by rows, to the nearest cell of a short last row', () => {
    assert.equal(nextIndex(3, 'ArrowDown', 4, 10), 7, 'down a row');
    assert.equal(nextIndex(7, 'ArrowDown', 4, 10), 9, 'down to the short row nearest');
    assert.equal(nextIndex(9, 'ArrowDown', 4, 10), 9, 'down in the last row stays');
    assert.equal(nextIndex(0, 'ArrowUp', 4, 10), 0, 'up in the first row stays');
    assert.equal(nextIndex(9, 'ArrowUp', 4, 10), 5, 'up a row');
  });

  it('stays put for an unknown key, an empty grid, or an index out of range', () => {
    assert.equal(nextIndex(2, 'Home', 4, 10), 2, 'an unknown key keeps the index');
    assert.equal(nextIndex(0, 'ArrowDown', 4, 0), 0, 'an empty grid');
    assert.equal(nextIndex(99, 'ArrowLeft', 4, 10), 8, 'an out-of-range index is clamped first');
  });
});

describe('launcher option ids', () => {
  it('names an app or a folder', () => {
    assert.equal(optId(app('git')), 'launcher-app-git');
    assert.equal(optId(group('tools', [])), 'launcher-folder-tools');
  });
});
