// Theia client prefs: the active credential id and the auto-load toggle.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  getTheiaActiveCredentialId,
  getTheiaActivePresetId,
  getTheiaAutoLoadEnabled,
  getTheiaSelectedModel,
  setTheiaActiveCredentialId,
  setTheiaActivePresetId,
  setTheiaAutoLoadEnabled,
  setTheiaSelectedModel,
  THEIA_ACTIVE_CREDENTIAL_EVENT,
  THEIA_ACTIVE_CREDENTIAL_KEY,
  THEIA_ACTIVE_PRESET_EVENT,
  THEIA_ACTIVE_PRESET_KEY,
  THEIA_AUTO_LOAD_EVENT,
  THEIA_AUTO_LOAD_KEY,
  THEIA_MODEL_SELECTION_EVENT,
  THEIA_MODEL_SELECTION_KEY,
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

  it('defaults to no active credential, no presets and model-selection unset, with auto-load enabled', () => {
    assert.equal(getTheiaActiveCredentialId(), null);
    assert.equal(getTheiaAutoLoadEnabled(), true);
    assert.equal(getTheiaSelectedModel('cred-1'), null);
    assert.equal(getTheiaActivePresetId(), null);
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

  it('round-trips the selected model per credential and clears emptied maps', () => {
    const storage = installStorage();
    setTheiaSelectedModel('cred-1', '  model-a  ');
    setTheiaSelectedModel('cred-2', 'model-b');
    assert.equal(getTheiaSelectedModel('cred-1'), 'model-a');
    assert.equal(getTheiaSelectedModel('cred-2'), 'model-b');
    assert.deepEqual(JSON.parse(storage.getItem(THEIA_MODEL_SELECTION_KEY) ?? '{}'), {
      'cred-1': 'model-a',
      'cred-2': 'model-b',
    });

    setTheiaSelectedModel('cred-1', null);
    assert.equal(getTheiaSelectedModel('cred-1'), null);
    assert.equal(getTheiaSelectedModel('cred-2'), 'model-b');
    setTheiaSelectedModel('cred-2', '   ');
    assert.equal(getTheiaSelectedModel('cred-2'), null);
    assert.equal(storage.getItem(THEIA_MODEL_SELECTION_KEY), null);

    storage.setItem(THEIA_MODEL_SELECTION_KEY, '{not json');
    assert.equal(getTheiaSelectedModel('cred-1'), null);
    storage.setItem(THEIA_MODEL_SELECTION_KEY, JSON.stringify({ a: 5, b: '  ', c: 'model-c', '': 'x' }));
    assert.equal(getTheiaSelectedModel('c'), 'model-c');
    assert.equal(getTheiaSelectedModel('a'), null);
  });

  it('round-trips the active preset id and clears it on null', () => {
    const storage = installStorage();
    setTheiaActivePresetId('custom-1');
    assert.equal(getTheiaActivePresetId(), 'custom-1');
    assert.equal(storage.getItem(THEIA_ACTIVE_PRESET_KEY), 'custom-1');
    setTheiaActivePresetId(null);
    assert.equal(getTheiaActivePresetId(), null);
    assert.equal(storage.getItem(THEIA_ACTIVE_PRESET_KEY), null);
    setTheiaActivePresetId('x'.repeat(80));
    assert.equal(getTheiaActivePresetId(), null);
  });

  it('announces model selection and preset changes on window', () => {
    installStorage();
    const events: CustomEvent[] = [];
    installWindow(events);

    setTheiaSelectedModel('cred-1', 'model-a');
    setTheiaSelectedModel('cred-1', null);
    setTheiaActivePresetId('plan');
    setTheiaActivePresetId(null);

    assert.equal(events.length, 4);
    assert.equal(events[0].type, THEIA_MODEL_SELECTION_EVENT);
    assert.deepEqual(events[0].detail, { credentialId: 'cred-1', model: 'model-a' });
    assert.equal(events[1].type, THEIA_MODEL_SELECTION_EVENT);
    assert.deepEqual(events[1].detail, { credentialId: 'cred-1', model: null });
    assert.equal(events[2].type, THEIA_ACTIVE_PRESET_EVENT);
    assert.equal(events[2].detail, 'plan');
    assert.equal(events[3].type, THEIA_ACTIVE_PRESET_EVENT);
    assert.equal(events[3].detail, null);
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
    assert.equal(getTheiaSelectedModel('cred-1'), null);
    assert.equal(getTheiaActivePresetId(), null);
    assert.doesNotThrow(() => setTheiaActiveCredentialId('cred-3'));
    assert.doesNotThrow(() => setTheiaActiveCredentialId(null));
    assert.doesNotThrow(() => setTheiaAutoLoadEnabled(false));
    assert.doesNotThrow(() => setTheiaSelectedModel('cred-3', 'model-a'));
    assert.doesNotThrow(() => setTheiaActivePresetId('plan'));
    assert.doesNotThrow(() => setTheiaActivePresetId(null));
    assert.equal(events.length, 6);
  });
});
