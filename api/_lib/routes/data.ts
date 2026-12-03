/**
 * GET /api/data?months=YYYY-MM,YYYY-MM: everything the app shows, in one read. Needs a session.
 * Without `months`, returns this month and last month (New York time).
 *
 * Built field by field from the stored records, so secrets (access tokens, cursors, Plaid ids)
 * can't leak through a spread, and validated against the shared schema before it's sent.
 */
import {
  dataResponseSchema,
  MAX_MONTHS_PER_READ,
  type DataResponse,
} from '../../../src/lib/dataSchemas.js';
import { addMonths, isMonth, monthOf, todayIn } from '../../../src/lib/dates.js';
import { accountRecordSchema, txnRecordSchema } from '../../../src/lib/plaidSchemas.js';
import { logRecordSchema } from '../../../src/lib/log.js';
import { reportRecordSchema } from '../../../src/lib/reports.js';
import { planRecordSchema } from '../../../src/lib/plans.js';
import { ruleRecordSchema } from '../../../src/lib/rules.js';
import { lotRecordSchema, watchRecordSchema } from '../../../src/lib/shares.js';
import { readPaperRecord } from '../paper.js';
import { quoteRecordSchema } from '../quotes.js';
import { snapshotMonthsSent, snapshotRecordSchema } from '../../../src/lib/snapshots.js';
import { budgetsForMonths } from '../budgets.js';
import { householdLimits, jointBudgetInUse } from '../../../src/lib/budget.js';
import { errors, hasValidSession, json, withErrorHandling, type Handler } from '../http.js';
import { itemRecordSchema } from '../items.js';
import { readLastBackupAt, readSettings } from '../settings.js';
import type { RecordStore } from '../store.js';

export interface DataDeps {
  config: {
    sessionSecret: Uint8Array;
    plaidEnv: 'sandbox' | 'production';
    /** Whether the Shares price and earnings sources are configured. */
    sharesSetup?: { prices: boolean; earnings: boolean };
  };
  store: RecordStore;
  now: () => Date;
}

/** The requested months, or null if the parameter is malformed. */
function requestedMonths(url: URL, now: Date): string[] | null {
  const raw = url.searchParams.get('months');
  if (raw === null) {
    const current = monthOf(todayIn(now));
    return [addMonths(current, -1), current];
  }
  const months = [...new Set(raw.split(',').map((m) => m.trim()))].sort();
  if (months.length === 0 || months.length > MAX_MONTHS_PER_READ) return null;
  return months.every(isMonth) ? months : null;
}

