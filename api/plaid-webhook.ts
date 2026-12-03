/**
 * Vercel entry for /api/plaid-webhook (called by Plaid, verified, no session).
 * Logic and tests live in _lib/routes/plaidWebhook.ts; this file only wires production dependencies.
 */
import { waitUntil } from '@vercel/functions';
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makePlaidWebhookHandler } from './_lib/routes/plaidWebhook.js';
import { WebhookKeyCache } from './_lib/webhookVerify.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      // Lives as long as the warm instance, so keys are fetched once per key id, not per webhook.
      const keys = new WebhookKeyCache((kid) => ctx.plaid().getWebhookKey(kid), ctx.now);
      handler = makePlaidWebhookHandler({
        store: ctx.store,
        ring: ctx.ring,
        plaid: ctx.plaid,
        locks: ctx.locks,
        now: ctx.now,
        getKey: (kid) => keys.get(kid),
        background: waitUntil,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'plaid-webhook', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const POST = handle;
export const GET = handle;
