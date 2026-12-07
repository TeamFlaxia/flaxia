// Flaxia Computers: the taskbar's pure helpers (src/lib/computers/shell/taskbar-ui.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dotFor,
  HIDE_DELAY,
  HIDE_DELAY_TOUCH,
  hideDelay,
  labelFor,
  nextMenuIndex,
  REVEAL_DELAY,
  revealDelay,
  trayState,
} from '../src/lib/computers/shell/taskbar-ui.ts';

describe('taskbar labels and dots', () => {
  it('labels a tile with its title, noting a minimized window', () => {
    assert.equal(labelFor({ title: 'Terminal', minimized: false }), 'Terminal');
    assert.equal(labelFor({ title: 'Terminal', minimized: true }), 'Terminal (minimized)');
  });

  it('fills the dot of the active window and dims a minimized one', () => {
    assert.equal(dotFor({ active: true, minimized: false }), 'active');
    assert.equal(dotFor({ active: false, minimized: false }), 'running');
    assert.equal(dotFor({ active: false, minimized: true }), 'minimized');
    // Minimized wins: a minimized window is not the pressed one.
    assert.equal(dotFor({ active: true, minimized: true }), 'minimized');
  });
});

describe('taskbar menu index', () => {
  it('wraps in both directions', () => {
    assert.equal(nextMenuIndex(0, 1, 3), 1);
    assert.equal(nextMenuIndex(2, 1, 3), 0);
    assert.equal(nextMenuIndex(0, -1, 3), 2);
    assert.equal(nextMenuIndex(1, -1, 3), 0);
  });

  it('enters the menu from no item', () => {
    assert.equal(nextMenuIndex(-1, 1, 3), 0);
    assert.equal(nextMenuIndex(-1, -1, 3), 2);
  });

  it('has no index in an empty menu', () => {
    assert.equal(nextMenuIndex(0, 1, 0), -1);
  });
});

describe('taskbar reveal delays', () => {
  it('waits for a mouse, reveals at once for touch and pen', () => {
    assert.equal(revealDelay('mouse'), REVEAL_DELAY);
    assert.equal(revealDelay('touch'), 0);
    assert.equal(revealDelay('pen'), 0);
  });

  it('hides sooner after a mouse than after a touch', () => {
    assert.equal(hideDelay('mouse'), HIDE_DELAY);
    assert.equal(hideDelay('touch'), HIDE_DELAY_TOUCH);
    assert.equal(hideDelay('pen'), HIDE_DELAY_TOUCH);
  });
});

describe('taskbar tray state', () => {
  it('shows the boot indicator while booting or on error', () => {
    assert.equal(trayState({ booting: true, soundPlaying: false }).boot, true);
    assert.equal(trayState({ booting: false, bootError: true, soundPlaying: false }).boot, true);
    assert.equal(trayState({ booting: false, soundPlaying: false }).boot, false);
  });

  it('enables the speaker only while sound waits, waving while it plays', () => {
    assert.equal(trayState({ booting: false, soundState: 'waiting', soundPlaying: false }).speakerDisabled, false);
    assert.equal(trayState({ booting: false, soundState: 'running', soundPlaying: true }).speakerDisabled, true);
    assert.equal(trayState({ booting: false, soundState: 'waiting', soundPlaying: true }).speakerWaves, true);
  });
});
