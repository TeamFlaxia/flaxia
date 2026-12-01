import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { isDocumentFullscreen, toggleElementFullscreen } from '../src/lib/arcade/fullscreen.ts';

type FakeDocument = {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitCancelFullScreen?: () => Promise<void> | void;
};

const globalWithDocument = globalThis as unknown as { document?: FakeDocument };
const originalDocument = globalWithDocument.document;

afterEach(() => {
  globalWithDocument.document = originalDocument;
});

function installDocument(doc: FakeDocument): FakeDocument {
  const fake: FakeDocument = { fullscreenElement: null, ...doc };
  globalWithDocument.document = fake;
  return fake;
}

function fakeElement(extra: Record<string, unknown> = {}): HTMLElement {
  return { ...extra } as unknown as HTMLElement;
}

test('isDocumentFullscreen reads document.fullscreenElement', () => {
  installDocument({ fullscreenElement: {} as Element });
  assert.equal(isDocumentFullscreen(), true);
  installDocument({ fullscreenElement: null });
  assert.equal(isDocumentFullscreen(), false);
});

test('isDocumentFullscreen reads webkitFullscreenElement fallback', () => {
  installDocument({ fullscreenElement: null, webkitFullscreenElement: {} as Element });
  assert.equal(isDocumentFullscreen(), true);
});

test('toggleElementFullscreen(el, false) returns fake when requestFullscreen is missing', async () => {
  installDocument({ fullscreenElement: null });
  const action = await toggleElementFullscreen(fakeElement(), false);
  assert.equal(action, 'fake');
});

test("toggleElementFullscreen returns 'fake' when requestFullscreen rejects (async throw)", async () => {
  installDocument({ fullscreenElement: null });
  const el = fakeElement({
    requestFullscreen: async () => {
      throw new Error('fullscreen rejected');
    },
  });
  const action = await toggleElementFullscreen(el, false);
  assert.equal(action, 'fake');
});

test("toggleElementFullscreen returns 'entered' when requestFullscreen resolves", async () => {
  installDocument({ fullscreenElement: null });
  let called = 0;
  const el = fakeElement({
    requestFullscreen: async () => {
      called++;
    },
  });
  const action = await toggleElementFullscreen(el, false);
  assert.equal(action, 'entered');
  assert.equal(called, 1);
});

test("when document.fullscreenElement is set, calls document.exitFullscreen and returns 'exited'", async () => {
  const doc = installDocument({ fullscreenElement: {} as Element });
  let exitCalls = 0;
  doc.exitFullscreen = () => {
    exitCalls++;
  };
  const action = await toggleElementFullscreen(fakeElement(), false);
  assert.equal(action, 'exited');
  assert.equal(exitCalls, 1);
});

test("when active===true and no native fullscreen element, returns 'exited' (fake fullscreen has nothing to exit)", async () => {
  installDocument({ fullscreenElement: null });
  let requested = 0;
  const el = fakeElement({
    requestFullscreen: async () => {
      requested++;
    },
  });
  const action = await toggleElementFullscreen(el, true);
  assert.equal(action, 'exited');
  assert.equal(requested, 0);
});

test('webkit fallback webkitRequestFullscreen is used when requestFullscreen is missing', async () => {
  installDocument({ fullscreenElement: null });
  let webkitCalled = 0;
  const el = fakeElement({
    webkitRequestFullscreen: async () => {
      webkitCalled++;
    },
  });
  const action = await toggleElementFullscreen(el, false);
  assert.equal(action, 'entered');
  assert.equal(webkitCalled, 1);
});
