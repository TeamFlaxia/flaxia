// Flaxia Theia OS settings support: the account data-disk reset used from
// Settings > Theia. It holds the same cross-tab disk lock as `/theia`, so a
// reset refuses while a workspace is open in another tab.

import { THEIA_DISK_VERSION, theiaDiskName } from './config.ts';
import { DiskLock } from './disk-lock.ts';

export function theiaDiskResetOptions(accountId: string): {
  name: string;
  version: typeof THEIA_DISK_VERSION;
  backend: 'idb';
} {
  return {
    name: theiaDiskName(accountId),
    version: THEIA_DISK_VERSION,
    backend: 'idb',
  };
}

/**
 * Clear the account's Alpine data disk without booting the workspace. Errors
 * (including the cross-tab lock refusing) propagate with their readable message.
 */
export async function resetTheiaWorkspaceDataDisk(accountId: string): Promise<void> {
  const options = theiaDiskResetOptions(accountId);
  const lock = new DiskLock();
  try {
    await lock.acquire(`kwdisk:${options.name}`, () => {});
    const mod = await import('unkernel/web');
    await mod.resetDataDisk(options);
  } finally {
    lock.release();
  }
}
