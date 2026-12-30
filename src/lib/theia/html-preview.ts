// Pure helpers for Theia HTML previews (HTML blocks, fenced html code and
// OpenUI HtmlView). Preview HTML runs in an always-visible sandboxed iframe
// with the same sandbox capabilities as Flaxia ZIP games and an opaque origin.
export const THEIA_HTML_PREVIEW_SANDBOX = 'allow-scripts allow-pointer-lock allow-forms allow-popups';

/** Maximum HTML source size accepted for an iframe preview (512 KiB). */
export const THEIA_HTML_PREVIEW_MAX_BYTES = 512 * 1024;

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
