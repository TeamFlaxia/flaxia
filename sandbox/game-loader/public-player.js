import { launchWithFallback, launchWithRace } from './launch.js';
import { HASH_PATTERN, MAX_ZIP_BYTES } from './protocol.js';

export async function startPublicPlayer({ cacheRequest, unzip, unzipStream, play, container, status, metrics }) {
  const postId = new URL(location.href).searchParams.get('post');
  const version = new URL(location.href).searchParams.get('v');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId ?? '')) throw new Error('A public post ID is required');
  const controller = new AbortController();
  window.addEventListener('pagehide', () => controller.abort(), { once: true });
  const descriptorUrl = new URL(`/api/game-loader/${postId}`, location.origin);
  if (version) descriptorUrl.searchParams.set('v', version);
  status.textContent = 'Checking current publication and version…';
  const lookupTimeout = setTimeout(() => controller.abort(), 10000);
  let descriptor;
  try {
    const response = await fetch(descriptorUrl, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw new Error('Game is unavailable. Cached copies will not be played.');
    descriptor = await response.json();
  } finally {
    clearTimeout(lookupTimeout);
  }
  if (!HASH_PATTERN.test(descriptor.revision)) throw new Error('Invalid game revision');
  const wvfsUrl = new URL(descriptor.wvfsUrl);
  const archiveUrl = new URL(descriptor.archiveUrl);
  if (
    wvfsUrl.origin !== location.origin ||
    !wvfsUrl.pathname.startsWith(`/api/wvfs-zip/${postId}`) ||
    archiveUrl.origin !== location.origin ||
    archiveUrl.pathname !== `/api/game-loader/${postId}/archive`
  ) {
    throw new Error('Invalid game source');
  }
  const backgroundStatus = document.createElement('output');
  backgroundStatus.id = 'cache-status';
  metrics.after(backgroundStatus);
  const started = performance.now();

  const readArchive = () => cacheRequest({ type: 'READ_ARCHIVE', hash: descriptor.revision });

  // Download + expand + persist. The expanded files are what the local player
  // consumes; persistence is what makes the next launch skip the network.
  const extractArchive = async () => {
    const response = await fetch(archiveUrl, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw new Error(`Archive unavailable (${response.status})`);
    const declared = Number(response.headers.get('Content-Length') ?? '');
    if (Number.isFinite(declared) && declared > MAX_ZIP_BYTES)
      throw new Error(`ZIP exceeds ${MAX_ZIP_BYTES / (1024 * 1024)} MB`);
    let files;
    if (unzipStream && response.body) {
      files = [];
      await unzipStream(response.body, (file) => files.push(file), {
        expectedBytes: Number.isFinite(declared) ? declared : undefined,
      });
    } else {
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_ZIP_BYTES) throw new Error(`ZIP exceeds ${MAX_ZIP_BYTES / (1024 * 1024)} MB`);
      files = await unzip(bytes);
    }
    if (controller.signal.aborted) throw new Error('Archive preparation aborted');
    await cacheRequest(
      { type: 'WRITE_ARCHIVE', hash: descriptor.revision, files },
      files.map((file) => file.bytes),
    );
    return files;
  };

  const setBackgroundStatus = (state, text) => {
    backgroundStatus.dataset.state = state;
    backgroundStatus.textContent = text;
  };

  const playWvfs = ({ hideUntilLoad = false } = {}) => {
    let reveal = () => {};
    const promise = new Promise((resolve, reject) => {
      container.replaceChildren();
      const iframe = document.createElement('iframe');
      iframe.title = 'WVFS game';
      iframe.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-forms allow-popups');
      iframe.referrerPolicy = 'no-referrer';
      // A race handoff must never be visible: WVFS appears only once the race
      // is over (reveal) or once it loaded.
      if (hideUntilLoad) iframe.style.opacity = '0';
      reveal = () => {
        iframe.style.opacity = '1';
      };
      const timeout = setTimeout(() => reject(new Error('WVFS navigation timed out')), 30000);
      iframe.onload = () => {
        clearTimeout(timeout);
        reveal();
        resolve();
      };
      iframe.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('WVFS navigation failed'));
      };
      iframe.src = wvfsUrl.href;
      container.appendChild(iframe);
    });
    promise.reveal = reveal;
    return promise;
  };

  const canRace =
    descriptor.cacheable && !document.hidden && !navigator.connection?.saveData && !controller.signal.aborted;

  let result;
  if (canRace) {
    result = await launchWithRace({
      probe: readArchive,
      playCached: (cached) => play(cached.files),
      playWvfs: () => playWvfs({ hideUntilLoad: true }),
      prepareLocal: async () => {
        setBackgroundStatus('warming', 'Preparing a local copy while WVFS loads…');
        try {
          await extractArchive();
          const cached = await readArchive();
          if (!cached) throw new Error('Cache readback was incomplete');
          setBackgroundStatus('saved', 'Expanded assets saved for the next launch.');
          return cached.files;
        } catch (error) {
          setBackgroundStatus('error', 'Background cache unavailable. WVFS playback continues.');
          throw error;
        }
      },
      playLocal: (files) => play(files),
    });
  } else {
    result = await launchWithFallback({
      probe: () => (descriptor.cacheable ? readArchive() : null),
      playCached: (cached) => play(cached.files),
      playWvfs: () => playWvfs(),
      schedule: async (task) => {
        if (!descriptor.cacheable || document.hidden || navigator.connection?.saveData || controller.signal.aborted)
          return;
        // Give the displayed WVFS document a paint opportunity before any ZIP work.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (document.hidden || controller.signal.aborted) return;
        await new Promise((resolve) => {
          const run = () => resolve(task());
          if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 3000 });
          else setTimeout(run, 300);
        });
      },
      warm: async () => {
        if (controller.signal.aborted) return;
        setBackgroundStatus('warming', 'WVFS is displayed. Preparing the next launch in the background…');
        try {
          await extractArchive();
          setBackgroundStatus('saved', 'Expanded assets saved for the next launch.');
        } catch (error) {
          setBackgroundStatus('error', 'Background cache unavailable. WVFS playback continues.');
          throw error;
        }
      },
    });
  }

  status.dataset.state = 'ready';
  status.textContent =
    result.mode === 'local'
      ? 'Playing from the locally prepared copy.'
      : result.mode === 'cache'
        ? 'Playing from the local asset cache.'
        : 'Playing through WVFS.';
  metrics.textContent = JSON.stringify({
    mode: result.mode,
    fallbackReason: result.reason ?? null,
    decisionMs: result.timings?.decisionMs,
    wvfsMs: result.timings?.wvfsMs,
    localMs: result.timings?.localMs,
    navigationReadyMs: Math.round(performance.now() - started),
  });
}
