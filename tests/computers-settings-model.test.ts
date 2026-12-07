// Flaxia Computers: the Settings model and the formatters its UI uses.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fmtBytes, fmtUptime } from '../src/lib/computers/shell/format.ts';
import {
  defaultSettingsFacts,
  nextSection,
  SETTINGS_SECTIONS,
  sectionAt,
} from '../src/lib/computers/shell/settings-model.ts';

const IDS = ['machine', 'storage', 'network', 'display', 'desktop', 'keys', 'session', 'about'] as const;

describe('Flaxia Computers Settings model', () => {
  it('lists the eight sections in order', () => {
    assert.deepEqual(
      SETTINGS_SECTIONS.map((s) => s.id),
      [...IDS],
    );
  });

  it('gives every section a unique icon, a title and a description', () => {
    const icons = SETTINGS_SECTIONS.map((s) => s.icon);
    assert.equal(new Set(icons).size, icons.length);
    for (const s of SETTINGS_SECTIONS) {
      assert.ok(s.title.length > 0, `${s.id} has a title`);
      assert.ok(s.desc.length > 0, `${s.id} has a description`);
    }
  });

  it('defaults facts to an idle, empty machine', () => {
    const facts = defaultSettingsFacts();
    assert.equal(facts.phase, 'idle');
    assert.equal(facts.message, '');
    assert.equal(facts.cpus, 0);
    assert.equal(facts.memoryMiB, 0);
    assert.equal(facts.diskName, '');
    assert.equal(facts.diskBytes, 0);
    assert.deepEqual(facts.display, { width: 0, height: 0, mode: null });
    assert.deepEqual(facts.audio, { playing: false });
    assert.deepEqual(facts.wispServers, []);
    assert.deepEqual(facts.netRoutes, {});
    assert.deepEqual(facts.support, { ok: false, problems: [], jspi: false, crossOriginIsolated: false });
    assert.deepEqual(facts.storage, {});
    assert.equal(facts.uptimeMs, 0);
  });

  it('returns fresh default objects each call', () => {
    const first = defaultSettingsFacts();
    first.support.problems.push('no JSPI');
    first.netRoutes['example.test'] = 'https://example.test';
    assert.deepEqual(defaultSettingsFacts().support.problems, []);
    assert.deepEqual(defaultSettingsFacts().netRoutes, {});
  });

  it('returns sections by index, wrapping both ways', () => {
    assert.equal(sectionAt(0).id, 'machine');
    assert.equal(sectionAt(7).id, 'about');
    assert.equal(sectionAt(8).id, 'machine');
    assert.equal(sectionAt(-1).id, 'about');
    assert.equal(sectionAt(-8).id, 'machine');
    assert.equal(sectionAt(15.9).id, 'about');
  });

  it('moves through the rail with the arrows, wrapping, and stops at Home/End', () => {
    assert.equal(nextSection('machine', 'ArrowDown'), 'storage');
    assert.equal(nextSection('about', 'ArrowDown'), 'machine');
    assert.equal(nextSection('machine', 'ArrowUp'), 'about');
    assert.equal(nextSection('keys', 'Home'), 'machine');
    assert.equal(nextSection('keys', 'End'), 'about');
    assert.equal(nextSection('about', 'Home'), 'machine');
    assert.equal(nextSection('machine', 'End'), 'about');
  });

  it('formats bytes as the Settings app shows them', () => {
    assert.equal(fmtBytes(0), '0 B');
    assert.equal(fmtBytes(1536), '2 KiB');
    assert.equal(fmtBytes(4040000), '3.9 MiB');
    assert.equal(fmtBytes(4 * 1024 ** 3), '4.0 GiB');
    assert.equal(fmtBytes(128 * 1024 ** 3), '128 GiB');
  });

  it('formats uptime as the Session section shows it', () => {
    assert.equal(fmtUptime(0), '0 s');
    assert.equal(fmtUptime(65), '1 m 05 s');
    assert.equal(fmtUptime(3661), '1 h 01 m');
    assert.equal(fmtUptime(90061), '1 d 1 h');
  });
});
