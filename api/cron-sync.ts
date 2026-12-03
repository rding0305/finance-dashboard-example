/**
 * Vercel entry for /api/cron-sync: the nightly sync of every bank (schedule in vercel.json).
 * Vercel sends `Authorization: Bearer <CRON_SECRET>`. Logic and tests: _lib/routes/syncRoutes.ts.
 */
import { getContext } from './_lib/context.js';
import { errors, type Handler } from './_lib/http.js';
import { errorFields, log } from './_lib/log.js';
import { makeCronSyncHandler } from './_lib/routes/syncRoutes.js';
import { recordId } from './_lib/crypto.js';
import { fetchFactorFile, refreshFactorsWithin } from './_lib/factors.js';
import { quotePortsFromEnv, REFRESH_TIME_BUDGET_MS, refreshShares } from './_lib/quotes.js';
import { savePaperRecord } from './_lib/paper.js';
import { saveSnapshot, upgradeMonthEnds } from './_lib/snapshots.js';

/** The nightly run skips any stock fetched in the last 6 hours (a Refresh earlier that evening). */
const NIGHTLY_MIN_AGE_MS = 6 * 60 * 60 * 1000;

let handler: Handler | undefined;

async function handle(req: Request): Promise<Response> {
  try {
    if (!handler) {
      const ctx = await getContext();
      handler = makeCronSyncHandler({
        cronSecret: process.env['CRON_SECRET'] ?? '',
        sync: () => ({
          store: ctx.store,
          plaid: ctx.plaid(),
          locks: ctx.locks,
          ring: ctx.ring,
          now: ctx.now,
        }),
        prices: async () => {
          const ports = quotePortsFromEnv(process.env, { counters: ctx.counters, now: ctx.now });
          // The market factors residual momentum reads come first: the stocks fetched below use
          // them, and the market's return is one price request, which the stocks would leave no
          // allowance for. Given up on after a few seconds, and the wait comes out of the time
          // the stocks get, so a slow source can't cost the run its month-end.
          const started = Date.now();
          await refreshFactorsWithin({
            store: ctx.store,
            now: ctx.now,
            factorFile: () => fetchFactorFile(),
            prices: ports.prices,
          });
          return refreshShares(
            {
              store: ctx.store,
              now: ctx.now,
              ...ports,
              quoteId: (ticker) => recordId(ctx.ring, 'quote', ticker),
            },
            NIGHTLY_MIN_AGE_MS,
            REFRESH_TIME_BUDGET_MS - (Date.now() - started),
          );
        },
        snapshot: async () => {
          const deps = {
            store: ctx.store,
            now: ctx.now,
            snapshotId: (month: string) => recordId(ctx.ring, 'snapshot', month),
          };
          const saved = await saveSnapshot(deps);
          // Then bring last month's to its last close, for the stocks fetched since, and work
          // the paper record out again from every month-end.
          const upgraded = await upgradeMonthEnds(deps);
          const paper = await savePaperRecord(deps);
          return { ...saved, ...upgraded, paperMonths: paper.months };
        },
      });
    }
  } catch (error) {
    log.error('startup.failed', { route: 'cron-sync', ...errorFields(error) });
    return errors.internal();
  }
  return handler(req);
}

export const GET = handle;
export const POST = handle;
