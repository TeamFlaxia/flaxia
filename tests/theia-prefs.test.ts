// Theia client prefs: the active credential id and the auto-load toggle.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  getTheiaActiveCredentialId,
  getTheiaAutoLoadEnabled,
  setTheiaActiveCredentialId,
  setTheiaAutoLoadEnabled,
  THEIA_ACTIVE_CREDENTIAL_EVENT,
  THEIA_ACTIVE_CREDENTIAL_KEY,
  THEIA_AUTO_LOAD_EVENT,
  THEIA_AUTO_LOAD_KEY,
} from '../src/lib/theia/prefs.ts';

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

function installWindow(events: CustomEvent[]): void {
  (globalThis as { window?: { dispatchEvent: (event: CustomEvent) => boolean } }).window = {
    dispatchEvent: (event) => {
      events.push(event);
      return true;
    },
  };
}

function clearGlobals(): void {
  delete (globalThis as { localStorage?: Storage }).localStorage;
  delete (globalThis as { window?: unknown }).window;
}

describe('theia prefs', () => {
  afterEach(clearGlobals);

  it('defaults to no active credential and auto-load enabled without storage', () => {
    assert.equal(getTheiaActiveCredentialId(), null);
    assert.equal(getTheiaAutoLoadEnabled(), true);
  });

  it('round-trips the active credential id and removes it on null', () => {
    const storage = installStorage();
    setTheiaActiveCredentialId('cred-1');
    assert.equal(getTheiaActiveCredentialId(), 'cred-1');
    assert.equal(storage.getItem(THEIA_ACTIVE_CREDENTIAL_KEY), 'cred-1');
    setTheiaActiveCredentialId(null);
    assert.equal(getTheiaActiveCredentialId(), null);
    assert.equal(storage.getItem(THEIA_ACTIVE_CREDENTIAL_KEY), null);
  });

  it('only disables auto-load for the stored "false" value', () => {
    const storage = installStorage();
    storage.setItem(THEIA_AUTO_LOAD_KEY, 'false');
    assert.equal(getTheiaAutoLoadEnabled(), false);
    storage.setItem(THEIA_AUTO_LOAD_KEY, 'true');
    assert.equal(getTheiaAutoLoadEnabled(), true);
    storage.setItem(THEIA_AUTO_LOAD_KEY, '0');
    assert.equal(getTheiaAutoLoadEnabled(), true);
  });

  it('round-trips the auto-load toggle', () => {
    installStorage();
    setTheiaAutoLoadEnabled(false);
    assert.equal(getTheiaAutoLoadEnabled(), false);
    setTheiaAutoLoadEnabled(true);
    assert.equal(getTheiaAutoLoadEnabled(), true);
  });

  it('announces credential and auto-load changes on window', () => {
    installStorage();
    const events: CustomEvent[] = [];
    installWindow(events);

    setTheiaActiveCredentialId('cred-2');
    setTheiaActiveCredentialId(null);
    setTheiaAutoLoadEnabled(false);

    assert.equal(events.length, 3);
    assert.equal(events[0].type, THEIA_ACTIVE_CREDENTIAL_EVENT);
    assert.equal(events[0].detail, 'cred-2');
    assert.equal(events[1].type, THEIA_ACTIVE_CREDENTIAL_EVENT);
    assert.equal(events[1].detail, null);
    assert.equal(events[2].type, THEIA_AUTO_LOAD_EVENT);
    assert.equal(events[2].detail, false);
  });

  it('stays safe when storage throws', () => {
    const failing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    installStorage(failing);
    const events: CustomEvent[] = [];
    installWindow(events);

    assert.equal(getTheiaActiveCredentialId(), null);
    assert.equal(getTheiaAutoLoadEnabled(), true);
    assert.doesNotThrow(() => setTheiaActiveCredentialId('cred-3'));
    assert.doesNotThrow(() => setTheiaActiveCredentialId(null));
    assert.doesNotThrow(() => setTheiaAutoLoadEnabled(false));
    assert.equal(events.length, 3);
  });
});
