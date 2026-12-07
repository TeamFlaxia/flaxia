// Geometry for the in-page XP windows: clamped inside the desktop stage.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampWindowRect,
  initialXpWindowState,
  moveWindowRect,
  resizeWindowRect,
  toggleMaximized,
  withWindowRect,
  XP_WINDOW_MIN,
} from '../src/lib/computers/xp-window-layout.ts';

const BOUNDS = { width: 1000, height: 700 };

describe('clampWindowRect', () => {
  it('keeps a fitting window where it is', () => {
    assert.deepEqual(clampWindowRect({ left: 10, top: 20, width: 300, height: 200 }, BOUNDS), {
      left: 10,
      top: 20,
      width: 300,
      height: 200,
    });
  });

  it('pulls a window back inside the stage', () => {
    assert.deepEqual(clampWindowRect({ left: -50, top: -5, width: 300, height: 200 }, BOUNDS), {
      left: 0,
      top: 0,
      width: 300,
      height: 200,
    });
    assert.deepEqual(clampWindowRect({ left: 900, top: 600, width: 300, height: 200 }, BOUNDS), {
      left: 700,
      top: 500,
      width: 300,
      height: 200,
    });
  });

  it('shrinks a window larger than the stage', () => {
    assert.deepEqual(clampWindowRect({ left: 10, top: 10, width: 2000, height: 2000 }, BOUNDS), {
      left: 0,
      top: 0,
      width: 1000,
      height: 700,
    });
  });

  it('never grows past a stage smaller than the minimum', () => {
    assert.deepEqual(clampWindowRect({ left: 0, top: 0, width: 400, height: 300 }, { width: 120, height: 90 }), {
      left: 0,
      top: 0,
      width: 120,
      height: 90,
    });
  });

  it('enforces the minimum size', () => {
    assert.deepEqual(clampWindowRect({ left: 0, top: 0, width: 40, height: 40 }, BOUNDS), {
      left: 0,
      top: 0,
      ...XP_WINDOW_MIN,
    });
  });
});

describe('moveWindowRect', () => {
  it('moves by the pointer delta', () => {
    assert.deepEqual(moveWindowRect({ left: 100, top: 100, width: 300, height: 200 }, 40, -30, BOUNDS), {
      left: 140,
      top: 70,
      width: 300,
      height: 200,
    });
  });

  it('stops at the stage edges instead of leaving the desktop', () => {
    assert.deepEqual(moveWindowRect({ left: 100, top: 100, width: 300, height: 200 }, -500, -500, BOUNDS), {
      left: 0,
      top: 0,
      width: 300,
      height: 200,
    });
    assert.deepEqual(moveWindowRect({ left: 100, top: 100, width: 300, height: 200 }, 5000, 5000, BOUNDS), {
      left: 700,
      top: 500,
      width: 300,
      height: 200,
    });
  });
});

describe('resizeWindowRect', () => {
  it('grows and shrinks from the corner', () => {
    assert.deepEqual(resizeWindowRect({ left: 100, top: 100, width: 400, height: 300 }, 50, 40, BOUNDS), {
      left: 100,
      top: 100,
      width: 450,
      height: 340,
    });
    assert.deepEqual(resizeWindowRect({ left: 100, top: 100, width: 400, height: 300 }, -50, -40, BOUNDS), {
      left: 100,
      top: 100,
      width: 350,
      height: 260,
    });
  });

  it('stops at the stage edge', () => {
    assert.deepEqual(resizeWindowRect({ left: 100, top: 100, width: 300, height: 200 }, 5000, 5000, BOUNDS), {
      left: 100,
      top: 100,
      width: 900,
      height: 600,
    });
  });

  it('keeps the minimum size', () => {
    assert.deepEqual(resizeWindowRect({ left: 100, top: 100, width: 300, height: 200 }, -500, -500, BOUNDS), {
      left: 100,
      top: 100,
      ...XP_WINDOW_MIN,
    });
  });
});

describe('toggleMaximized', () => {
  it('fills the stage and restores the floating rect', () => {
    const state = initialXpWindowState({ left: 50, top: 60, width: 400, height: 300 });
    const maximized = toggleMaximized(state, BOUNDS);
    assert.deepEqual(maximized.rect, { left: 0, top: 0, width: 1000, height: 700 });
    assert.equal(maximized.maximized, true);
    const restored = toggleMaximized(maximized, BOUNDS);
    assert.deepEqual(restored.rect, state.rect);
    assert.equal(restored.maximized, false);
  });
});

describe('withWindowRect', () => {
  it('un-maximizes when the user drags a maximized window', () => {
    const maximized = toggleMaximized(initialXpWindowState({ left: 50, top: 60, width: 400, height: 300 }), BOUNDS);
    const dragged = withWindowRect(maximized, { left: 80, top: 90, width: 400, height: 300 });
    assert.deepEqual(dragged.rect, { left: 80, top: 90, width: 400, height: 300 });
    assert.equal(dragged.maximized, false);
  });
});
