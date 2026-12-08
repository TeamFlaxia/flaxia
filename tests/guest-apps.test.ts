// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDesktopFile } from '../src/lib/computers/apps/desktop-file.ts';
import { appOf, groupsFromApps } from '../src/lib/computers/apps/guest-apps.ts';
import type { TerminalApp } from '../src/lib/computers/apps/types.ts';

/** A parsed desktop entry; its id is its file's basename. */
const entry = (id: string, body: string) => {
  const e = parseDesktopFile(`[Desktop Entry]\n${body}\n`, `/usr/share/applications/${id}.desktop`);
  assert.ok(e);
  return e;
};

/** The launcher app of a desktop file with these Categories. */
const app = (id: string, categories: string, name = id) =>
  appOf(entry(id, `Name=${name}\nExec=${id}\nCategories=${categories}`));

test('guest app: the entry as a launcher app', () => {
  const a = appOf(
    entry(
      'firefox-esr',
      `Name=Firefox ESR
Comment=Mozilla's web browser
Exec=firefox-esr %u
StartupWMClass=firefox
Terminal=false`,
    ),
  );
  assert.equal(a.id, 'firefox-esr');
  assert.equal(a.title, 'Firefox ESR');
  assert.equal(a.desc, "Mozilla's web browser");
  assert.deepEqual(a.commands, ['firefox-esr']);
  assert.deepEqual(a.packages, { debian: [] });
  assert.equal(a.terminal, undefined);
  assert.deepEqual(a.waylandIds, ['firefox']);
  assert.equal(a.icon, undefined);
});

test('guest app: Terminal=true opens its own window, optionals default', () => {
  const a = appOf(entry('htop', 'Name=htop\nExec=htop\nTerminal=true'));
  assert.equal(a.terminal, 'window');
  assert.equal(a.desc, '');
  assert.equal(a.waylandIds, undefined);
});

test('guest groups: bucket by Category, in folder order', () => {
  const apps = [
    app('term', 'Utility;TerminalEmulator;'),
    app('web', 'WebBrowser;Network;'),
    app('paint', 'Graphics;'),
    app('mystery', 'X-Mystery;'),
    app('tuxkart', 'Game;'),
    app('editor', 'Development;'),
    app('player', 'AudioVideo;Video;'),
    app('writer', 'Office;'),
  ];
  const groups = groupsFromApps(apps);
  assert.deepEqual(
    groups.map((g) => [g.id, g.title]),
    [
      ['net', 'Internet'],
      ['dev', 'Development'],
      ['game', 'Games'],
      ['media', 'Media'],
      ['graphics', 'Graphics'],
      ['office', 'Office'],
      ['tools', 'Tools'],
      ['other', 'Other'],
    ],
  );
  assert.deepEqual(
    groups.map((g) => g.apps.map((a) => a.id)),
    [['web'], ['editor'], ['tuxkart'], ['player'], ['paint'], ['writer'], ['term'], ['mystery']],
  );
});

test('guest groups: the first known Category wins', () => {
  assert.deepEqual(
    groupsFromApps([app('a', 'Utility;Network;')]).map((g) => g.id),
    ['tools'],
  );
  assert.deepEqual(
    groupsFromApps([app('b', 'Network;Utility;')]).map((g) => g.id),
    ['net'],
  );
});

test('guest groups: empty folders are dropped', () => {
  assert.deepEqual(
    groupsFromApps([app('tuxkart', 'Game;')]).map((g) => g.id),
    ['game'],
  );
  assert.deepEqual(groupsFromApps([]), []);
});

test('guest groups: an app without Categories is Other', () => {
  const plain: TerminalApp = { id: 'plain', title: 'Plain', desc: '', commands: ['plain'] };
  const groups = groupsFromApps([plain]);
  assert.deepEqual(
    groups.map((g) => g.id),
    ['other'],
  );
  assert.equal(groups[0]?.apps[0]?.group, 'other');
});
