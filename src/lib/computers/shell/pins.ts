// SPDX-License-Identifier: AGPL-3.0-only
// Ported from unkernel's web/src/pins.ts (MIT, Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
// Flaxia Computers: what is kept in the taskbar (the Dock), over prefs.ts's
// ShellPrefs.pins: an ordered list of app ids, changed from the launcher's
// tile menu (Keep in Dock, Remove from Dock) and the taskbar.
//
// - Stored in the one prefs object (prefs.ts, localStorage
//   `flaxia.computers.prefs`). Without a stored list the pins are the app
//   registry's DEFAULT_PINS; a stored list, even an empty one, is kept as it is.
//   Another tab's change follows through the storage event.
// - Callers deal in app ids. Entries the registry no longer has (or a hidden
//   app) stay in the stored list (one that comes back is kept again) but are
//   not shown: pins() lists only what can be pinned, and movePin() orders
//   among those.
// - Svelte has no store here: onPinsChange() subscribes a callback. A
//   component keeps its own `$state`, initialized from pins(), and updates it
//   in the callback.
import { APPS, DEFAULT_PINS } from '../apps/index.ts';
import { PREFS_KEY, savePrefs } from './prefs.ts';

export { DEFAULT_PINS };

const BY_ID = new Map(APPS.map((app) => [app.id, app]));

/** An app may be kept in the Dock: one the registry lists and the launcher shows. */
function canPin(id: string): boolean {
  const app = BY_ID.get(id);
  return !!app && !app.hidden;
}

/** A stored list: non-empty strings, once each. */
function clean(list: readonly unknown[]): string[] {
  return [...new Set(list.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

/**
 * The stored list, or null when no pins were ever stored. prefs.ts gives its
 * own default for a fresh profile; the taskbar's is the registry's DEFAULT_PINS,
 * so an absent pins key (not an empty list) falls back to it.
 */
function stored(): string[] | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const pins = (value as { pins?: unknown }).pins;
    return Array.isArray(pins) ? clean(pins) : null;
  } catch {
    return null;
  }
}

/** The stored list (unknown ids included), read once and then kept in memory. */
let ids: string[] = stored() ?? [...DEFAULT_PINS];

/** The shown pins, in order. */
function shown(): string[] {
  return ids.filter(canPin);
}

type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;

/** A counter that changes whenever the pins do (read it from a $derived, with onPinsChange()). */
export function pinsVersion(): number {
  return version;
}

/** Call `listener` when the pins change here or in another tab; returns the unsubscribe. */
export function onPinsChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(): void {
  version++;
  for (const listener of listeners) listener();
}

/** The pins shown, in order (unknown ids are stored but not shown). */
export function pins(): string[] {
  return shown();
}

/** The stored key of an app's pin (app ids never hold a colon; a group pin would prefix its id). */
export function pinKey(id: string): string {
  return id;
}

/** Whether the app is among the shown pins. */
export function isPinned(id: string): boolean {
  return shown().includes(pinKey(id));
}

/** Keep an app in the Dock: at the end, or at index `at` among the shown pins. */
export function pinApp(id: string, at?: number): void {
  if (!canPin(id) || isPinned(id)) return;
  const next = shown();
  const index =
    at === undefined || !Number.isFinite(at) ? next.length : Math.max(0, Math.min(Math.trunc(at), next.length));
  next.splice(index, 0, id);
  save(merge(next));
}

/** Take an app out of the Dock. */
export function unpinApp(id: string): void {
  if (!ids.includes(id)) return;
  save(ids.filter((storedId) => storedId !== id));
}

/** Move a shown pin to index `to` (clamped). */
export function movePin(id: string, to: number): void {
  const next = shown();
  const from = next.indexOf(pinKey(id));
  if (from < 0) return;
  const index = Math.max(0, Math.min(Number.isFinite(to) ? Math.trunc(to) : from, next.length - 1));
  if (index === from) return;
  next.splice(from, 1);
  next.splice(index, 0, pinKey(id));
  save(merge(next));
}

/** The shown pins in their new order, then the stored entries that are not shown (kept for one that comes back). */
function merge(next: string[]): string[] {
  return [...next, ...ids.filter((id) => !next.includes(id) && !canPin(id))];
}

function save(next: string[]): void {
  ids = clean(next);
  savePrefs({ pins: ids });
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== PREFS_KEY && event.key !== null) return;
    ids = stored() ?? [...DEFAULT_PINS];
    emit();
  });
}
