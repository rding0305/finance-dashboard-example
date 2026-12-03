/**
 * Vercel entry for GET /api/data (session required). Logic and tests: _lib/routes/data.ts.
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makeDataHandler } from './_lib/routes/data.js';
import { quotePortsFromEnv } from './_lib/quotes.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      const ports = quotePortsFromEnv(process.env);
      handler = makeDataHandler({
        config: {
          sessionSecret: ctx.env.sessionSecret,
          plaidEnv: process.env['PLAID_ENV'] === 'production' ? 'production' : 'sandbox',
          sharesSetup: { prices: ports.prices !== null, earnings: ports.earnings !== null },
        },
        store: ctx.store,
        now: ctx.now,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'data', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const GET = handle;
export const POST = handle;
