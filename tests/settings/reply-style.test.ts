// Reply style is no longer selectable: replies always render as the nested
// Twitter-style tree. Legacy stored preferences ('2ch') are migrated on read.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getReplyStyle, setReplyStyle } from '../../src/lib/settings.ts';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

function installStorage(storage: Storage = new MemoryStorage() as unknown as Storage): Storage {
  (globalThis as { localStorage?: Storage }).localStorage = storage;
  return storage;
}

function clearGlobals(): void {
  delete (globalThis as { localStorage?: Storage }).localStorage;
}

describe('reply style preference', () => {
  afterEach(clearGlobals);

  it('defaults to twitter-style tree replies without storage', () => {
    assert.equal(getReplyStyle(), 'twitter');
  });

  it('migrates a legacy 2ch preference to twitter on read', () => {
    const storage = installStorage();
    storage.setItem('flaxia_reply_style', '2ch');

    assert.equal(getReplyStyle(), 'twitter');
    assert.equal(storage.getItem('flaxia_reply_style'), 'twitter');
  });

  it('rewrites any other legacy stored value to twitter', () => {
    const storage = installStorage();
    storage.setItem('flaxia_reply_style', 'flat');

    assert.equal(getReplyStyle(), 'twitter');
    assert.equal(storage.getItem('flaxia_reply_style'), 'twitter');
  });

  it('keeps an already migrated twitter preference', () => {
    const storage = installStorage();
    storage.setItem('flaxia_reply_style', 'twitter');

    assert.equal(getReplyStyle(), 'twitter');
    assert.equal(storage.getItem('flaxia_reply_style'), 'twitter');
  });

  it('stores twitter when setReplyStyle is called', () => {
    const storage = installStorage();

    setReplyStyle();

    assert.equal(storage.getItem('flaxia_reply_style'), 'twitter');
    assert.equal(getReplyStyle(), 'twitter');
  });
});
