// Primary navigation model: guests get the public sections only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ACCOUNT_ONLY_NAV_IDS, navItemsFor, navToolItemsFor } from '../src/lib/nav-items.ts';

const ids = (signedIn: boolean, experimentalFeatures = false) =>
  navItemsFor(signedIn, { experimentalFeatures }).map((item) => item.id);

describe('navItemsFor', () => {
  it('starts every rail with home, explore and arcade', () => {
    assert.deepEqual(ids(false).slice(0, 3), ['home', 'explore', 'arcade']);
    assert.deepEqual(ids(true).slice(0, 3), ['home', 'explore', 'arcade']);
  });

  it('keeps account-only sections out of the guest rail', () => {
    const guest = ids(false);
    for (const accountOnly of ACCOUNT_ONLY_NAV_IDS) {
      assert.equal(guest.includes(accountOnly), false, `${accountOnly} leaked into the guest rail`);
    }
  });

  it('keeps retired federation views out of the left rail', () => {
    for (const signedIn of [false, true]) {
      for (const id of ids(signedIn)) assert.doesNotMatch(id, /federated|remote/);
    }
  });

  it('adds notifications and bookmarks once signed in', () => {
    assert.deepEqual(ids(true), ['home', 'explore', 'arcade', 'notifications', 'bookmarks']);
  });

  it('adds computers only for signed-in users who enabled experimental features', () => {
    assert.deepEqual(ids(true, true), ['home', 'explore', 'arcade', 'notifications', 'bookmarks', 'computers']);
    assert.equal(ids(true).includes('computers'), false);
    assert.equal(ids(false, true).includes('computers'), false);
  });

  it('never returns duplicate ids', () => {
    for (const signedIn of [false, true]) {
      const list = ids(signedIn);
      assert.equal(new Set(list).size, list.length);
    }
  });
});

describe('navToolItemsFor', () => {
  it('gives guests no tools', () => {
    assert.deepEqual(navToolItemsFor(false), []);
  });

  it('lists mail, translate and computers for signed-in users', () => {
    assert.deepEqual(
      navToolItemsFor(true).map((item) => item.id),
      ['mail', 'translate', 'computers'],
    );
  });

  it('labels every tool through the locale files', () => {
    for (const item of navToolItemsFor(true)) {
      assert.match(item.labelKey, /^nav\./);
      assert.ok(item.icon, `${item.id} needs an icon`);
    }
  });
});
