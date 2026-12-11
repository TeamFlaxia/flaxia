// Flaxia Computers: the desktop data disk's decision logic, without a browser.
//
// A data disk exists once its IndexedDB store has an identity, even when a
// seed was cut off (the SDK writes the identity, then the blocks and the
// "initialized" marker in one transaction). Treating "exists" as "has the
// desktop apps" is what left a PC without Firefox forever: one boot from the
// bundled empty disk was enough to keep it. A marker records which template
// (and which disk uid) last seeded the disk, so an empty or recreated disk is
// replaced instead of kept.

/** What the SDK's dataDiskInfo() says about the account's disk (the fields the decision needs). */
export interface DesktopDiskState {
  exists: boolean;
  /** Seeded: the blocks and the initialized marker committed together. */
  complete: boolean;
  /** The store's uid; a new one whenever the disk was created, seeded or cleared. */
  uid?: string;
  /** Non-zero blocks stored. A desktop-seeded disk keeps the template's (it never shrinks). */
  blocks?: number;
}

/** What localStorage remembers about the disk seed. */
export interface DesktopDiskMarker {
  /** The disk uid the marker belongs to. */
  uid: string;
  /** The template id that seeded it. */
  template: string;
}

export type DesktopDiskAction = 'keep' | 'adopt' | 'replace';

export interface DesktopDiskPlan {
  action: DesktopDiskAction;
  reason: string;
}

/**
 * What to do with the saved disk:
 * - keep: it was seeded from this template (or already adopted) and is intact;
 * - adopt: it has no marker but clearly holds the desktop apps (an existing
 *   user's disk from before markers), so mark it instead of destroying it;
 * - replace: it is missing, was never fully seeded, was recreated, or is too
 *   small to hold the desktop apps: clear it and seed the desktop template.
 */
export function planDesktopDisk(
  state: DesktopDiskState,
  marker: DesktopDiskMarker | null,
  template: string,
  adoptBlocks: number,
): DesktopDiskPlan {
  if (!state.exists) return { action: 'replace', reason: 'there is no data disk yet' };
  if (!state.complete) return { action: 'replace', reason: 'the saved disk was never fully seeded' };
  if (marker && state.uid && marker.uid === state.uid && marker.template === template) {
    return { action: 'keep', reason: 'the desktop apps are on this disk' };
  }
  if (marker && state.uid && marker.uid !== state.uid) {
    return { action: 'replace', reason: 'the disk was recreated since the desktop apps were seeded' };
  }
  if (marker && marker.template !== template) {
    return { action: 'replace', reason: 'a newer desktop disk is available' };
  }
  if ((state.blocks ?? 0) >= adoptBlocks) {
    return { action: 'adopt', reason: 'the disk already holds the desktop apps' };
  }
  return { action: 'replace', reason: 'the disk has no desktop apps' };
}

/** The localStorage key of a disk's marker (the disk name is account-scoped). */
export function desktopDiskMarkerKey(diskName: string): string {
  return `flaxia-computers:desktop-disk:${diskName}`;
}

/** Parse a stored marker; anything malformed counts as absent. */
export function parseDesktopDiskMarker(value: string | null | undefined): DesktopDiskMarker | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<DesktopDiskMarker> | null;
    if (typeof parsed?.uid === 'string' && parsed.uid && typeof parsed.template === 'string' && parsed.template) {
      return { uid: parsed.uid, template: parsed.template };
    }
  } catch {
    // A truncated or foreign value: no marker.
  }
  return null;
}

/** The marker as stored. */
export function serializeDesktopDiskMarker(marker: DesktopDiskMarker): string {
  return JSON.stringify({ uid: marker.uid, template: marker.template });
}
