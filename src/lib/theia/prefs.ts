// Flaxia Theia client-side preferences: the active BYOK credential and the
// workspace auto-load toggle. Backed by localStorage, SSR-safe and failure-safe.
// Svelte components read these through this module instead of touching storage.

export const THEIA_ACTIVE_CREDENTIAL_KEY = 'flaxia_theia_active_credential';
export const THEIA_AUTO_LOAD_KEY = 'flaxia_theia_auto_load';
export const THEIA_MODEL_SELECTION_KEY = 'flaxia_theia_model_selection';
export const THEIA_ACTIVE_PRESET_KEY = 'flaxia_theia_active_preset';
export const THEIA_ACTIVE_CREDENTIAL_EVENT = 'flaxia:theia-credential-change';
export const THEIA_AUTO_LOAD_EVENT = 'flaxia:theia-auto-load-change';
export const THEIA_MODEL_SELECTION_EVENT = 'flaxia:theia-model-selection-change';
export const THEIA_ACTIVE_PRESET_EVENT = 'flaxia:theia-preset-change';
const MAX_SELECTED_MODEL_CHARS = 200;
const MAX_PRESET_ID_CHARS = 48;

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

function readModelSelections(): Record<string, string> {
  try {
    const raw = localStorage.getItem(THEIA_MODEL_SELECTION_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const selections: Record<string, string> = {};
    for (const [credentialId, model] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof model !== 'string') continue;
      const trimmed = model.trim();
      if (!credentialId || !trimmed || trimmed.length > MAX_SELECTED_MODEL_CHARS) continue;
      selections[credentialId] = trimmed;
    }
    return selections;
  } catch {
    return {};
  }
}

/** Session model selected in the chat composer for one credential, if any. */
export function getTheiaSelectedModel(credentialId: string): string | null {
  if (!credentialId) return null;
  return readModelSelections()[credentialId] ?? null;
}

/** Persist (or clear) the chat-composer model for one credential. */
export function setTheiaSelectedModel(credentialId: string, model: string | null): void {
  if (!credentialId) return;
  const selections = readModelSelections();
  const trimmed = model?.trim() ?? '';
  if (!trimmed) {
    delete selections[credentialId];
  } else if (trimmed.length <= MAX_SELECTED_MODEL_CHARS) {
    selections[credentialId] = trimmed;
  } else {
    return;
  }
  try {
    const keys = Object.keys(selections);
    if (keys.length === 0) localStorage.removeItem(THEIA_MODEL_SELECTION_KEY);
    else localStorage.setItem(THEIA_MODEL_SELECTION_KEY, JSON.stringify(selections));
  } catch {
    // Storage unavailable: keep the selection for this page session.
  }
  emit(THEIA_MODEL_SELECTION_EVENT, { credentialId, model: trimmed || null });
}

/** Selected agent preset id (session-scoped, global per browser). */
export function getTheiaActivePresetId(): string | null {
  try {
    const stored = localStorage.getItem(THEIA_ACTIVE_PRESET_KEY);
    const trimmed = stored?.trim() ?? '';
    return trimmed && trimmed.length <= MAX_PRESET_ID_CHARS ? trimmed : null;
  } catch {
    return null;
  }
}

export function setTheiaActivePresetId(id: string | null): void {
  const trimmed = id?.trim() ?? '';
  const stored = trimmed && trimmed.length <= MAX_PRESET_ID_CHARS ? trimmed : null;
  try {
    if (stored === null) localStorage.removeItem(THEIA_ACTIVE_PRESET_KEY);
    else localStorage.setItem(THEIA_ACTIVE_PRESET_KEY, stored);
  } catch {
    // Storage unavailable: keep the selection for this page session.
  }
  emit(THEIA_ACTIVE_PRESET_EVENT, stored);
}
