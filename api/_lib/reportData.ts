/**
 * Gathers everything a report's facts bundle is built from (src/lib/reportFacts.ts) out of the
 * store: 13 months of transactions, accounts, each owner's budgets, plans, the Log, settings and
 * the last report of the same kind (for follow-up).
 *
 * `asOf` rebuilds the bundle for an earlier day, to update a report written then: the same period
 * and dates, with everything noted or recategorized since. Balances are always today's. The report
 * being updated (same period) is never its own "last report".
 */
import { todayIn } from '../../src/lib/dates.js';
import { logRecordSchema } from '../../src/lib/log.js';
import { accountRecordSchema, txnRecordSchema } from '../../src/lib/plaidSchemas.js';
import { planRecordSchema } from '../../src/lib/plans.js';
import {
  budgetStartMonth,
  buildFacts,
  factsMonths,
  factsPeriod,
  type Facts,
} from '../../src/lib/reportFacts.js';
import { reportRecordSchema, type ReportKind } from '../../src/lib/reports.js';
import { budgetsForMonths } from './budgets.js';
import { lotRecordSchema, watchRecordSchema } from '../../src/lib/shares.js';
import { quoteRecordSchema } from './quotes.js';
import { readSettings } from './settings.js';
import type { RecordStore } from './store.js';

export async function gatherFacts(
  store: RecordStore,
  kind: ReportKind,
  now: Date,
  asOf?: string,
): Promise<Facts> {
  const today = asOf ?? todayIn(now);
  const period = factsPeriod(kind, today);
  const months = factsMonths(today);
  const [settings, accounts, transactions, budgets, plans, log, reports, lots, watchlist, quotes] =
    await Promise.all([
      readSettings(store),
      store.list('account', accountRecordSchema),
      store.list('txn', txnRecordSchema, { months }),
      // And the month a suggested budget change would start, which may be next month.
      budgetsForMonths(store, [...new Set([...months, budgetStartMonth(today)])]),
      store.list('plan', planRecordSchema),
      store.list('log', logRecordSchema),
      store.list('report', reportRecordSchema),
      store.list('lot', lotRecordSchema),
      store.list('watch', watchRecordSchema),
      store.list('quote', quoteRecordSchema),
    ]);
  // Rebuilt for an earlier day: nothing after it, so the numbers are that day's.
  const asOfTxns = asOf ? transactions.filter((t) => t.data.plaid.date <= today) : transactions;
  const lastReport =
    reports
      .filter(
        (r) =>
          r.data.content.kind === kind &&
          todayIn(new Date(r.data.createdAt)) <= today &&
          !(r.data.period.from === period.from && r.data.period.to === period.to),
      )
      .sort((a, b) => b.data.createdAt.localeCompare(a.data.createdAt))[0] ?? null;
  return buildFacts({
    kind,
    today,
    now,
    people: settings.people,
    categories: settings.categories,
    accounts,
    transactions: asOfTxns,
    budgetsByOwner: budgets.limits,
    budgetMoves: budgets.moves,
    plans,
    log,
    unusualThresholdCents: settings.unusualThresholdCents,
    savingsOrders: settings.savingsOrders,
    lastReport,
    savingTargetCents: settings.savingTargetCents,
    shares: { lots, watchlist, quotes: quotes.map((q) => q.data) },
  });
}
