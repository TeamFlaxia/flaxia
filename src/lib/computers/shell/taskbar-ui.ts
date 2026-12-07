// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers: the taskbar's pure helpers, kept out of Taskbar.svelte so
// they can be unit-tested (tests/computers-taskbar.test.ts).

import type { TaskbarEntry } from './window-model.ts';

/** A running dot: the pressed window's, another running window's, a minimized one's. */
export type TaskbarDot = 'active' | 'running' | 'minimized';

/** A window tile's dot: filled when active, dim when minimized. */
export function dotFor(item: Pick<TaskbarEntry, 'active' | 'minimized'>): TaskbarDot {
  if (item.minimized) return 'minimized';
  return item.active ? 'active' : 'running';
}

/** A tile's hover label: its title, and that it is minimized. */
export function labelFor(item: Pick<TaskbarEntry, 'title' | 'minimized'>): string {
  return item.minimized ? `${item.title} (minimized)` : item.title;
}

/**
 * The next item of a menu, wrapping at both ends: -1 (none focused) goes to
 * the first with delta 1, the last with delta -1.
 */
export function nextMenuIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  // None focused: the first going down, the last going up (-1 is not an index to step from).
  if (current < 0) return delta >= 0 ? 0 : count - 1;
  return (((current + delta) % count) + count) % count;
}

/** A pointer at the taskbar's bottom edge shows it after this long (a mouse); a touch or pen at once. */
export const REVEAL_DELAY = 120;
/** It hides this long after a mouse leaves it; after a touch or pen, later. */
export const HIDE_DELAY = 350;
export const HIDE_DELAY_TOUCH = 2500;

/** How long to wait before revealing the taskbar for this pointer type. */
export function revealDelay(pointerType: string): number {
  return pointerType === 'mouse' ? REVEAL_DELAY : 0;
}

/** How long to wait before hiding the taskbar after this pointer type leaves it. */
export function hideDelay(pointerType: string): number {
  return pointerType === 'mouse' ? HIDE_DELAY : HIDE_DELAY_TOUCH;
}

export interface TrayInput {
  booting: boolean;
  bootError?: boolean;
  /** The audio device's state (`waiting` before it starts). */
  soundState?: string;
  soundPlaying: boolean;
}

export interface TrayState {
  /** Show the boot indicator: while booting, and while an error lasts. */
  boot: boolean;
  /** The speaker is disabled unless sound can be enabled. */
  speakerDisabled: boolean;
  /** The speaker shows its waves while sound plays. */
  speakerWaves: boolean;
}

export function trayState(input: TrayInput): TrayState {
  return {
    boot: input.booting || input.bootError === true,
    speakerDisabled: input.soundState !== 'waiting',
    speakerWaves: input.soundPlaying,
  };
}
