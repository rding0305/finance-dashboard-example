/**
 * Vercel entry for /api/plaid-link?action=create | update | exchange | reconnected | remove.
 * Logic and tests live in _lib/routes/plaidLink.ts; this file only wires production dependencies.
 */
import { waitUntil } from '@vercel/functions';
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { parseRedirectUri } from './_lib/plaid.js';
import { makePlaidLinkHandler } from './_lib/routes/plaidLink.js';

let handler: Handler | undefined;

/** PLAID_REDIRECT_URI if valid; a set-but-invalid value is ignored (pop-up sign-in) and logged. */
function redirectUriFromEnv(allowedOrigins: readonly string[]): string | undefined {
  const raw = process.env['PLAID_REDIRECT_URI'];
  const uri = parseRedirectUri(raw, allowedOrigins);
  if (raw && !uri) log.warn('plaid.redirect_uri_ignored', {});
  return uri ?? undefined;
}

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makePlaidLinkHandler({
        config: {
          sessionSecret: ctx.env.sessionSecret,
          allowedOrigins: ctx.env.allowedOrigins,
          webhookUrl: `${ctx.env.publicOrigin}/api/plaid-webhook`,
          redirectUri: redirectUriFromEnv(ctx.env.allowedOrigins),
          plaidEnv: process.env['PLAID_ENV'] === 'production' ? 'production' : 'sandbox',
        },
        store: ctx.store,
        ring: ctx.ring,
        plaid: ctx.plaid,
        locks: ctx.locks,
        now: ctx.now,
        background: waitUntil,
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'plaid-link', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const POST = handle;
export const GET = handle;
