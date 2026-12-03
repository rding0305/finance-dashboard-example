/**
 * Vercel entry for /api/sync: the Refresh button (session, at most once per 2 minutes).
 * Logic and tests: _lib/routes/syncRoutes.ts.
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makeRefreshHandler } from './_lib/routes/syncRoutes.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makeRefreshHandler({
        config: { sessionSecret: ctx.env.sessionSecret, allowedOrigins: ctx.env.allowedOrigins },
        store: ctx.store,
        now: ctx.now,
        sync: () => ({
          store: ctx.store,
          plaid: ctx.plaid(),
          locks: ctx.locks,
          ring: ctx.ring,
          now: ctx.now,
        }),
        counters: ctx.counters,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'sync', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const POST = handle;
export const GET = handle;
