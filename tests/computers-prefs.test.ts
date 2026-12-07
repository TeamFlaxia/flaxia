// Flaxia Computers: the shell's saved preferences.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_PREFS, loadPrefs, PREFS_KEY, savePrefs } from '../src/lib/computers/shell/prefs.ts';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

describe('Flaxia Computers shell preferences', () => {
  it('uses the defaults without storage', () => {
    assert.deepEqual(loadPrefs(null), DEFAULT_PREFS);
    assert.deepEqual(loadPrefs(fakeStorage()), DEFAULT_PREFS);
  });

  it('reads saved values over the defaults', () => {
    const storage = fakeStorage({
      [PREFS_KEY]: JSON.stringify({ wallpaper: 'dusk', fontSize: 16, pins: ['terminal'] }),
    });
    const prefs = loadPrefs(storage);
    assert.equal(prefs.wallpaper, 'dusk');
    assert.equal(prefs.fontSize, 16);
    assert.deepEqual(prefs.pins, ['terminal']);
    assert.equal(prefs.taskbarAutoHide, DEFAULT_PREFS.taskbarAutoHide);
  });

  it('drops unknown or malformed values', () => {
    const storage = fakeStorage({
      [PREFS_KEY]: JSON.stringify({ wallpaper: 'nope', dim: 900, fontSize: 'big', pins: [1, 'terminal', ''] }),
    });
    const prefs = loadPrefs(storage);
    assert.equal(prefs.wallpaper, DEFAULT_PREFS.wallpaper);
    assert.equal(prefs.dim, 80);
    assert.equal(prefs.fontSize, DEFAULT_PREFS.fontSize);
    assert.deepEqual(prefs.pins, ['terminal']);
  });

  it('survives corrupt JSON', () => {
    assert.deepEqual(loadPrefs(fakeStorage({ [PREFS_KEY]: '{oops' })), DEFAULT_PREFS);
  });

  it('merges and clamps on save', () => {
    const storage = fakeStorage();
    const next = savePrefs({ dim: -5, animations: false }, storage);
    assert.equal(next.dim, 0);
    assert.equal(next.animations, false);
    assert.deepEqual(loadPrefs(storage), next);
    assert.ok(storage.data.has(PREFS_KEY));
  });

  it('keeps working when storage refuses', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const next = savePrefs({ wallpaper: 'azure' }, refusing);
    assert.equal(next.wallpaper, 'azure');
  });
});
