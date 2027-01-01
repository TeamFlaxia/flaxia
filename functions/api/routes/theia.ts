// Wisp ticket issuance for Theia (docs/wisp.md §4 and §10).
//
// The main Flaxia app signs a short-lived ticket bound to the signed-in user.
// The Wisp Worker verifies it with the shared WISP_TICKET_SECRET binding.

import { Hono } from 'hono';
import { createWispTicket, WISP_TICKET_DEFAULT_TTL_SECONDS } from '../../../shared/wisp-ticket.ts';
import { checkRateLimit } from '../../lib/rate-limit.ts';
import { requireAuth } from '../helpers.ts';
import { type Bindings, bindingsFromContext, type Variables } from '../types.ts';

const theia = new Hono<{ Bindings: Bindings; Variables: Variables }>();

theia.post('/wisp-ticket', requireAuth, async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const env = bindingsFromContext(c);
  const secret = env.WISP_TICKET_SECRET;
  if (!secret) return c.json({ error: 'wisp_ticket_unconfigured' }, 503);

  const allowed = await checkRateLimit(env.CACHE, `theia:wisp-ticket:${user.id}`, {
    maxRequests: 30,
    windowSeconds: 60,
    failureMode: 'closed',
  }).catch(() => false);
  if (!allowed) return c.json({ error: 'theia_rate_limited' }, 429);

  // The ticket lives for the whole workspace session: Theia embeds it in the
  // Wisp server URL at kernel boot and unkernel's Wisp client reconnects with
  // that same URL (no ticket-refresh hook). Issuance stays rate-limited and
  // user-bound; the Worker still verifies origin and applies egress policy.
  const { ticket, expiresAt } = await createWispTicket(secret, user.id, {
    ttlSeconds: WISP_TICKET_DEFAULT_TTL_SECONDS,
  });
  return c.json({
    ticket,
    expiresAt,
    ttlSeconds: WISP_TICKET_DEFAULT_TTL_SECONDS,
    wispUrl: env.WISP_URL ?? 'wss://wisp.flaxia.app/',
    llmBaseUrl: env.WISP_LLM_URL ?? 'https://wisp.flaxia.app/llm',
  });
});

export default theia;
