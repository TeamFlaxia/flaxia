// Experimental feature master switch: off by default, persisted per device,
// and announced so feature code can react without a reload.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  EXPERIMENTAL_FEATURES_CHANGE_EVENT,
  getExperimentalFeaturesEnabled,
  setExperimentalFeaturesEnabled,
} from '../../src/lib/settings.ts';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function installStorage(storage: Storage = new MemoryStorage() as unknown as Storage): Storage {
  (globalThis as { localStorage?: Storage }).localStorage = storage;
  return storage;
}

function clearGlobals(): void {
  delete (globalThis as { localStorage?: Storage }).localStorage;
  delete (globalThis as { window?: unknown }).window;
}

describe('experimental features switch', () => {
  afterEach(clearGlobals);

  it('defaults to off without storage', () => {
    assert.equal(getExperimentalFeaturesEnabled(), false);
  });

  it('treats anything but "true" as off', () => {
    installStorage({ getItem: () => '1' } as unknown as Storage);
    assert.equal(getExperimentalFeaturesEnabled(), false);
  });

  it('round-trips the toggle', () => {
    installStorage();
    setExperimentalFeaturesEnabled(true);
    assert.equal(getExperimentalFeaturesEnabled(), true);
    setExperimentalFeaturesEnabled(false);
    assert.equal(getExperimentalFeaturesEnabled(), false);
  });

  it('announces changes on window', () => {
    installStorage();
    const events: CustomEvent[] = [];
    (globalThis as { window?: { dispatchEvent: (event: CustomEvent) => boolean } }).window = {
      dispatchEvent: (event) => {
        events.push(event);
        return true;
      },
    };

    setExperimentalFeaturesEnabled(true);

    assert.equal(events.length, 1);
    assert.equal(events[0].type, EXPERIMENTAL_FEATURES_CHANGE_EVENT);
    assert.equal(events[0].detail, true);
  });
});
