/**
 * Vercel entry for /api/auth?action=login | logout | logout-all | session.
 * Logic and tests live in _lib/routes/auth.ts; this file only wires production dependencies.
 * (The Web-standard GET/POST export form is confirmed in the deploy test, plan step 2.)
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makeAuthHandler } from './_lib/routes/auth.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makeAuthHandler({
        config: {
          username: ctx.env.username,
          passwordHash: ctx.env.passwordHash,
          sessionSecret: ctx.env.sessionSecret,
          allowedOrigins: ctx.env.allowedOrigins,
        },
        store: ctx.store,
        counters: ctx.counters,
        ring: ctx.ring,
        now: ctx.now,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'auth', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const GET = handle;
export const POST = handle;
