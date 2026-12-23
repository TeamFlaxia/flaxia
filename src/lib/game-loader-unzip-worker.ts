import { streamArchive, unzipArchive } from './game-loader-unzip.ts';

self.addEventListener('message', async (event: MessageEvent) => {
  const data = event.data;
  if (data instanceof ArrayBuffer) {
    try {
      const { files, entry } = unzipArchive(data);
      self.postMessage({ ok: true, files, entry }, { transfer: files.map((file) => file.bytes) });
    } catch (error) {
      self.postMessage({ ok: false, error: error instanceof Error ? error.message : 'ZIP extraction failed' });
    }
    return;
  }
  if (!data || data.type !== 'stream' || !(data.stream instanceof ReadableStream)) {
    self.postMessage({ ok: false, error: 'Unsupported ZIP message' });
    return;
  }
  try {
    const entry = await streamArchive(
      data.stream,
      (file) => {
        self.postMessage({ ok: true, type: 'file', path: file.path, bytes: file.bytes }, { transfer: [file.bytes] });
      },
      { expectedBytes: typeof data.expectedBytes === 'number' ? data.expectedBytes : undefined },
    );
    self.postMessage({ ok: true, type: 'done', entry });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : 'ZIP extraction failed' });
  }
});
