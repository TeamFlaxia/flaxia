// Fullscreen helpers for the Arcade player. Browsers without the API (or a
// rejected request) fall back to the page's immersive overlay ("fake"
// fullscreen), which hides app chrome such as bottom-nav.

export type FullscreenAction = 'entered' | 'exited' | 'fake';

interface WebkitFullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitCancelFullScreen?: () => Promise<void> | void;
}

interface WebkitFullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
  webkitRequestFullScreen?: () => Promise<void> | void;
}

export function isDocumentFullscreen(): boolean {
  const doc = document as WebkitFullscreenDocument;
  return Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
}

function exitFullscreen(): Promise<void> {
  const doc = document as WebkitFullscreenDocument;
  const exit =
    document.exitFullscreen?.bind(document) ??
    doc.webkitExitFullscreen?.bind(doc) ??
    doc.webkitCancelFullScreen?.bind(doc);
  if (!exit) return Promise.resolve();
  try {
    return Promise.resolve(exit()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export async function toggleElementFullscreen(element: HTMLElement, active: boolean): Promise<FullscreenAction> {
  // Native fullscreen has precedence; always tear it down first.
  if (isDocumentFullscreen()) {
    await exitFullscreen();
    return 'exited';
  }
  // Fake fullscreen has no document element to exit.
  if (active) return 'exited';

  const el = element as WebkitFullscreenElement;
  const request =
    element.requestFullscreen?.bind(element) ??
    el.webkitRequestFullscreen?.bind(el) ??
    el.webkitRequestFullScreen?.bind(el);
  // No API at all -> fake fullscreen.
  if (!request) return 'fake';
  try {
    await Promise.resolve(request());
    return 'entered';
  } catch {
    // Rejected (no user gesture, permissions policy, sandbox, ...) -> fake fullscreen.
    return 'fake';
  }
}
