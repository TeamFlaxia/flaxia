// Flaxia Computers: the taskbar's window list.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type GuestWindowInfo, type PageWindowInfo, taskbarEntries } from '../src/lib/computers/shell/window-model.ts';

const page = (id: string, over: Partial<PageWindowInfo> = {}): PageWindowInfo => ({
  id,
  title: id,
  icon: id,
  open: true,
  minimized: false,
  focused: false,
  ...over,
});
const guest = (key: string, over: Partial<GuestWindowInfo> = {}): GuestWindowInfo => ({
  key,
  title: 'window',
  appId: '',
  focused: false,
  minimized: false,
  ...over,
});

describe('Flaxia Computers taskbar entries', () => {
  it('lists open page windows then guest windows', () => {
    const entries = taskbarEntries(
      [page('terminal'), page('settings', { open: false }), page('display')],
      [guest('c1s1'), guest('c2s3')],
    );
    assert.deepEqual(
      entries.map((e) => e.id),
      ['page:terminal', 'page:display', 'guest:c1s1', 'guest:c2s3'],
    );
    assert.equal(entries[0].kind, 'page');
    assert.equal(entries[2].kind, 'guest');
    assert.equal(entries[2].guestKey, 'c1s1');
  });

  it('marks only the focused, unminimized window active', () => {
    const entries = taskbarEntries(
      [page('terminal', { focused: true }), page('logs', { focused: true, minimized: true })],
      [guest('c1s1', { focused: true }), guest('c1s2', { focused: false })],
    );
    assert.deepEqual(
      entries.map((e) => e.active),
      [true, false, true, false],
    );
    assert.equal(entries[1].minimized, true);
  });

  it('gives guest windows an icon and title through the options', () => {
    const entries = taskbarEntries([], [guest('c1s1', { appId: 'firefox-esr', title: 'Welcome' })], {
      guestIcon: (appId) => (appId === 'firefox-esr' ? 'explore' : 'terminal'),
      guestTitle: (appId, title) => `${appId}: ${title}`,
    });
    assert.equal(entries[0].icon, 'explore');
    assert.equal(entries[0].title, 'firefox-esr: Welcome');
  });

  it('falls back to a default icon and an untitled name', () => {
    const entries = taskbarEntries([], [guest('c1s1', { appId: '', title: '' })]);
    assert.equal(entries[0].title, 'untitled');
    assert.equal(entries[0].icon, 'desktop');
    assert.equal(taskbarEntries([], [guest('c1s2', { appId: 'firefox-esr' })])[0].icon, 'explore');
    assert.equal(taskbarEntries([], [guest('c1s3', { appId: 'htop' })])[0].icon, 'terminal');
  });

  it('uses a page icon fallback', () => {
    const entries = taskbarEntries([page('custom', { icon: '' })], [], { pageIcon: (id) => `icon-${id}` });
    assert.equal(entries[0].icon, 'icon-custom');
  });

  it('is empty with no windows', () => {
    assert.deepEqual(taskbarEntries([], []), []);
  });
});
