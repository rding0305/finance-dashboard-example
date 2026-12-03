/**
 * Two ways to sync every bank besides webhooks:
 *
 * - /api/cron-sync: Vercel's nightly cron (08:00 UTC). Vercel sends `Authorization: Bearer
 *   <CRON_SECRET>`; anything else is refused. Runs inline, so the cron run's log shows the result.
 * - /api/sync: the Refresh button. Needs a session and our Origin, runs at most once per
 *   2 minutes, and waits for the sync so it can report how many transactions changed.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  errors,
  hasAllowedOrigin,
  hasValidSession,
  json,
  withErrorHandling,
  type Handler,
} from '../http.js';
import { errorFields, log } from '../log.js';
import type { RefreshTally } from '../quotes.js';
import type { Counters } from '../rateLimit.js';
import type { RecordStore } from '../store.js';
import { syncAll, type SyncDeps, type SyncTally } from '../sync.js';

/** Constant-time comparison of two secrets of any length (hashing equalizes the lengths). */
function sameSecret(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function makeCronSyncHandler(deps: {
  cronSecret: string;
  sync: () => SyncDeps;
  /** Shares prices, refreshed after the banks; a failure here never fails the bank sync. */
  prices?: () => Promise<RefreshTally>;
  /** The month-end snapshot, saved after the prices; a failure here fails nothing else. */
  snapshot?: () => Promise<{ stocks: number; upgraded?: number }>;
}): Handler {
  if (deps.cronSecret.length < 32) throw new Error('CRON_SECRET must be at least 32 characters');
  const expected = `Bearer ${deps.cronSecret}`;
  return withErrorHandling('cron-sync', async (req) => {
    if (req.method !== 'GET') return errors.method('GET');
    const auth = req.headers.get('authorization');
    if (auth === null || !sameSecret(auth, expected)) {
      log.warn('cron.rejected');
      return errors.unauthorized();
    }
    const tally = await syncAll(deps.sync());
    log.info('cron.done', tally);
    if (deps.prices) {
      try {
        log.info('cron.prices', { ...(await deps.prices()) });
      } catch (error) {
        log.error('cron.prices_failed', errorFields(error));
      }
    }
    if (deps.snapshot) {
      try {
        log.info('cron.snapshot', { ...(await deps.snapshot()) });
      } catch (error) {
        log.error('cron.snapshot_failed', errorFields(error));
      }
    }
    return json(200, { ok: true, ...tally });
  });
}

const REFRESH_WINDOW_MS = 2 * 60 * 1000;

/** What the Refresh button reports: counts only, nothing about any bank or transaction. */

export function refreshReply(tally: SyncTally) {
  return {
    ok: true,
    changed: tally.written + tally.removed,
    needsReconnect: tally.reconnect,
    failed: tally.failed + tally.error,
  };
}

const REFRESH_KEY = 'refresh:all';

export function makeRefreshHandler(deps: {
  config: { sessionSecret: Uint8Array; allowedOrigins: readonly string[] };
  /** For the session check, which must not depend on Plaid being configured. */
  store: RecordStore;
  now: () => Date;
  /** Built only after the caller is authenticated (it creates the Plaid client). */
  sync: () => SyncDeps;
  counters: Counters;
}): Handler {
  const session = { sessionSecret: deps.config.sessionSecret, store: deps.store, now: deps.now };
  return withErrorHandling('sync', async (req) => {
    if (req.method !== 'POST') return errors.method('POST');
    if (!hasAllowedOrigin(req, deps.config.allowedOrigins)) return errors.badOrigin();
    if (!(await hasValidSession(req, session))) return errors.unauthorized();

    const now = deps.now();
    const window = await deps.counters.hit(REFRESH_KEY, REFRESH_WINDOW_MS, now);
    if (window.count > 1) {
      const retryAfter = Math.max(1, Math.ceil((window.resetAt.getTime() - now.getTime()) / 1000));
      return json(
        429,
        { error: 'Refreshed a moment ago. Try again in a couple of minutes.' },
        { 'retry-after': String(retryAfter) },
      );
    }
    // Waits for the sync (seconds for a household's banks) so the button can say what changed.
    const tally = await syncAll(deps.sync());
    log.info('refresh.done', tally);
    return json(200, refreshReply(tally));
  });
}