export function makeDataHandler(deps: DataDeps): Handler {
  const session = { sessionSecret: deps.config.sessionSecret, store: deps.store, now: deps.now };
  return withErrorHandling('data', async (req) => {
    if (req.method !== 'GET') return errors.method('GET');
    if (!(await hasValidSession(req, session))) return errors.unauthorized();
    const months = requestedMonths(new URL(req.url), deps.now());
    if (!months) return errors.invalid();

    const [
      items,
      accounts,
      txns,
      rules,
      settings,
      budgetRecords,
      lastBackupAt,
      plans,
      logEntries,
      reports,
      lots,
      watches,
      quotes,
      snapshots,
      paper,
    ] = await Promise.all([
      deps.store.list('item', itemRecordSchema),
      deps.store.list('account', accountRecordSchema),
      deps.store.list('txn', txnRecordSchema, { months }),
      deps.store.list('rule', ruleRecordSchema),
      readSettings(deps.store),
      budgetsForMonths(deps.store, months),
      readLastBackupAt(deps.store),
      deps.store.list('plan', planRecordSchema),
      deps.store.list('log', logRecordSchema),
      deps.store.list('report', reportRecordSchema),
      deps.store.list('lot', lotRecordSchema),
      deps.store.list('watch', watchRecordSchema),
      deps.store.list('quote', quoteRecordSchema),
      deps.store.list('snapshot', snapshotRecordSchema, {
        months: snapshotMonthsSent(deps.now()),
      }),
      readPaperRecord(deps.store),
    ]);

    const budgetsByOwner = budgetRecords.limits;
    const openAccounts = new Map<string, number>();
    for (const a of accounts) {
      if (!a.data.closed) {
        openAccounts.set(a.data.itemId, (openAccounts.get(a.data.itemId) ?? 0) + 1);
      }
    }

    const body: DataResponse = {
      sandbox: deps.config.plaidEnv === 'sandbox',
      banks: items
        .map(({ id, data }) => ({
          id,
          name: data.institutionName,
          status: data.status,
          lastSyncAt: data.lastSyncAt,
          newAccountsAvailable: data.newAccountsAvailable,
          accountCount: openAccounts.get(id) ?? 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      accounts: accounts.map(({ id, data }) => ({
        id,
        itemId: data.itemId,
        plaid: data.plaid,
        user: data.user,
        closed: data.closed,
        ...(data.manual ? { manual: data.manual } : {}),
      })),
      categories: settings.categories,
      rules: rules
        .map(({ id, data }) => ({ id, ...data }))
        .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt)),
      months,
      transactions: txns.map(({ id, data }) => ({
        id,
        data: { itemId: data.itemId, plaid: data.plaid, user: data.user },
      })),
      budgets: Object.fromEntries(
        Object.entries(budgetsByOwner).map(([month, byOwner]) => [
          month,
          householdLimits(
            byOwner,
            jointBudgetInUse(
              accounts.map((a) => a.data),
              settings.people !== null,
            ),
          ),
        ]),
      ),
      budgetsByOwner,
      budgetMoves: budgetRecords.moves,
      unusualThresholdCents: settings.unusualThresholdCents,
      savingTargetCents: settings.savingTargetCents,
      people: settings.people,
      savingsOrders: settings.savingsOrders,
      plans: plans
        .map(({ id, data }) => ({ id, data }))
        .sort(
          (a, b) => a.data.createdAt.localeCompare(b.data.createdAt) || a.id.localeCompare(b.id),
        ),
      log: logEntries
        .map(({ id, data }) => ({ id, data }))
        .sort(
          (a, b) =>
            b.data.date.localeCompare(a.data.date) ||
            b.data.createdAt.localeCompare(a.data.createdAt),
        ),
      lastBackupAt,
      reports: reports
        .map(({ id, data }) => ({
          id,
          data: {
            content: data.content,
            period: data.period,
            ...(data.asOf ? { asOf: data.asOf } : {}),
            ...(data.budgetMonth ? { budgetMonth: data.budgetMonth } : {}),
            unverified: data.unverified,
            decisions: data.decisions,
            reasons: data.reasons,
            asked: data.asked,
            createdAt: data.createdAt,
          },
        }))
        .sort((a, b) => b.data.createdAt.localeCompare(a.data.createdAt)),
      lots: lots
        .map(({ id, data }) => ({ id, data }))
        .sort((a, b) => b.data.date.localeCompare(a.data.date) || a.id.localeCompare(b.id)),
      watchlist: watches
        .map(({ id, data }) => ({ id, data }))
        .sort((a, b) => a.data.ticker.localeCompare(b.data.ticker)),
      // Field by field: the SEC company number stays on the server. A field added to a quote
      // has to be added here too (data.test.ts checks that every one is sent or named as kept).
      quotes: quotes.map(({ data: q }) => ({
        ticker: q.ticker,
        name: q.name,
        ...(q.sic === undefined ? {} : { sic: q.sic }),
        fetchedAt: q.fetchedAt,
        asOf: q.asOf,
        closeCents: q.closeCents,
        yearLowCents: q.yearLowCents,
        yearHighCents: q.yearHighCents,
        returnBps: q.returnBps,
        dividend12mCents: q.dividend12mCents,
        pe: q.pe,
        history: q.history,
        fundamentals: q.fundamentals,
        ...(q.designM ? { designM: q.designM } : {}),
        ...(q.since ? { since: q.since } : {}),
      })),
      snapshots: snapshots.map(({ data }) => data).sort((a, b) => a.month.localeCompare(b.month)),
      paperRecord: paper,
      sharesSetup: deps.config.sharesSetup ?? { prices: false, earnings: false },
    };
    // Validate our own output: a shape change that could leak a field fails loudly here.
    return json(200, dataResponseSchema.parse(body));
  });
}
