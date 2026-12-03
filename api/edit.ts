/**
 * Vercel entry for POST /api/edit/:action (session + origin). Logic and tests: _lib/routes/edit.ts.
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { recordId } from './_lib/crypto.js';
import { fetchFactorFile } from './_lib/factors.js';
import { makeEditHandler } from './_lib/routes/edit.js';
import { quotePortsFromEnv } from './_lib/quotes.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makeEditHandler({
        config: { sessionSecret: ctx.env.sessionSecret, allowedOrigins: ctx.env.allowedOrigins },
        store: ctx.store,
        now: ctx.now,
        importedTxnId: (externalId) => recordId(ctx.ring, 'txn', externalId),
        shares: {
          ...quotePortsFromEnv(process.env, { counters: ctx.counters, now: ctx.now }),
          quoteId: (ticker) => recordId(ctx.ring, 'quote', ticker),
          snapshotId: (month) => recordId(ctx.ring, 'snapshot', month),
          factorFile: () => fetchFactorFile(),
        },
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'edit', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const POST = handle;
export const GET = handle;
