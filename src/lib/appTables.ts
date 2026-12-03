/**
 * Tables built from data the app already has, for the Regression Explorer: plain rows of named
 * numbers that go through the same reader as an uploaded file. Pure and tested.
 */
import { spendingByCategory } from './budget.js';
import type { CategoryIndex } from './categories.js';
import { monthName } from './headline.js';
import type { TxnRecord } from './plaidSchemas.js';
import { MORE_COLUMNS, moreNumbers } from './csv.js';
import { sectorOf } from './sectors.js';
import { dividendYieldBps, type QuoteSummary, type WatchRecord } from './shares.js';

type Txn = Pick<TxnRecord, 'user' | 'plaid'>;

/**
 * One row per month: a Month label, spending in dollars for each category with spending in those
 * months (largest overall first), and Total. A category with nothing in a month is 0 there.
 */
export function monthlySpendingTable(
  txns: readonly Txn[],
  months: readonly string[],
  categories: CategoryIndex,
): Record<string, string | number>[] {
  const byMonth = months.map((m) => spendingByCategory(txns, m, categories));
  const totals = new Map<string, number>();
  for (const spent of byMonth) {
    for (const [key, cents] of spent) totals.set(key, (totals.get(key) ?? 0) + cents);
  }
  const keys = [...totals]
    .filter(([, cents]) => cents > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key]) => key);

  // Column names are the categories' own names; two with the same name (or one called Month or
  // Total) are told apart by their key.
  const taken = new Set(['Month', 'Total']);
  const column = new Map<string, string>();
  for (const key of keys) {
    const name = categories.get(key).name;
    const label = taken.has(name) ? `${name} (${key})` : name;
    taken.add(label);
    column.set(key, label);
  }

  return months.map((month, i) => {
    const spent = byMonth[i] ?? new Map<string, number>();
    const row: Record<string, string | number> = {
      Month: `${monthName(month)} ${month.slice(0, 4)}`,
    };
    for (const key of keys) row[column.get(key) ?? key] = (spent.get(key) ?? 0) / 100;
    // Every category counts toward Total, as in Insights (one refunded to below zero included).
    let total = 0;
    for (const cents of spent.values()) total += cents;
    row['Total'] = total / 100;
    return row;
  });
}

/** Hundredths (of a percent, or of a ratio) as a plain number; null when there's none. */
const hundredths = (v: number | null) => (v === null ? null : v / 100);

/** Where the close sits in the 52-week range, low = 0 and high = 100, in hundredths of a percent. */
export function yearRangePositionBps(
  q: Pick<QuoteSummary, 'closeCents' | 'yearLowCents' | 'yearHighCents'>,
): number | null {
  const span = q.yearHighCents - q.yearLowCents;
  return span > 0 ? Math.round(((q.closeCents - q.yearLowCents) / span) * 10_000) : null;
}

/**
 * The watchlist in the order shown, one row per stock: Ticker, Held (1 when any lot still has
 * shares of it), then the numbers named as the
 * watchlist CSV names them (src/lib/csv.ts), in plain units. Null where there's no figure,
 * including every number for a stock with no prices yet.
 */
export function watchlistTable(
  watchlist: readonly { data: Pick<WatchRecord, 'ticker'> }[],
  quotes: ReadonlyMap<string, QuoteSummary>,
  /** Tickers with shares left in any lot: Held is 1 for them, 0 for the rest. */
  held: ReadonlySet<string> = new Set(),
  /** Design M's score by ticker (src/lib/factorScore.ts), under the column's long-standing name. */
  scores: ReadonlyMap<string, { score: number | null }> = new Map(),
): Record<string, string | number | null>[] {
  return watchlist.map(({ data: { ticker } }) => {
    const q = quotes.get(ticker);
    const more = q ? moreNumbers(q) : [];
    return {
      Ticker: ticker,
      Held: held.has(ticker) ? 1 : 0,
      Sector: sectorOf(q?.sic),
      'Factor score': (() => {
        const v = scores.get(ticker)?.score ?? null;
        return v === null ? null : Math.round(v * 10) / 10;
      })(),
      Close: q ? q.closeCents / 100 : null,
      '52-week range position (%)': q ? hundredths(yearRangePositionBps(q)) : null,
      'Total return 1 year (%)': q ? hundredths(q.returnBps.y1) : null,
      'Total return 3 years (%)': q ? hundredths(q.returnBps.y3) : null,
      'Total return 5 years (%)': q ? hundredths(q.returnBps.y5) : null,
      'Dividend yield (%)': q ? hundredths(dividendYieldBps(q)) : null,
      'Price-to-earnings now': q ? hundredths(q.pe.now) : null,
      'Price-to-earnings 5-year average': q ? hundredths(q.pe.avg5y) : null,
      ...Object.fromEntries(MORE_COLUMNS.map((name, i) => [name, more[i] ?? null])),
    };
  });
}
