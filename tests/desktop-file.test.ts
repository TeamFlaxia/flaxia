// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>

import assert from 'node:assert/strict';
import test from 'node:test';
import { FILE_SEP, parseDesktopFile, parseDesktopFiles, splitExec } from '../src/lib/computers/apps/desktop-file.ts';

const file = (body: string) => `[Desktop Entry]\n${body}\n`;

test("desktop file: the launcher's fields", () => {
  const e = parseDesktopFile(
    file(`Type=Application
Name=Firefox ESR
Comment=Mozilla's web browser
Exec=firefox-esr %u
Icon=firefox-esr
Terminal=false
StartupWMClass=firefox
Categories=Network;WebBrowser;`),
    '/usr/share/applications/firefox-esr.desktop',
  );
  assert.deepEqual(e, {
    id: 'firefox-esr',
    path: '/usr/share/applications/firefox-esr.desktop',
    name: 'Firefox ESR',
    comment: "Mozilla's web browser",
    exec: 'firefox-esr',
    argv: ['firefox-esr'],
    icon: 'firefox-esr',
    terminal: false,
    startupWMClass: 'firefox',
    categories: ['Network', 'WebBrowser'],
  });
});

test('desktop file: Terminal=true, no optionals', () => {
  const e = parseDesktopFile(file('Name=htop\nExec=htop\nTerminal=true'), '/usr/share/applications/htop.desktop');
  assert.equal(e?.terminal, true);
  assert.deepEqual(e?.argv, ['htop']);
  assert.equal(e?.icon, undefined);
  assert.deepEqual(e?.categories, []);
});

test('desktop file: not an application, hidden or no name', () => {
  assert.equal(parseDesktopFile(file('Type=Link\nName=x\nExec=y'), '/a/x.desktop'), null);
  assert.equal(parseDesktopFile(file('Name=x\nExec=y\nNoDisplay=true'), '/a/x.desktop'), null);
  assert.equal(parseDesktopFile(file('Name=x\nExec=y\nHidden=true'), '/a/x.desktop'), null);
  assert.equal(parseDesktopFile(file('Exec=y'), '/a/x.desktop'), null);
  assert.equal(parseDesktopFile('[Other Group]\nName=x\nExec=y', '/a/x.desktop'), null);
});

test('desktop file: Exec field codes', () => {
  const e = parseDesktopFile(file('Name=My App\nExec=myapp --name %c %k %f %F %u %U %i 100%% --x=%%'), '/a/my.desktop');
  assert.equal(e?.exec, 'myapp --name My App /a/my.desktop 100% --x=%');
  assert.deepEqual(e?.argv, ['myapp', '--name', 'My', 'App', '/a/my.desktop', '100%', '--x=%']);
});

test('desktop file: escapes and spaces around the key', () => {
  const e = parseDesktopFile(file('Name = Tab\\there\nComment=a\\sb\\nc\nExec=echo\\\\hi'), '/a/x.desktop');
  assert.equal(e?.name, 'Tab\there');
  assert.equal(e?.comment, 'a b\nc');
  assert.equal(e?.exec, 'echo\\hi');
});

test('desktop file: comments, blank lines and the first key win', () => {
  const e = parseDesktopFile(
    `# leading comment

[Desktop Entry]
Name=First
Name=Second
Exec=run
`,
    '/a/x.desktop',
  );
  assert.equal(e?.name, 'First');
});

test("desktop files: a stream in the guest's order, one entry per id", () => {
  const stream = [
    `${FILE_SEP}/usr/share/applications/a.desktop\n${file('Name=A\nExec=a')}`,
    `${FILE_SEP}/usr/local/share/applications/b.desktop\n${file('Name=B\nExec=b')}`,
    `${FILE_SEP}/usr/share/applications/a.desktop\n${file('Name=A again\nExec=a2')}`,
    `${FILE_SEP}/usr/share/applications/broken.desktop\nnot a desktop file`,
  ].join('');
  const apps = parseDesktopFiles(stream);
  assert.deepEqual(
    apps.map((a) => [a.id, a.name]),
    [
      ['a', 'A'],
      ['b', 'B'],
    ],
  );
});

test('desktop file: splitExec keeps quotes and escapes', () => {
  assert.deepEqual(splitExec(`sh -c 'echo "a b"' x\\ y "q\\"z"`), ['sh', '-c', 'echo "a b"', 'x y', 'q"z']);
  assert.deepEqual(splitExec(''), []);
  assert.deepEqual(splitExec('  a   b  '), ['a', 'b']);
});
