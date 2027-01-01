// Cloudflare Worker entrypoint for `flaxia-wisp` (docs/wisp.md).
//
// Routes:
//   GET  /health            -> JSON health check
//   GET  /                  -> Wisp v1 WebSocket upgrade (requires ?ticket=)
//   *    /llm/<provider>/…  -> experimental LLM API forwarder (see llm.ts)
//
// Tickets are verified with the shared HMAC secret (WISP_TICKET_SECRET) before
// any WebSocket upgrade; tickets and provider keys are never logged.

import { connect } from 'cloudflare:sockets';
import { verifyWispTicket } from '../../shared/wisp-ticket.ts';
import { handleLlmRequest, type WispWorkerEnv } from './llm.ts';
import { applyCorsHeaders, isAllowedOrigin, preflightHeaders } from './origin.ts';
import { socketMessageBytes } from './socket-message.ts';
import { createWispSession, type WispConnectParams, type WispSocket } from './wisp.ts';

export type Env = WispWorkerEnv;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function connectTcp({ hostname, port }: WispConnectParams): WispSocket {
  const socket = connect({ hostname, port });
  return {
    readable: socket.readable as ReadableStream<Uint8Array>,
    writable: socket.writable as WritableStream<Uint8Array>,
    opened: socket.opened as Promise<unknown>,
    close: () => socket.close(),
  };
}

async function handleWebSocket(request: Request, env: Env): Promise<Response> {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return json({ error: 'upgrade_required' }, 426);
  }
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin, env)) return json({ error: 'origin_forbidden' }, 403);
  const secret = env.WISP_TICKET_SECRET;
  if (!secret) return json({ error: 'wisp_ticket_unconfigured' }, 503);
  const url = new URL(request.url);
  const ticket = url.searchParams.get('ticket');
  if (!ticket) return json({ error: 'wisp_unauthorized' }, 401);
  const verified = await verifyWispTicket(secret, ticket);
  if (!verified) return json({ error: 'wisp_unauthorized' }, 401);
  // userId is authenticated but intentionally not logged; it is available for
  // future per-account quota coordination (docs/wisp.md §5).

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  try {
    // Workers defaults binary WebSocket frames to Blob (WHATWG binaryType);
    // ask for ArrayBuffer and still normalize Blob below in case a runtime or
    // client delivers either representation.
    server.binaryType = 'arraybuffer';
  } catch {
    // binaryType is not writable in every runtime; socketMessageBytes handles Blob.
  }

  const session = createWispSession({
    send: (packet) => {
      server.send(packet);
    },
    connect: connectTcp,
  });

  let chain = Promise.resolve();
  server.addEventListener('message', (event) => {
    const data: unknown = event.data;
    // Blob -> ArrayBuffer conversion is async; await inside the same chain so
    // CONNECT and DATA frames from the guest stay in arrival order.
    chain = chain
      .then(async () => {
        const bytes = await socketMessageBytes(data);
        if (bytes) session.handleMessage(bytes);
      })
      .catch(() => {});
  });
  const cleanup = (): void => {
    session.closeAll();
  };
  server.addEventListener('close', cleanup);
  server.addEventListener('error', cleanup);

  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return json({ ok: true, service: 'flaxia-wisp' }, 200);
    }
    if (url.pathname === '/') {
      return handleWebSocket(request, env);
    }
    if (url.pathname === '/llm' || url.pathname.startsWith('/llm/')) {
      return handleLlmRequest(request, env);
    }
    const origin = request.headers.get('Origin');
    const corsOrigin = isAllowedOrigin(origin, env) ? origin : null;
    if (corsOrigin && request.method.toUpperCase() === 'OPTIONS') {
      return new Response(null, { status: 204, headers: preflightHeaders(corsOrigin) });
    }
    const missing = json({ error: 'not_found' }, 404);
    if (corsOrigin) applyCorsHeaders(missing.headers, corsOrigin);
    return missing;
  },
};
