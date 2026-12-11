// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Flaxia Computers: what a boot's data disk starts from.
//
// - The desktop disk (COMPUTERS_DESKTOP_DISK_PATH, served from R2 in two
//   parts): a prebuilt kwdata image with Firefox, its GL stack and OpenCode.
//   It is downloaded when the account has no disk of this version yet, and
//   when the saved disk is not the desktop one (never fully seeded, recreated
//   from the bundled disk, or seeded from an older template). A marker in
//   localStorage records the template and the disk uid that seeded it, so an
//   empty disk does not stay empty forever.
// - Disks of retired versions (COMPUTERS_RETIRED_DISK_VERSIONS) are cleared:
//   nobody keeps them, and the space goes back to the browser.
// - Any failure (offline, R2 without the object) falls back to the SDK's
//   bundled empty template, so the PC still boots and installs apps on
//   demand. The fallback is reported to the caller and shown in the UI.
import type { DataDiskSpec, KernelHandle } from 'unkernel/web';
import {
  COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS,
  COMPUTERS_DESKTOP_DISK_PATH,
  COMPUTERS_DESKTOP_DISK_TEMPLATE,
  COMPUTERS_DISK_BYTES,
  COMPUTERS_DISK_VERSION,
  COMPUTERS_RETIRED_DISK_VERSIONS,
  computersDiskName,
} from './config.ts';
import {
  type DesktopDiskMarker,
  desktopDiskMarkerKey,
  parseDesktopDiskMarker,
  planDesktopDisk,
  serializeDesktopDiskMarker,
} from './desktop-disk-plan.ts';

type WebModule = typeof import('unkernel/web');

/** createKernel() options without the disks: createKernelWithDisk() owns them. */
export type BootKernelOptions = Omit<NonNullable<Parameters<WebModule['createKernel']>[0]>, 'disks'>;

/** The localStorage subset used for markers. */
export interface MarkerStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface BootDisk {
  /** The account's data disk store name. */
  name: string;
  /** The template for a new disk, or 'bundled' for the SDK's empty one. */
  template: Uint8Array | 'bundled';
  /** The desktop template this disk is meant to hold. */
  desktopTemplate: string;
  /** This boot expects the desktop apps on the disk (existing disk kept or template downloaded). */
  expectsDesktop: boolean;
  /** A user-facing explanation when the desktop disk could not be used. */
  notice?: string;
}

export interface KernelBoot {
  vm: KernelHandle;
  /**
   * Set when the desktop template failed and the PC started from the bundled
   * disk (or memory only): the marker is cleared and the UI says why.
   */
  fallback?: string;
}

/** localStorage where the page can use it; a private window or refusal is no marker. */
function markerStorage(): MarkerStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readMarker(storage: MarkerStorage | null, key: string): DesktopDiskMarker | null {
  if (!storage) return null;
  try {
    return parseDesktopDiskMarker(storage.getItem(key));
  } catch {
    return null;
  }
}

function writeMarker(storage: MarkerStorage | null, key: string, marker: DesktopDiskMarker): void {
  if (!storage) return;
  try {
    storage.setItem(key, serializeDesktopDiskMarker(marker));
  } catch {
    // Quota or a refusing store: the next boot adopts the disk by its blocks.
  }
}

function clearMarker(storage: MarkerStorage | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to clear then.
  }
}

