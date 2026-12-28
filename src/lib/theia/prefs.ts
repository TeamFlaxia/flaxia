// Flaxia Theia client-side preferences: the active BYOK credential and the
// workspace auto-load toggle. Backed by localStorage, SSR-safe and failure-safe.
// Svelte components read these through this module instead of touching storage.

export const THEIA_ACTIVE_CREDENTIAL_KEY = 'flaxia_theia_active_credential';
export const THEIA_AUTO_LOAD_KEY = 'flaxia_theia_auto_load';
export const THEIA_ACTIVE_CREDENTIAL_EVENT = 'flaxia:theia-credential-change';
export const THEIA_AUTO_LOAD_EVENT = 'flaxia:theia-auto-load-change';

function emit(event: string, detail: unknown): void {
  try {
    window.dispatchEvent(new CustomEvent(event, { detail }));
  } catch {
    // Non-DOM test environments (e.g. node --test) have no window.
  }
}

export function getTheiaActiveCredentialId(): string | null {
  try {
    const stored = localStorage.getItem(THEIA_ACTIVE_CREDENTIAL_KEY);
    return stored ? stored : null;
  } catch {
    return null;
  }
}

export function setTheiaActiveCredentialId(id: string | null): void {
  try {
    if (id === null) {
      localStorage.removeItem(THEIA_ACTIVE_CREDENTIAL_KEY);
    } else {
      localStorage.setItem(THEIA_ACTIVE_CREDENTIAL_KEY, id);
    }
  } catch {
    // Private mode or a storage quota failure: keep the in-memory selection.
  }
  emit(THEIA_ACTIVE_CREDENTIAL_EVENT, id);
}

/** Auto-load is on by default; only an explicit stored `'false'` disables it. */
export function getTheiaAutoLoadEnabled(): boolean {
  try {
    return localStorage.getItem(THEIA_AUTO_LOAD_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setTheiaAutoLoadEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(THEIA_AUTO_LOAD_KEY, String(enabled));
  } catch {
    // Storage unavailable: the toggle still applies for this page session.
  }
  emit(THEIA_AUTO_LOAD_EVENT, enabled);
}
