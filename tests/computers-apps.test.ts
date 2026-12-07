import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APPS, appById, DEFAULT_PINS, GROUPS, groupById } from '../src/lib/computers/apps/index.ts';
import { isPageApp } from '../src/lib/computers/apps/types.ts';

/** The order the launcher shows the groups in. */
const GROUP_ORDER = [
  'system',
  'agents',
  'tools',
  'runtimes',
  'servers',
  'linux',
  'browsers',
  'desktop',
  'games',
  'media',
  'gl',
];

describe('Computers app registry', () => {
  it('lists the groups in order', () => {
    assert.deepEqual(
      GROUPS.map((g) => g.id),
      GROUP_ORDER,
    );
  });

  it('gives every app an id, a title, a desc and its group', () => {
    for (const group of GROUPS) {
      assert.ok(group.apps.length > 0, `group ${group.id} has apps`);
      assert.equal(groupById(group.id), group);
      for (const app of group.apps) {
        assert.ok(app.id.trim().length > 0, 'an app id is not empty');
        assert.ok(app.title.trim().length > 0, `${app.id} has a title`);
        assert.ok(app.desc.trim().length > 0, `${app.id} has a desc`);
        assert.equal(app.group, group.id, `${app.id} is listed in ${group.id}`);
      }
    }
  });

  it('has no duplicate app ids', () => {
    const ids = APPS.map((a) => a.id);
    assert.equal(new Set(ids).size, ids.length, 'app ids are unique');
  });

  it('registers at least 80 apps', () => {
    assert.ok(APPS.length >= 80, `${APPS.length} apps`);
  });

  it('resolves the default pins', () => {
    for (const id of DEFAULT_PINS) assert.ok(appById(id), `default pin ${id} resolves`);
  });

  it('knows firefox as a Wayland terminal app', () => {
    const firefox = appById('firefox');
    assert.ok(firefox, 'firefox is registered');
    // kind is optional: a terminal app is the default.
    assert.equal(firefox.kind ?? 'terminal', 'terminal');
    assert.equal(firefox.needs?.wayland, true);
    assert.equal(isPageApp(firefox), false);
  });

  it('gives every terminal app non-empty command strings', () => {
    for (const app of APPS) {
      if (isPageApp(app)) continue;
      const commands = app.commands;
      assert.ok(Array.isArray(commands) && commands.length > 0, `${app.id} has commands`);
      for (const command of commands) {
        assert.equal(typeof command, 'string', `${app.id}: every command is a string`);
        assert.ok(command.trim().length > 0, `${app.id}: a command is empty`);
      }
    }
  });
});
