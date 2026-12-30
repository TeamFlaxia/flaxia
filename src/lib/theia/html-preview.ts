// Pure helpers for Theia HTML previews (HTML blocks, fenced html code and
// OpenUI HtmlView). Preview HTML is posted to the trusted sandbox-origin
// `/html-preview` shell, which wraps it in a nested `allow-scripts` iframe with
// upstream HtmlView's strict meta CSP and no same-origin access.
export const THEIA_HTML_PREVIEW_MESSAGE = 'THEIA_HTML_PREVIEW';

/** Route served by the sandbox worker's trusted preview shell. */
export const THEIA_HTML_PREVIEW_SHELL_PATH = '/html-preview';

/** Nested content iframe sandbox capabilities (never same-origin). */
export const THEIA_HTML_PREVIEW_SANDBOX = 'allow-scripts';

export const THEIA_HTML_PREVIEW_HEIGHT_MESSAGE = 'openui-intelligent-html-view-height';

export const THEIA_HTML_PREVIEW_MEASURE_MESSAGE = 'openui-intelligent-html-view-measure';

/** Maximum HTML source size accepted for an iframe preview (512 KiB). */
export const THEIA_HTML_PREVIEW_MAX_BYTES = 512 * 1024;

/** Fallback sandbox origin when `VITE_SANDBOX_ORIGIN` is not configured. */
export const DEFAULT_THEIA_SANDBOX_ORIGIN = 'https://sandbox.flaxia.app';

/**
 * Chromium's HTML `credentialless` iframe boolean attribute (presence enables
 * it; value keeps React from dropping the attribute), spread onto preview
 * iframes so they stay COEP-compatible on `/theia`.
 */
export const THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE = { credentialless: 'true' } as const;

function htmlByteLength(html: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(html).byteLength;
  return html.length;
}

/** True when the HTML is non-empty and within the preview byte cap. */
export function canPreviewTheiaHtml(html: string): boolean {
  if (typeof html !== 'string' || !html.trim()) return false;
  return htmlByteLength(html) <= THEIA_HTML_PREVIEW_MAX_BYTES;
}

/** Normalized sandbox origin used by the trusted preview shell iframe. */
export function getTheiaSandboxOrigin(): string {
  const raw = typeof import.meta.env === 'undefined' ? undefined : import.meta.env.VITE_SANDBOX_ORIGIN;
  try {
    return new URL(raw || DEFAULT_THEIA_SANDBOX_ORIGIN).origin;
  } catch {
    return DEFAULT_THEIA_SANDBOX_ORIGIN;
  }
}
