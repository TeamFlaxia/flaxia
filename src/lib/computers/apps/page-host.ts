// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
// The shell's page-side apps, registered by ComputersPage at mount.
export interface PageHost {
  openTerminal(): void;
  openSettings(section?: string): void;
  openSystem(section?: string): void;
  openDocs(): void;
  openPreview(): void;
  workspaceWidth(): number;
}
let host: PageHost | null = null;
export function setPageHost(next: PageHost | null): void {
  host = next;
}
export function pageHost(): PageHost {
  if (!host) throw new Error('Flaxia Computers: the page host is not mounted');
  return host;
}
