// End-to-end test for the Wisp Worker, run against a real local workerd.
//
//   node --test --experimental-strip-types tests/wisp-e2e.mjs
//
// Requires outbound internet access to `example.com:80` on CI runners / local
// dev machines. The test spawns `wrangler dev --local` on 127.0.0.1 (port
// WISP_E2E_PORT or 8791), authenticates with a real signed ticket, and speaks
// the Wisp v1 protocol over the WebSocket to verify that a TCP stream is
// actually proxied and returns `HTTP/1.1 200` from example.com.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = process.env.WISP_E2E_PORT ?? '8791';
const SECRET = 'e2e-wisp-secret';
const ORIGIN = 'http://localhost:8793';
const WISP_URL = `ws://127.0.0.1:${PORT}/`;

const PACKET_CONNECT = 0x01;
const PACKET_DATA = 0x02;
const PACKET_CONTINUE = 0x03;
const PACKET_CLOSE = 0x04;

const { createWispTicket } = await import('../shared/wisp-ticket.ts');

let worker = null;
let workerLog = '';
let ticket = '';

function wranglerBinary() {
  const candidates = [
    join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    join(ROOT, 'node_modules', '.bin', 'wrangler'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('wrangler CLI not found under node_modules');
}

function workerGroupAlive() {
  if (!worker || !worker.pid) return false;
  if (process.platform === 'win32') return worker.exitCode === null && worker.signalCode === null;
  try {
    process.kill(-worker.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalWorker(signal) {
  if (!worker || !worker.pid) return;
  if (worker.exitCode !== null || worker.signalCode !== null) {
    if (!workerGroupAlive()) return;
  }
  try {
    if (process.platform !== 'win32') process.kill(-worker.pid, signal);
    else worker.kill(signal);
  } catch {
    try {
      worker.kill(signal);
    } catch {
      // already gone
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForWorkerShutdown(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const childExited = !worker || worker.exitCode !== null || worker.signalCode !== null;
    if (childExited && !workerGroupAlive()) return true;
    await sleep(100);
  }
  return false;
}

async function stopWorker() {
  if (!worker) return;
  signalWorker('SIGTERM');
  const stopped = await waitForWorkerShutdown(5000);
  if (!stopped) {
    signalWorker('SIGKILL');
    await waitForWorkerShutdown(2000);
  }
  worker = null;
}

function startWorker() {
  return new Promise((resolve, reject) => {
    const args = [
      wranglerBinary(),
      'dev',
      '--config',
      'wisp-worker/wrangler.toml',
      '--local',
      '--ip',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--var',
      'ENVIRONMENT:test',
      '--var',
      `WISP_ALLOWED_ORIGINS:${ORIGIN}`,
      '--var',
      `WISP_TICKET_SECRET:${SECRET}`,
    ];
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    worker = child;
    workerLog = '';
    child.stdout?.on('data', (chunk) => {
      workerLog += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      workerLog += chunk.toString();
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      // Only treat an early exit as fatal here; normal teardown happens later.
      if (!workerLog.includes('Ready on')) {
        // The readiness poll will surface the captured log if the worker dies.
        workerLog += `\n[wisp-e2e] wrangler exited early code=${code} signal=${signal}\n`;
      }
    });
    resolve(child);
  });
}

async function waitForHealth() {
  const deadline = Date.now() + 60_000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) {
      throw new Error(`wrangler exited before /health was ready\n${workerLog}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        const body = await response.json();
        if (body?.ok === true) return;
      }
      lastError = new Error(`/health returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`wisp worker did not become healthy: ${lastError?.message ?? 'timeout'}\n${workerLog}`);
}

function expectUpgradeRejected(url, headers, expectedStatus) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      if (error) reject(error);
      else resolve();
    };
    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode;
      res.resume();
      if (status === expectedStatus) finish();
      else finish(new Error(`expected HTTP ${expectedStatus}, got ${status}`));
    });
    ws.once('open', () => finish(new Error('expected WebSocket upgrade to be rejected')));
    ws.once('error', (error) => finish(error));
    ws.on('error', () => {});
  });
}

async function openClient(headers) {
  const url = `${WISP_URL}?ticket=${encodeURIComponent(ticket)}`;
  const ws = new WebSocket(url, { headers });
  ws.binaryType = 'nodebuffer';
  const pending = [];
  const waiters = [];
  let closedReason = null;

  const opened = new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      reject(new Error(`WebSocket upgrade failed with HTTP ${res.statusCode}`));
    });
  });

  ws.on('message', (data) => {
    const bytes = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : ArrayBuffer.isView(data)
          ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
          : Buffer.from(data);
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(bytes);
    } else {
      pending.push(bytes);
    }
  });
  ws.on('close', (code, reason) => {
    closedReason = `WebSocket closed (code=${code}, reason=${reason?.toString() || ''})`;
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(new Error(closedReason));
    }
  });
  ws.on('error', (error) => {
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  });

  function nextMessage(timeoutMs) {
    const queued = pending.shift();
    if (queued) return Promise.resolve(queued);
    if (closedReason) return Promise.reject(new Error(closedReason));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
        reject(new Error(`timed out after ${timeoutMs}ms waiting for a WebSocket message`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }

  await opened;
  return { ws, nextMessage, close: () => ws.close() };
}

function parseFrame(bytes) {
  if (bytes.length < 5) throw new Error(`Wisp frame too short: ${bytes.length} bytes`);
  return {
    type: bytes[0],
    streamId: bytes.readUInt32LE(1),
    payload: bytes.subarray(5),
  };
}

function encodeConnectPayload(hostname, port = 80) {
  const host = Buffer.from(hostname, 'utf8');
  const payload = Buffer.alloc(3 + host.length);
  payload[0] = 1; // WISP_STREAM_TCP
  payload.writeUInt16LE(port, 1);
  host.copy(payload, 3);
  return payload;
}

function encodeFrame(type, streamId, payload) {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeUInt32LE(streamId, 1);
  return Buffer.concat([header, payload]);
}

describe('Wisp Worker E2E (workerd over wrangler dev)', () => {
  before(async () => {
    ticket = (await createWispTicket(SECRET, 'e2e-user', { ttlSeconds: 300 })).ticket;
    await startWorker();
    try {
      await waitForHealth();
    } catch (error) {
      console.error(workerLog);
      await stopWorker();
      throw error;
    }
  });

  after(async () => {
    await stopWorker();
  });

  it('rejects a bogus ticket with 401', { timeout: 30_000 }, async () => {
    await expectUpgradeRejected(`${WISP_URL}?ticket=bogus`, { Origin: ORIGIN }, 401);
  });

  it('rejects a disallowed Origin with 403', { timeout: 30_000 }, async () => {
    await expectUpgradeRejected(`${WISP_URL}?ticket=${ticket}`, { Origin: 'https://evil.example' }, 403);
  });

  it('rejects a missing Origin with 403', { timeout: 30_000 }, async () => {
    await expectUpgradeRejected(`${WISP_URL}?ticket=${ticket}`, {}, 403);
  });

  it('proxies a real TCP stream to example.com:80', { timeout: 90_000 }, async () => {
    const client = await openClient({ Origin: ORIGIN });
    try {
      // Server handshake: 9-byte CONTINUE on stream 0 granting 64 packets.
      const handshake = await client.nextMessage(20_000);
      assert.equal(handshake.length, 9, 'opening CONTINUE must be a 9-byte frame');
      const handshakeFrame = parseFrame(handshake);
      assert.equal(handshakeFrame.type, PACKET_CONTINUE);
      assert.equal(handshakeFrame.streamId, 0);
      assert.equal(handshakeFrame.payload.readUInt32LE(0), 64);

      // Stream 1: CONNECT example.com:80 then DATA containing an HTTP request.
      client.ws.send(encodeFrame(PACKET_CONNECT, 1, encodeConnectPayload('example.com', 80)));
      client.ws.send(
        encodeFrame(
          PACKET_DATA,
          1,
          Buffer.from('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n', 'utf8'),
        ),
      );

      const deadline = Date.now() + 20_000;
      const responseParts = [];
      let responseText = '';
      let matched = false;
      while (Date.now() < deadline) {
        const remaining = Math.max(1, deadline - Date.now());
        const message = await client.nextMessage(remaining);
        const frame = parseFrame(message);
        if (frame.streamId !== 1) continue;
        if (frame.type === PACKET_CLOSE) {
          throw new Error(`stream 1 closed before an HTTP response (reason=0x${frame.payload[0]?.toString(16)})`);
        }
        if (frame.type !== PACKET_DATA) continue;
        responseParts.push(Buffer.from(frame.payload));
        responseText = Buffer.concat(responseParts).toString('utf8');
        if (
          responseText.includes('HTTP/1.1 200') ||
          (responseText.includes('HTTP/1.') && responseText.includes('200 OK'))
        ) {
          matched = true;
          break;
        }
      }
      const responseBytes = Buffer.concat(responseParts).length;
      assert.ok(responseBytes > 0, 'expected at least one DATA byte from the proxied TCP stream');
      assert.ok(
        matched,
        `expected HTTP 200 response from example.com, received: ${JSON.stringify(responseText.slice(0, 200))}`,
      );
    } finally {
      client.close();
    }
  });
});
