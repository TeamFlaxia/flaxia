// Flaxia Computers: tiling guest Wayland windows from the page.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WindowEntry } from 'wland/client';
import {
  EDGE_BOTTOM,
  EDGE_LEFT,
  EDGE_RIGHT,
  EDGE_TOP,
  type GuestEngine,
  GuestTiler,
  parseWindowKey,
} from '../src/lib/computers/shell/guest-wm.ts';
import { tileRect } from '../src/lib/computers/shell/snap.ts';

interface Call {
  method: string;
  args: unknown[];
}

function fakeEngine(): { engine: GuestEngine; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    engine: {
      setTiled: (...args) => {
        calls.push({ method: 'setTiled', args });
        return 1;
      },
      requestResize: (...args) => {
        calls.push({ method: 'requestResize', args });
        return 2;
      },
    },
  };
}

function fakeEntry(key: string, state: { maximized?: boolean } = {}): { entry: WindowEntry; actions: string[] } {
  const actions: string[] = [];
  const entry = {
    key,
    title: 'Firefox',
    appId: 'firefox-esr',
    decorated: false,
    focused: false,
    maximized: state.maximized ?? false,
    fullscreen: false,
    minimized: false,
    raise: () => actions.push('raise'),
    minimize: () => actions.push('minimize'),
    restore: () => actions.push('restore'),
    setMaximized: (on: boolean) => {
      actions.push(`setMaximized:${on}`);
      entry.maximized = on;
    },
    setFullscreen: () => actions.push('setFullscreen'),
    close: () => actions.push('close'),
    setVisible: () => actions.push('setVisible'),
  } as unknown as WindowEntry & { maximized: boolean };
  return { entry, actions };
}

describe('Flaxia Computers guest window tiling', () => {
  it('parses wland window keys', () => {
    assert.deepEqual(parseWindowKey('c12s3'), { conn: 12, surface: 3 });
    assert.deepEqual(parseWindowKey('c0s1'), { conn: 0, surface: 1 });
    for (const bad of ['', 'c1', 's1', 'c1s2x', 'c-1s2', 'c1s2.5']) assert.equal(parseWindowKey(bad), null);
  });

  it('maps each snap zone to the edges it touches', () => {
    assert.equal(EDGE_TOP, 1);
    assert.equal(EDGE_BOTTOM, 2);
    assert.equal(EDGE_LEFT, 4);
    assert.equal(EDGE_RIGHT, 8);
  });

  it('tiles a window to a half and restores its own size', () => {
    const { engine, calls } = fakeEngine();
    const area = { w: 1000, h: 600 };
    const tiler = new GuestTiler(engine, () => area);
    const { entry } = fakeEntry('c1s2');

    assert.equal(tiler.toggle({ entry, size: { w: 640, h: 480 } }, 'left'), 'tiled');
    const left = tileRect('left', area);
    assert.deepEqual(calls[0], {
      method: 'setTiled',
      args: [1, 2, EDGE_LEFT | EDGE_TOP | EDGE_BOTTOM, left.w, left.h],
    });
    assert.equal(tiler.zoneOf('c1s2'), 'left');

    // The same zone again restores: untiled, then its own size back.
    assert.equal(tiler.toggle({ entry, size: { w: 640, h: 480 } }, 'left'), 'restored');
    assert.deepEqual(calls[1], { method: 'setTiled', args: [1, 2, 0] });
    assert.deepEqual(calls[2], { method: 'requestResize', args: [1, 2, 640, 480] });
    assert.equal(tiler.zoneOf('c1s2'), null);
  });

  it('keeps the first pre-tile size when moving between zones', () => {
    const { engine, calls } = fakeEngine();
    const tiler = new GuestTiler(engine, () => ({ w: 800, h: 600 }));
    const { entry } = fakeEntry('c3s4');

    tiler.toggle({ entry, size: { w: 500, h: 400 } }, 'left');
    tiler.toggle({ entry, size: { w: 392, h: 584 } }, 'right');
    const right = tileRect('right', { w: 800, h: 600 });
    assert.deepEqual(calls[1], {
      method: 'setTiled',
      args: [3, 4, EDGE_RIGHT | EDGE_TOP | EDGE_BOTTOM, right.w, right.h],
    });

    tiler.restore({ entry, size: null });
    assert.deepEqual(calls.at(-1), { method: 'requestResize', args: [3, 4, 500, 400] });
  });

  it('maximizes and unmaximizes through the entry', () => {
    const { engine, calls } = fakeEngine();
    const tiler = new GuestTiler(engine, () => ({ w: 900, h: 700 }));
    const { entry, actions } = fakeEntry('c2s5');

    assert.equal(tiler.toggle({ entry, size: { w: 600, h: 500 } }, 'max'), 'tiled');
    assert.deepEqual(actions, ['setMaximized:true']);
    assert.equal(calls.length, 0);

    tiler.restore({ entry, size: null });
    assert.deepEqual(actions, ['setMaximized:true', 'setMaximized:false']);
    assert.deepEqual(calls[0], { method: 'setTiled', args: [2, 5, 0] });
    assert.deepEqual(calls[1], { method: 'requestResize', args: [2, 5, 600, 500] });
  });

  it('does nothing for an unknown key or an empty workspace', () => {
    const { engine, calls } = fakeEngine();
    let area = { w: 0, h: 0 };
    const tiler = new GuestTiler(engine, () => area);
    const { entry } = fakeEntry('not-a-key');
    assert.equal(tiler.toggle({ entry, size: null }, 'left'), 'failed');
    const { entry: valid } = fakeEntry('c1s1');
    assert.equal(tiler.toggle({ entry: valid, size: null }, 'left'), 'failed');
    area = { w: 800, h: 600 };
    assert.equal(tiler.toggle({ entry: valid, size: null }, 'left'), 'tiled');
    tiler.forget('c1s1');
    assert.equal(tiler.zoneOf('c1s1'), null);
    assert.equal(calls.length, 1);
  });
});
