// Unit tests for GameHandoverBroker (src/lib/arcade/game-handover.ts).
// No real DOM: a fake iframe object stands in for HTMLIFrameElement (cast
// `as unknown as HTMLIFrameElement`), and `ensureGameStash` returns null when
// `document` is undefined in this Node test environment.
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import type { GameHandoverGameType, GameHandoverMeta } from '../src/lib/arcade/game-handover.ts';
import {
  begin,
  cancel,
  clear,
  complete,
  consumeFullscreen,
  ensureGameStash,
  fail,
  isOwner,
  onCancel,
  pending,
  pendingFullscreen,
  shouldPreserveIframe,
  transferOwnership,
} from '../src/lib/arcade/game-handover.ts';

/** Fake iframe object — no real DOM required. */
function fakeIframe(): HTMLIFrameElement {
  return {
    tagName: 'IFRAME',
    contentWindow: null,
    parentNode: null,
    nextSibling: null,
  } as unknown as HTMLIFrameElement;
}

function meta(overrides: Partial<GameHandoverMeta> = {}): GameHandoverMeta {
  return { postId: 'post-1', gameType: 'zip', ...overrides };
}

describe('game-handover', () => {
  // Reset singleton state between tests.
  afterEach(() => {
    clear();
  });

  test('begin returns increasing token; sets phase staging; pending reflects postId/gameType/fullscreen/owner', () => {
    const iframe = fakeIframe();
    const first = begin(
      { postId: 'post-abc', gameType: 'html5', fullscreen: true, roomId: 'room-9', gameId: 'g', userId: 'u' },
      'timeline',
      iframe,
    );
    assert.ok(Number.isInteger(first), `token must be an integer, got ${first}`);

    const p1 = pending();
    assert.ok(p1, 'pending() should return active handover');
    assert.equal(p1.token, first);
    assert.equal(p1.phase, 'staging');
    assert.equal(p1.postId, 'post-abc');
    assert.equal(p1.gameType, 'html5');
    assert.equal(p1.fullscreen, true);
    assert.equal(p1.owner, 'timeline');
    assert.equal(p1.iframe, iframe);
    assert.equal(p1.roomId, 'room-9');
    assert.equal(p1.gameId, 'g');
    assert.equal(p1.userId, 'u');

    const second = begin(meta({ postId: 'post-def', gameType: 'zip' }), 'arcade');
    assert.ok(second > first, `token must increase: ${first} -> ${second}`);
    assert.ok(Number.isInteger(second));

    const p2 = pending();
    assert.ok(p2);
    assert.equal(p2.token, second);
    assert.equal(p2.phase, 'staging');
    assert.equal(p2.postId, 'post-def');
    assert.equal(p2.gameType, 'zip');
    assert.equal(p2.owner, 'arcade');
  });

  test('ensureGameStash returns null when document is undefined (no DOM)', () => {
    assert.equal(typeof document, 'undefined');
    assert.equal(ensureGameStash(), null);
  });

  test('pendingFullscreen true when fullscreen requested; consumeFullscreen returns true once then false', () => {
    begin({ postId: 'full-1', gameType: 'zip', fullscreen: true }, 'timeline');
    assert.equal(pendingFullscreen('full-1'), true);
    assert.equal(pendingFullscreen('other-post'), false);
    assert.equal(pending()?.fullscreen, true);

    assert.equal(consumeFullscreen('full-1'), true, 'first consume returns true');
    assert.equal(consumeFullscreen('full-1'), false, 'second consume returns false (one-shot)');
    assert.equal(pendingFullscreen('full-1'), false, 'fullscreen intent cleared after consume');
    assert.equal(pending()?.fullscreen, false);
    assert.equal(consumeFullscreen('other-post'), false);
  });

  test('pendingFullscreen false when fullscreen not requested', () => {
    begin({ postId: 'fs-0', gameType: 'html5' }, 'timeline');
    assert.equal(pendingFullscreen('fs-0'), false);
    assert.equal(consumeFullscreen('fs-0'), false);
  });

  test('single-owner: isOwner; transferOwnership(token, arcade) makes old owner not owner', () => {
    const token = begin(meta(), 'timeline', fakeIframe());
    assert.equal(isOwner(token, 'timeline'), true);
    assert.equal(isOwner(token, 'arcade'), false);
    assert.equal(isOwner(token + 1, 'timeline'), false, 'wrong token is not owner');
    assert.equal(isOwner(0, 'timeline'), false);

    const returned = transferOwnership(token, 'arcade');
    assert.equal(returned, token);
    assert.equal(isOwner(token, 'timeline'), false, 'old owner no longer owner');
    assert.equal(isOwner(token, 'arcade'), true, 'new owner owns token');
    assert.equal(pending()?.owner, 'arcade');
  });

  test('shouldPreserveIframe true while active; false after cancel; false for other iframe; false after fail', () => {
    const iframe = fakeIframe();
    const otherIframe = fakeIframe();
    assert.equal(shouldPreserveIframe(iframe), false, 'no active handover');

    const token = begin(meta(), 'timeline', iframe);
    assert.equal(shouldPreserveIframe(iframe), true, 'true while active');
    assert.equal(shouldPreserveIframe(otherIframe), false, 'false for other iframe');
    assert.equal(shouldPreserveIframe(null), false);

    cancel(token, false);
    assert.equal(shouldPreserveIframe(iframe), false, 'false after cancel');

    const token2 = begin(meta(), 'timeline', iframe);
    assert.equal(shouldPreserveIframe(iframe), true);
    fail(token2, 'boom');
    assert.equal(shouldPreserveIframe(iframe), false, 'false after fail');
  });

  test('onCancel cleanup runs on cancel but NOT on complete', () => {
    const iframe = fakeIframe();

    let cancelCleanups = 0;
    const cancelToken = begin(meta(), 'timeline', iframe);
    onCancel(cancelToken, () => {
      cancelCleanups++;
    });
    cancel(cancelToken, false);
    assert.equal(cancelCleanups, 1, 'cleanup runs on cancel');

    let completeCleanups = 0;
    const completeToken = begin(meta(), 'timeline', iframe);
    onCancel(completeToken, () => {
      completeCleanups++;
    });
    complete(completeToken);
    assert.equal(completeCleanups, 0, 'cleanup does NOT run on complete');
  });

  test('cancel(token, false) clears active; clear() resets', () => {
    const iframe = fakeIframe();
    const token = begin(meta(), 'timeline', iframe);
    assert.ok(pending());
    cancel(token, false);
    assert.equal(pending(), null, 'cancel(token, false) clears active');
    assert.equal(isOwner(token, 'timeline'), false);
    assert.equal(shouldPreserveIframe(iframe), false);

    const token2 = begin(meta(), 'timeline', iframe);
    assert.ok(pending());
    clear();
    assert.equal(pending(), null, 'clear() resets active');
    assert.equal(isOwner(token2, 'timeline'), false);
    assert.equal(shouldPreserveIframe(iframe), false);

    // clear() on empty state is a safe no-op.
    clear();
    assert.equal(pending(), null);
  });

  test('fail(token, reason) clears active + runs cleanups', () => {
    const iframe = fakeIframe();
    let cleanups = 0;
    const token = begin(meta(), 'timeline', iframe);
    onCancel(token, () => {
      cleanups++;
    });
    onCancel(token, () => {
      cleanups++;
    });
    fail(token, 'something went wrong');
    assert.equal(cleanups, 2, 'all cleanups run on fail');
    assert.equal(pending(), null, 'fail clears active');
    assert.equal(isOwner(token, 'timeline'), false);
    assert.equal(shouldPreserveIframe(iframe), false);
  });

  test('Flash is not representable: gameType is zip|html5', () => {
    // Compile-time contract: only 'zip' | 'html5' are assignable; 'flash' is rejected.
    const gameTypes: readonly GameHandoverGameType[] = ['zip', 'html5'];
    assert.deepEqual([...gameTypes], ['zip', 'html5']);

    // @ts-expect-error Flash is not a GameHandoverGameType — not representable.
    const flash: GameHandoverGameType = 'flash';
    void flash;

    const zip = begin({ postId: 'p-zip', gameType: 'zip' }, 'timeline');
    assert.equal(pending()?.gameType, 'zip');
    cancel(zip, false);

    const html5 = begin({ postId: 'p-html5', gameType: 'html5' }, 'timeline');
    assert.equal(pending()?.gameType, 'html5');
    cancel(html5, false);
  });
});
