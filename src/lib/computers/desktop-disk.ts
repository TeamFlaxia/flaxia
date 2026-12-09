// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Flaxia Computers: what a boot's data disk starts from.
//
// - The desktop disk (COMPUTERS_DESKTOP_DISK_PATH, served from R2 in two
//   parts): a prebuilt kwdata image with Firefox, its GL stack and OpenCode.
//   It is downloaded only when the account has no disk of this version yet;
//   an existing disk is the user's and is never touched.
// - Disks of retired versions (COMPUTERS_RETIRED_DISK_VERSIONS) are cleared:
//   nobody keeps them, and the space goes back to the browser.
// - Any failure (offline, R2 without the object) falls back to the SDK's
//   bundled empty template, so the PC still boots and installs apps on
//   demand.
import type { DataDiskSpec, KernelHandle } from 'unkernel/web';
import {
  COMPUTERS_DESKTOP_DISK_PATH,
  COMPUTERS_DISK_BYTES,
  COMPUTERS_DISK_VERSION,
  COMPUTERS_RETIRED_DISK_VERSIONS,
  computersDiskName,
} from './config.ts';

type WebModule = typeof import('unkernel/web');

/** createKernel() options without the disks: createKernelWithDisk() owns them. */
export type BootKernelOptions = Omit<NonNullable<Parameters<WebModule['createKernel']>[0]>, 'disks'>;

export interface BootDisk {
  /** The account's data disk store name. */
  name: string;
  /** The template for a new disk, or 'bundled' for the SDK's empty one. */
  template: Uint8Array | 'bundled';
}

/** The data disk's name and template for this boot (see the top of this file). */
export async function bootDisk(
  mod: WebModule,
  accountId: string,
  onProgress: (message: string) => void,
  log: (line: string) => void,
): Promise<BootDisk> {
  const name = computersDiskName(accountId);
  try {
    for (const version of COMPUTERS_RETIRED_DISK_VERSIONS) {
      const old = await mod.dataDiskInfo({ name, version, backend: 'idb' });
      if (old.exists) await mod.resetDataDisk({ name, version, backend: 'idb' });
    }
    const disk = await mod.dataDiskInfo({ name, version: COMPUTERS_DISK_VERSION, backend: 'idb' });
    if (!disk.exists) {
      onProgress('Downloading the desktop apps disk…');
      const response = await fetch(COMPUTERS_DESKTOP_DISK_PATH);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { name, template: new Uint8Array(await response.arrayBuffer()) };
    }
  } catch (error) {
    log(`Desktop apps disk: ${(error as Error)?.message ?? error}; starting from the bundled disk.`);
  }
  return { name, template: 'bundled' };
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
): Promise<KernelHandle> {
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
    return await mod.createKernel({ ...options, disks: [disk(template)] });
  } catch (error) {
    if (template === 'bundled') throw error;
    const reason = (error as Error)?.message ?? error;
    log(`The desktop data disk failed (${reason}); clearing it and starting from the bundled one.`);
    await mod.resetDataDisk({ name, version: COMPUTERS_DISK_VERSION, backend: 'idb' }).catch(() => {});
    try {
      return await mod.createKernel({ ...options, disks: [disk('bundled')] });
    } catch (error2) {
      const reason2 = (error2 as Error)?.message ?? error2;
      log(`The data disk failed again (${reason2}); starting without persistence.`);
      return await mod.createKernel({ ...options, disks: [disk('bundled', true)] });
    }
  }
}
