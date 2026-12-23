import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchWithRace } from '../sandbox/game-loader/launch.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('race cache hit plays without starting WVFS or local preparation', async () => {
  const cached = { files: [] };
  const result = await launchWithRace({
    probe: async () => cached,
    playCached: async (value: unknown) => assert.equal(value, cached),
    playWvfs: () => assert.fail('unexpected WVFS'),
    prepareLocal: () => assert.fail('unexpected preparation'),
    playLocal: () => assert.fail('unexpected local play'),
  });
  assert.equal(result.mode, 'cache');
});

test('local preparation wins the race before WVFS is displayed', async () => {
  const wvfs = deferred<void>();
  const plays: string[] = [];
  const result = await launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => wvfs.promise,
    prepareLocal: async () => 'expanded',
    playLocal: async (files: string) => {
      plays.push(files);
    },
  });
  assert.equal(result.mode, 'local');
  assert.deepEqual(plays, ['expanded']);
  wvfs.resolve();
  await result.background;
});

test('WVFS display wins and preparation continues in the background', async () => {
  const local = deferred<string>();
  let played = 0;
  const result = await launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: async () => {},
    prepareLocal: () => local.promise,
    playLocal: async () => {
      played++;
    },
  });
  assert.equal(result.mode, 'wvfs');
  local.resolve('expanded');
  await result.background;
  assert.equal(played, 0);
});

test('the deadline commits to WVFS but lets preparation finish', async () => {
  const wvfs = deferred<void>();
  const local = deferred<string>();
  let played = 0;
  const pending = launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => wvfs.promise,
    prepareLocal: () => local.promise,
    playLocal: async () => {
      played++;
    },
    deadlineMs: 5,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  wvfs.resolve();
  const result = await pending;
  assert.equal(result.mode, 'wvfs');
  assert.equal(result.reason, 'deadline');
  local.resolve('expanded');
  await result.background;
  assert.equal(played, 0);
});

test('local preparation errors keep the WVFS frame', async () => {
  const wvfs = deferred<void>();
  const pending = launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => wvfs.promise,
    prepareLocal: async () => {
      throw new Error('Archive unavailable');
    },
    playLocal: async () => assert.fail('never play a failed preparation'),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  wvfs.resolve();
  const result = await pending;
  assert.equal(result.mode, 'wvfs');
  assert.equal(result.reason, 'local-error');
});

test('a broken local shell falls back to the WVFS frame', async () => {
  const wvfs = deferred<void>();
  const pending = launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => wvfs.promise,
    prepareLocal: async () => 'expanded',
    playLocal: async () => {
      throw new Error('Unsupported module');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  wvfs.resolve();
  const result = await pending;
  assert.equal(result.mode, 'wvfs');
  assert.equal(result.reason, 'local-play-error');
});

test('a failed local play navigates WVFS again when the first frame was detached', async () => {
  let wvfsCalls = 0;
  const first = deferred<void>();
  const second = deferred<void>();
  const pending = launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => {
      wvfsCalls++;
      return wvfsCalls === 1 ? first.promise : second.promise;
    },
    prepareLocal: async () => 'expanded',
    playLocal: async () => {
      throw new Error('Unsupported module');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(wvfsCalls, 2);
  second.resolve();
  const result = await pending;
  assert.equal(result.mode, 'wvfs');
  assert.equal(result.reason, 'local-play-error');
});

test('a committed WVFS frame is revealed without waiting for load', async () => {
  let revealed = 0;
  const wvfs = deferred<void>();
  const frame = wvfs.promise as Promise<void> & { reveal?: () => void };
  frame.reveal = () => {
    revealed++;
  };
  const pending = launchWithRace({
    probe: async () => null,
    playCached: async () => assert.fail('no cache'),
    playWvfs: () => frame,
    prepareLocal: () => new Promise<string>(() => {}),
    playLocal: async () => assert.fail('never play'),
    deadlineMs: 5,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(revealed, 1);
  wvfs.resolve();
  await pending;
});

test('failed WVFS navigation rejects even while preparation is pending', async () => {
  const local = deferred<string>();
  await assert.rejects(
    launchWithRace({
      probe: async () => null,
      playCached: async () => assert.fail('no cache'),
      playWvfs: async () => {
        throw new Error('navigation failed');
      },
      prepareLocal: () => local.promise,
      playLocal: async () => assert.fail('never play'),
    }),
    /navigation failed/,
  );
  local.resolve('expanded');
});
