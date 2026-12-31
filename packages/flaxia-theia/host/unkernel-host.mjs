#!/usr/bin/env node
// Flaxia Theia native kernel host.
//
// Runs unkernel/node in a dedicated Node >=26 process and speaks the native
// host line protocol over stdin/stdout: one JSON object per line, either a
// request `{id, method, params}`, a response `{id, result}` / `{id, error}`
// or an event `{event, data}`. See src/lib/theia/host-protocol.ts.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { format } from 'node:util';

// Keep stdout for protocol lines only: any stray console output goes to stderr
// (the Tauri host redirects stderr to its log file).
console.log = (...args) => process.stderr.write(`${format(...args)}\n`);
console.info = console.log;
console.debug = console.log;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function logStderr(message) {
  process.stderr.write(`unkernel-host: ${message}\n`);
}

const dataDir = process.env.FLAXIA_NATIVE_DATA_DIR || path.join(process.cwd(), 'native-theia-data');
try {
  mkdirSync(dataDir, { recursive: true });
} catch (error) {
  logStderr(`failed to create data directory ${dataDir}: ${error?.message ?? error}`);
  process.exit(1);
}

function sanitize(name, fallback) {
  const raw = typeof name === 'string' ? name.trim() : '';
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 96);
  return cleaned || fallback;
}

let mod;
try {
  const spec = process.env.FLAXIA_UNKERNEL_MODULE ?? 'unkernel/node';
  const target = spec.startsWith('file:') ? spec : path.isAbsolute(spec) ? pathToFileURL(spec).href : spec;
  mod = await import(target);
} catch (error) {
  logStderr(`failed to load unkernel module: ${error?.message ?? error}`);
  process.exit(1);
}

let kernel = null;
let lockPath = null;
let booting = false;
let stopping = false;
let currentAccountId = '';
let currentDiskName = 'flaxia-theia';
let ptyCounter = 0;
const ptys = new Map();

function accountDir(accountId) {
  return path.join(dataDir, 'accounts', sanitize(accountId, 'account'));
}

function diskPaths(accountId, diskName) {
  const dir = accountDir(accountId);
  mkdirSync(dir, { recursive: true });
  const name = sanitize(diskName, 'flaxia-theia');
  const diskPath = path.join(dir, `${name}.img`);
  return { diskPath, lockPath: path.join(dir, `${name}.lock`) };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function acquireLock(nextLockPath) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(nextLockPath, String(process.pid), { flag: 'wx' });
      lockPath = nextLockPath;
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let pid = 0;
      try {
        pid = Number.parseInt(readFileSync(nextLockPath, 'utf8').trim(), 10);
      } catch {
        pid = 0;
      }
      if (processAlive(pid) && pid !== process.pid) {
        throw Object.assign(new Error('This Theia workspace is already open in another window.'), { code: 'locked' });
      }
      try {
        rmSync(nextLockPath, { force: true });
      } catch {
        // Best effort; the retry decides.
      }
    }
  }
  throw Object.assign(new Error('This Theia workspace is already open in another window.'), { code: 'locked' });
}

function releaseLock() {
  if (!lockPath) return;
  const current = lockPath;
  lockPath = null;
  try {
    rmSync(current, { force: true });
  } catch {
    // Best effort; a stale lock is reclaimed by the next acquire.
  }
}

function clearPtys() {
  if (ptys.size === 0) return;
  for (const [id, pty] of [...ptys.entries()]) {
    ptys.delete(id);
    send({ event: 'pty-exit', data: { ptyId: id } });
    try {
      const closing = pty.close();
      if (closing && typeof closing.catch === 'function') closing.catch(() => {});
    } catch {
      // The pty is already gone with the kernel.
    }
  }
}

function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

const IMAGE_PROGRESS_STEP = 512 * 1024;

function isHttpUrl(value) {
  return /^https?:\/\//i.test(value);
}

