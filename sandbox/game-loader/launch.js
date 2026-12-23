/** A cache miss/error/timeout must not wait for archive download or persistence. */
export async function launchWithFallback({ probe, playCached, playWvfs, warm, schedule, timeoutMs = 150 }) {
  let timer;
  let cached;
  let reason = 'miss';
  try {
    cached = await Promise.race([
      Promise.resolve().then(probe),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          reason = 'timeout';
          resolve(null);
        }, timeoutMs);
      }),
    ]);
    if (cached) {
      await playCached(cached);
      return { mode: 'cache', background: Promise.resolve() };
    }
  } catch {
    reason = 'loader-error';
  } finally {
    clearTimeout(timer);
  }
  await playWvfs();
  // schedule() runs only after WVFS is displayed. Cache failures are isolated.
  const background = Promise.resolve()
    .then(() => schedule(warm))
    .catch(() => {});
  return { mode: 'wvfs', reason, background };
}

/**
 * Experimental handoff used by the public player: start the WVFS display and
 * the local preparation together, and switch to the local copy only while
 * WVFS is still loading. Preparation is never cancelled: if WVFS wins, it
 * keeps populating the cache for the next launch.
 *
 * prepareLocal resolves with whatever playLocal needs (the caller decides),
 * and playWvfs must not display anything before it resolves so the handoff
 * cannot be visible.
 */
export async function launchWithRace({
  probe,
  playCached,
  playWvfs,
  prepareLocal,
  playLocal,
  timeoutMs = 150,
  deadlineMs = 8000,
}) {
  let timer;
  let cached;
  let reason = 'miss';
  const probeStarted = performance.now();
  try {
    cached = await Promise.race([
      Promise.resolve().then(probe),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          reason = 'timeout';
          resolve(null);
        }, timeoutMs);
      }),
    ]);
    if (cached) {
      await playCached(cached);
      return {
        mode: 'cache',
        timings: { decisionMs: Math.round(performance.now() - probeStarted) },
        background: Promise.resolve(),
      };
    }
  } catch {
    reason = 'loader-error';
  } finally {
    clearTimeout(timer);
  }

  const startedAt = performance.now();
  const timings = {};
  const wvfsRaw = playWvfs();
  const wvfs = wvfsRaw.then(
    () => {
      timings.wvfsMs = Math.round(performance.now() - startedAt);
      return { kind: 'wvfs' };
    },
    (error) => {
      timings.wvfsMs = Math.round(performance.now() - startedAt);
      return { kind: 'wvfs-error', error };
    },
  );
  const local = prepareLocal().then(
    (value) => {
      timings.localMs = Math.round(performance.now() - startedAt);
      return { kind: 'local', value };
    },
    (error) => {
      timings.localMs = Math.round(performance.now() - startedAt);
      return { kind: 'local-error', error };
    },
  );

  let deadline;
  const winner = await Promise.race([
    wvfs,
    local,
    new Promise((resolve) => {
      deadline = setTimeout(() => resolve({ kind: 'deadline' }), deadlineMs);
    }),
  ]);
  clearTimeout(deadline);
  timings.decisionMs = Math.round(performance.now() - startedAt);

  // Keep preparation alive for the next launch even when it loses the race.
  const background = local.then(() => {});

  if (winner.kind === 'local') {
    try {
      await playLocal(winner.value);
      return { mode: 'local', timings, background };
    } catch {
      // A broken local shell must never leave the player without a game.
      // playLocal may already have detached the WVFS frame (it replaces the
      // container), so start a fresh navigation instead of waiting on a load
      // event that can no longer fire.
      const retryRaw = playWvfs();
      retryRaw.reveal?.();
      const retried = await retryRaw.then(
        () => ({ kind: 'wvfs' }),
        (error) => ({ kind: 'wvfs-error', error }),
      );
      if (retried.kind === 'wvfs-error') throw retried.error;
      return { mode: 'wvfs', reason: 'local-play-error', timings, background };
    }
  }

  // WVFS displayed, the deadline expired, or local preparation failed: commit
  // to the WVFS frame and stop considering a late local copy for this launch.
  // Reveal it now: the race is over, so a hidden frame would only delay the
  // game's own loading UI.
  wvfsRaw.reveal?.();
  const settled = await wvfs;
  if (settled.kind === 'wvfs-error') throw settled.error;
  const fallbackReason = winner.kind === 'wvfs' ? reason : winner.kind === 'deadline' ? 'deadline' : 'local-error';
  return { mode: 'wvfs', reason: fallbackReason, timings, background };
}
