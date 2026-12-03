/**
 * /api/auth?action=login | logout | logout-all | session
 * (vercel.json rewrites /api/auth/:action to this function.)
 */
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { recordId, type Keyring } from '../crypto.js';
import {
  errors,
  failed,
  hasAllowedOrigin,
  hasValidSession,
  json,
  parseJsonBody,
  withErrorHandling,
  type Handler,
} from '../http.js';
import { log } from '../log.js';
import { checkCredentials, type CompareFn } from '../password.js';
import type { Counters } from '../rateLimit.js';
import { clearSessionCookieHeader, createSessionToken, sessionCookieHeader } from '../session.js';
import { bumpSessionEpoch, readSettings } from '../settings.js';
import type { RecordStore } from '../store.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 5;
const MAX_FAILURES_TOTAL = 20;
const GLOBAL_KEY = 'login:all';

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  // bcrypt only uses the first 72 bytes; longer input is rejected rather than silently truncated.
  password: z
    .string()
    .min(1)
    .refine((p) => new TextEncoder().encode(p).length <= 72, 'Too long'),
});

export interface AuthDeps {
  config: {
    username: string;
    passwordHash: string;
    sessionSecret: Uint8Array;
    /** Exact origins our pages are served from (see parseServerEnv). */
    allowedOrigins: readonly string[];
  };
  store: RecordStore;
  counters: Counters;
  ring: Keyring;
  now: () => Date;
  compare?: CompareFn;
}

/**
 * The client address as Vercel's edge reports it. X-Forwarded-For is deliberately ignored: outside
 * Vercel a client could set it to rotate through per-IP buckets. Requests without x-real-ip share
 * one bucket, which only makes the limit stricter.
 */
function clientIp(req: Request): string | null {
  // An empty value carries no address; treat it like a missing header.
  const value = req.headers.get('x-real-ip')?.trim();
  return value === undefined || value === '' ? null : value;
}

function tooMany(resetAt: Date, now: Date, ipKnown: boolean): Response {
  const retryAfter = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
  // ipKnown (never the address) shows whether per-IP limiting works or everyone shares a bucket.
  log.warn('login.rate_limited', { ipKnown });
  return json(
    429,
    { error: 'Too many attempts. Try again later.' },
    { 'retry-after': String(retryAfter) },
  );
}

export function makeAuthHandler(deps: AuthDeps): Handler {
  const compare = deps.compare ?? ((pw: string, hash: string) => bcrypt.compare(pw, hash));
  const session = { sessionSecret: deps.config.sessionSecret, store: deps.store, now: deps.now };

  async function login(req: Request): Promise<Response> {
    const body = await parseJsonBody(req, loginSchema);
    if (failed(body)) return body.response;

    // Reserve a slot before the bcrypt check, so a burst of parallel requests can't all get
    // through. A blocked address stops here without touching the shared counter.
    const now = deps.now();
    const address = clientIp(req);
    const ipKnown = address !== null;
    const ipKey = `login:ip:${recordId(deps.ring, 'ratelimit', address ?? 'unknown')}`;
    const ip = await deps.counters.hit(ipKey, WINDOW_MS, now);
    if (ip.count > MAX_FAILURES_PER_IP) return tooMany(ip.resetAt, now, ipKnown);
    const all = await deps.counters.hit(GLOBAL_KEY, WINDOW_MS, now);
    if (all.count > MAX_FAILURES_TOTAL) {
      await deps.counters.undo(ipKey, now);
      return tooMany(all.resetAt, now, ipKnown);
    }

    const ok = await checkCredentials(body.data, deps.config, compare);
    if (!ok) {
      log.warn('login.failed', { ipKnown });
      return json(401, { error: 'Wrong username or password.' });
    }

    // Only failures count: give back the reserved slots.
    await Promise.all([deps.counters.undo(ipKey, now), deps.counters.undo(GLOBAL_KEY, now)]);
    const { sessionEpoch } = await readSettings(deps.store);
    const token = await createSessionToken(deps.config.sessionSecret, sessionEpoch, now);
    log.info('login.ok');
    return json(200, { ok: true }, { 'set-cookie': sessionCookieHeader(token) });
  }

  return withErrorHandling('auth', async (req) => {
    const action = new URL(req.url).searchParams.get('action');

    if (action === 'session') {
      if (req.method !== 'GET') return errors.method('GET');
      return (await hasValidSession(req, session))
        ? json(200, { authenticated: true })
        : errors.unauthorized();
    }

    if (action !== 'login' && action !== 'logout' && action !== 'logout-all')
      return errors.notFound();
    if (req.method !== 'POST') return errors.method('POST');
    if (!hasAllowedOrigin(req, deps.config.allowedOrigins)) return errors.badOrigin();

    if (action === 'login') return login(req);

    if (action === 'logout') {
      return json(200, { ok: true }, { 'set-cookie': clearSessionCookieHeader() });
    }

    // logout-all
    if (!(await hasValidSession(req, session))) return errors.unauthorized();
    await bumpSessionEpoch(deps.store);
    log.info('logout.everywhere');
    return json(200, { ok: true }, { 'set-cookie': clearSessionCookieHeader() });
  });
}