async function ensureDistro(imageUrl, emitProgress) {
  const raw = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  if (!raw) return undefined;
  if (!isHttpUrl(raw)) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Object.assign(new Error(`Invalid Theia distro image URL: ${raw}`), { code: 'invalid-image' });
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw Object.assign(new Error('Theia distro images must be served over https://.'), { code: 'invalid-image' });
  }
  const imagesDir = path.join(dataDir, 'images');
  mkdirSync(imagesDir, { recursive: true });
  const fileName = sanitize(path.posix.basename(url.pathname), 'image.erofs');
  const cachePath = path.join(imagesDir, fileName);
  if (existsSync(cachePath)) {
    try {
      if (statSync(cachePath).size > 0) return cachePath;
    } catch {
      // Fall through and download again.
    }
  }
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download the Theia distro image (HTTP ${response.status}).`);
  }
  const headerLength = Number(response.headers.get('content-length') ?? 0);
  const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
  const partPath = `${cachePath}.part-${process.pid}`;
  let loaded = 0;
  let emitted = 0;
  emitProgress({ stage: 'image', loaded, total });
  try {
    const fd = openSync(partPath, 'w');
    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        let offset = 0;
        while (offset < value.byteLength) {
          const written = writeSync(fd, value, offset, value.byteLength - offset);
          if (written <= 0) throw new Error('Failed to write the Theia distro image.');
          offset += written;
        }
        loaded += value.byteLength;
        const step = total > 0 ? IMAGE_PROGRESS_STEP : IMAGE_PROGRESS_STEP * 2;
        if (loaded - emitted >= step) {
          emitted = loaded;
          emitProgress({ stage: 'image', loaded, total });
        }
      }
    } finally {
      closeSync(fd);
    }
    if (existsSync(cachePath)) {
      rmSync(partPath, { force: true });
      emitProgress({ stage: 'image', loaded, total });
      return cachePath;
    }
    try {
      renameSync(partPath, cachePath);
    } catch (error) {
      if (existsSync(cachePath)) {
        rmSync(partPath, { force: true });
        emitProgress({ stage: 'image', loaded, total });
        return cachePath;
      }
      throw error;
    }
    emitProgress({ stage: 'image', loaded, total });
    return cachePath;
  } catch (error) {
    rmSync(partPath, { force: true });
    throw error;
  }
}

async function ensureDataDisk(dataPath) {
  mkdirSync(path.dirname(dataPath), { recursive: true });
  if (existsSync(dataPath)) return;
  const kernelModule = await mod.loadKernelModule(mod.bundledKernelUrl);
  const bundled = mod.bundledBoot(kernelModule);
  if (!bundled?.datadisk) throw new Error('The bundled kernel has no data disk template.');
  await mod.createImageFromKwsparse(dataPath, bundled.datadisk);
}

function clampInt(value, fallback, min, max) {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(max, Math.max(min, parsed));
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function text(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  return '';
}

function serializeError(error) {
  const out = {
    message: error instanceof Error ? error.message : String(error?.message ?? error),
  };
  if (error && typeof error === 'object') {
    if (typeof error.code === 'string') out.code = error.code;
    if (error.support && typeof error.support === 'object') out.support = error.support;
  }
  return out;
}

function requireKernel() {
  if (!kernel) throw Object.assign(new Error('Flaxia Theia is not running.'), { code: 'not-running' });
  return kernel;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let shuttingDown = false;
let shutdownPromise = null;
let shutdownExitScheduled = false;

async function stopKernelGracefully(timeoutMs = 4000) {
  const current = kernel;
  kernel = null;
  if (current) {
    await Promise.race([
      (async () => {
        await current.sync({ timeout: 5000 }).catch(() => false);
        await current.stop().catch(() => {});
      })(),
      delay(timeoutMs),
    ]);
  }
  clearPtys();
  releaseLock();
}

function beginShutdown() {
  if (shuttingDown) return shutdownPromise;
  shuttingDown = true;
  shutdownPromise = stopKernelGracefully();
  return shutdownPromise;
}

function exitAfterResponse() {
  if (shutdownExitScheduled) return;
  shutdownExitScheduled = true;
  process.stdout.write('', () => process.exit(0));
  setTimeout(() => process.exit(0), 200);
}

async function shutdown() {
  await beginShutdown();
  exitAfterResponse();
}

const handlers = {
  async boot(params) {
    if (kernel || booting || lockPath) {
      throw Object.assign(new Error('Theia kernel is already running.'), { code: 'already-running' });
    }
    booting = true;
    try {
      const support = await mod.checkSupport();
      if (!support?.ok) {
        throw Object.assign(new Error(support?.problems?.join('; ') || 'The native kernel is not supported.'), {
          code: 'unsupported',
          support,
        });
      }
      const memoryMiB = clampInt(params.memoryMiB, 1024, 32, 16384);
      const cpus = clampInt(params.cpus, 1, 1, 64);
      const accountId = typeof params.accountId === 'string' ? params.accountId.trim() : '';
      const diskName = typeof params.diskName === 'string' && params.diskName.trim() ? params.diskName : 'flaxia-theia';
      const wispServers = Array.isArray(params.wispServers)
        ? params.wispServers
            .filter((server) => typeof server === 'string' && /^wss?:\/\//i.test(server.trim()))
            .map((server) => server.trim())
        : [];
      const paths = diskPaths(accountId, diskName);
      acquireLock(paths.lockPath);
      try {
        const distroPath = await ensureDistro(params.imageUrl, (progress) =>
          send({ event: 'progress', data: progress }),
        );
        await ensureDataDisk(paths.diskPath);
        const net = wispServers.length ? { kind: 'net', backend: { kind: 'wisp', servers: wispServers } } : null;
        const created = await mod.createKernel({
          ...(distroPath ? { distro: distroPath } : {}),
          memoryMiB,
          cpus,
          worker: false,
          vsock: true,
          shm: true,
          consoleSize: { cols: 120, rows: 30 },
          ...(net ? { net } : {}),
          disks: [{ kind: 'file', path: paths.diskPath }],
          onProgress: (progress) => send({ event: 'progress', data: progress }),
          log: (line) => send({ event: 'log', data: String(line) }),
        });
        kernel = created;
        currentAccountId = accountId;
        currentDiskName = diskName;
        const current = created;
        Promise.resolve(current.exited)
          .then((result) => {
            if (kernel !== current) return;
            kernel = null;
            releaseLock();
            clearPtys();
            const code =
              typeof result?.code === 'number'
                ? result.code
                : typeof result?.exitCode === 'number'
                  ? result.exitCode
                  : null;
            send({ event: 'exited', data: { code } });
          })
          .catch(() => {});
        return { support, cmdline: typeof created.cmdline === 'string' ? created.cmdline : '' };
      } catch (error) {
        releaseLock();
        throw error;
      }
    } finally {
      booting = false;
    }
  },

  async exec(params) {
    const current = requireKernel();
    const file = typeof params.file === 'string' && params.file ? params.file : 'sh';
    const args = Array.isArray(params.args) ? params.args.map(String) : [];
    const options = {};
    if (typeof params.user === 'string' || typeof params.user === 'number') options.user = params.user;
    const timeout = finiteNumber(params.timeout);
    if (timeout !== undefined) options.timeout = timeout;
    if (params.encoding === 'utf8' || params.encoding === 'buffer') options.encoding = params.encoding;
    const result = await current.exec(file, args, options);
    return {
      exitCode: typeof result?.exitCode === 'number' ? result.exitCode : null,
      signal: typeof result?.signal === 'number' ? result.signal : null,
      stdout: text(result?.stdout),
      stderr: text(result?.stderr),
    };
  },

  async spawn(params) {
    const current = requireKernel();
    const command = typeof params.command === 'string' && params.command.trim() ? params.command : 'sh';
    const args = Array.isArray(params.args) ? params.args.map(String) : [];
    const cols = clampInt(params.cols, 80, 1, 500);
    const rows = clampInt(params.rows, 24, 1, 500);
    const timeout = finiteNumber(params.timeout);
    const options = { cols, rows };
    if (timeout !== undefined) options.timeout = timeout;
    if (typeof params.user === 'string' || typeof params.user === 'number') options.user = params.user;
    const pty = await current.spawn(command, args, options);
    const id = ++ptyCounter;
    ptys.set(id, pty);
    void (async () => {
      try {
        const reader = pty.output.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value?.byteLength) {
            send({ event: 'pty-output', data: { ptyId: id, data: Buffer.from(value).toString('base64') } });
          }
        }
      } catch {
        // The pty ended with an error (the guest exited or the kernel stopped).
      } finally {
        if (ptys.get(id) === pty) {
          ptys.delete(id);
          send({ event: 'pty-exit', data: { ptyId: id } });
        }
      }
    })();
    return { ptyId: id };
  },

  async 'pty-write'(params) {
    const id = typeof params.ptyId === 'number' ? params.ptyId : -1;
    const pty = ptys.get(id);
    if (!pty) return {};
    const data = typeof params.data === 'string' ? params.data : '';
    await pty.write(new Uint8Array(Buffer.from(data, 'base64')));
    return {};
  },

  async 'pty-resize'(params) {
    const id = typeof params.ptyId === 'number' ? params.ptyId : -1;
    const pty = ptys.get(id);
    if (!pty) return {};
    pty.resize(clampInt(params.cols, 80, 1, 500), clampInt(params.rows, 24, 1, 500));
    return {};
  },

  async 'pty-close'(params) {
    const id = typeof params.ptyId === 'number' ? params.ptyId : -1;
    const pty = ptys.get(id);
    if (!pty) return {};
    try {
      await pty.close();
    } catch {
      // Already gone.
    }
    if (ptys.get(id) === pty) {
      ptys.delete(id);
      send({ event: 'pty-exit', data: { ptyId: id } });
    }
    return {};
  },

  async sync(params) {
    const current = requireKernel();
    const timeout = finiteNumber(params.timeout);
    const ok = await current.sync(timeout !== undefined ? { timeout } : {});
    return { ok: Boolean(ok) };
  },

  async stop() {
    const current = kernel;
    stopping = true;
    kernel = null;
    try {
      if (current) {
        try {
          await current.sync({ timeout: 5000 }).catch(() => false);
          await current.stop().catch(() => {});
        } catch {
          // The kernel may already have exited.
        }
      }
      releaseLock();
      clearPtys();
      if (current) send({ event: 'exited', data: { code: null } });
      return {};
    } finally {
      stopping = false;
    }
  },

  async shutdown() {
    await beginShutdown();
    return {};
  },

  async reset(params) {
    if (kernel || booting || stopping) {
      throw Object.assign(new Error('Stop Flaxia Theia before resetting its data disk.'), { code: 'running' });
    }
    const accountId =
      typeof params.accountId === 'string' && params.accountId.trim() ? params.accountId.trim() : currentAccountId;
    if (!accountId) {
      throw Object.assign(new Error('A Theia account id is required to reset the data disk.'), {
        code: 'missing-account',
      });
    }
    const diskName = typeof params.diskName === 'string' && params.diskName.trim() ? params.diskName : currentDiskName;
    const paths = diskPaths(accountId, diskName);
    acquireLock(paths.lockPath);
    try {
      rmSync(paths.diskPath, { force: true });
      rmSync(`${paths.diskPath}.kwsnap`, { force: true });
    } finally {
      releaseLock();
    }
    return {};
  },

  async status() {
    return { running: kernel !== null, pid: process.pid, dataDir };
  },
};

async function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    logStderr('ignored a malformed request line');
    return;
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const id = typeof message.id === 'number' && Number.isFinite(message.id) ? message.id : null;
  if (id === null) return;
  const method = typeof message.method === 'string' ? message.method : '';
  const handler = Object.hasOwn(handlers, method) ? handlers[method] : null;
  if (!handler) {
    send({ id, error: { code: 'method-not-found', message: `Unknown host method: ${method}` } });
    return;
  }
  try {
    const params =
      message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
    const result = await handler(params);
    send({ id, result: result ?? {} });
    if (method === 'shutdown') exitAfterResponse();
  } catch (error) {
    send({ id, error: serializeError(error) });
  }
}

process.on('exit', () => {
  releaseLock();
});
process.on('SIGTERM', () => {
  void shutdown();
});
process.on('SIGINT', () => {
  void shutdown();
});
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  logStderr(`unhandled rejection: ${detail}`);
});

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  void handleLine(line);
});
input.on('close', () => {
  void shutdown();
});
