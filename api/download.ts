/**
 * Vercel entry for GET /api/download/:action (export or backup; session required).
 * Logic and tests: _lib/routes/download.ts.
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makeDownloadHandler } from './_lib/routes/download.js';

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makeDownloadHandler({
        config: { sessionSecret: ctx.env.sessionSecret },
        store: ctx.store,
        now: ctx.now,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'download', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const GET = handle;
export const POST = handle;