/** The data disk's name and template for this boot (see the top of this file). */
export async function bootDisk(
  mod: WebModule,
  accountId: string,
  onProgress: (message: string) => void,
  log: (line: string) => void,
): Promise<BootDisk> {
  const name = computersDiskName(accountId);
  const key = desktopDiskMarkerKey(name);
  const storage = markerStorage();
  try {
    for (const version of COMPUTERS_RETIRED_DISK_VERSIONS) {
      const old = await mod.dataDiskInfo({ name, version, backend: 'idb' });
      if (old.exists) await mod.resetDataDisk({ name, version, backend: 'idb' });
    }
    const disk = await mod.dataDiskInfo({ name, version: COMPUTERS_DISK_VERSION, backend: 'idb' });
    const plan = planDesktopDisk(
      disk,
      readMarker(storage, key),
      COMPUTERS_DESKTOP_DISK_TEMPLATE,
      COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS,
    );
    if (plan.action === 'keep') {
      log(`Desktop apps disk: ${plan.reason}; keeping it.`);
      return { name, template: 'bundled', desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE, expectsDesktop: true };
    }
    if (plan.action === 'adopt') {
      if (disk.uid) writeMarker(storage, key, { uid: disk.uid, template: COMPUTERS_DESKTOP_DISK_TEMPLATE });
      log(`Desktop apps disk: ${plan.reason}; keeping it.`);
      return { name, template: 'bundled', desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE, expectsDesktop: true };
    }
    log(`Desktop apps disk: ${plan.reason}; downloading the desktop disk.`);
    onProgress('Downloading the desktop apps disk…');
    const response = await fetch(COMPUTERS_DESKTOP_DISK_PATH);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const template = new Uint8Array(await response.arrayBuffer());
    // Only clear the old disk once the replacement is in hand: a failed
    // download keeps the user's disk.
    if (disk.exists) await mod.resetDataDisk({ name, version: COMPUTERS_DISK_VERSION, backend: 'idb' });
    return { name, template, desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE, expectsDesktop: true };
  } catch (error) {
    const reason = (error as Error)?.message ?? String(error);
    log(`Desktop apps disk: ${reason}; starting from the bundled disk.`);
    return {
      name,
      template: 'bundled',
      desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE,
      expectsDesktop: false,
      notice: `The desktop apps disk is unavailable (${reason}). Firefox and OpenCode install on first use.`,
    };
  }
}

/**
 * Start the kernel with this account's one data disk. A disk that cannot be
 * opened must not keep the PC from booting: clear it and retry from the empty
 * template, then retry with the disk optional (memory only, no persistence).
 */
export async function createKernelWithDisk(
  mod: WebModule,
  options: BootKernelOptions,
  name: string,
  template: Uint8Array | 'bundled',
  log: (line: string) => void,
): Promise<KernelBoot> {
  const disk = (from: Uint8Array | 'bundled', optional = false): DataDiskSpec => ({
    kind: 'data',
    template: from,
    name,
    version: COMPUTERS_DISK_VERSION,
    backend: 'idb',
    size: COMPUTERS_DISK_BYTES,
    optional,
  });
  try {
    return { vm: await mod.createKernel({ ...options, disks: [disk(template)] }) };
  } catch (error) {
    if (template === 'bundled') throw error;
    const reason = (error as Error)?.message ?? String(error);
    log(`The desktop data disk failed (${reason}); clearing it and starting from the bundled one.`);
    await mod.resetDataDisk({ name, version: COMPUTERS_DISK_VERSION, backend: 'idb' }).catch(() => {});
    try {
      return {
        vm: await mod.createKernel({ ...options, disks: [disk('bundled')] }),
        fallback: `The desktop data disk failed (${reason}); it was cleared and the PC started without the desktop apps.`,
      };
    } catch (error2) {
      const reason2 = (error2 as Error)?.message ?? String(error2);
      log(`The data disk failed again (${reason2}); starting without persistence.`);
      return {
        vm: await mod.createKernel({ ...options, disks: [disk('bundled', true)] }),
        fallback: `The data disk failed again (${reason2}); the PC started without persistence.`,
      };
    }
  }
}

/**
 * Record what actually seeded the disk after the kernel started. A fallback
 * clears the marker, so the next boot replaces the bundled disk instead of
 * keeping it; a successful boot from a desktop template (or a kept desktop
 * disk) writes the marker with the store's uid. Returns a user-facing note
 * when the disk did not end up seeded.
 */
export async function confirmDesktopDisk(
  mod: WebModule,
  boot: BootDisk,
  fallback: string | undefined,
  log: (line: string) => void,
): Promise<string | undefined> {
  const key = desktopDiskMarkerKey(boot.name);
  const storage = markerStorage();
  if (fallback) {
    clearMarker(storage, key);
    return undefined;
  }
  if (!boot.expectsDesktop) return undefined;
  try {
    const info = await mod.dataDiskInfo({ name: boot.name, version: COMPUTERS_DISK_VERSION, backend: 'idb' });
    if (info.complete && info.uid) {
      writeMarker(storage, key, { uid: info.uid, template: boot.desktopTemplate });
      return undefined;
    }
    clearMarker(storage, key);
    log('Desktop apps disk: the saved disk is not complete; the next boot tries the desktop disk again.');
    return 'The desktop apps disk could not be saved in this browser. The PC will retry on the next boot.';
  } catch (error) {
    const reason = (error as Error)?.message ?? String(error);
    log(`Desktop apps disk: could not record the seed (${reason}).`);
    return `The desktop apps disk could not be checked (${reason}). The PC will retry on the next boot.`;
  }
}
