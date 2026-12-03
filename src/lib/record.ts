/**
 * The live record of your own stocks (docs/SATELLITE_SPEC.md, step 4c): each lot against the
 * same dollars put into the benchmark fund on the same days.
 *
 * - A lot's own side is what its shares are worth at the last close plus what its sold shares
 *   brought, with dividends counted as reinvested from the day they were paid.
 * - The benchmark side buys the fund with the lot's cost at the close on (or last before) the
 *   day the lot was bought, dividends reinvested, and sells with each sale of the lot, on that
 *   day's close, in proportion to the shares sold.
 * - "Ahead" is the first less the second, lot by lot, and the lots add up. A sold lot's figure
 *   stops changing on its sale day; what its proceeds bought next is its own lot.
 *
 * Both sides need the growth marks a price fetch leaves on a quote (`since`): until a new lot's
 * day has been marked on the stock and on the benchmark, the lot waits and is left out of the
 * totals. Arithmetic on your own lots: nothing here says what to buy, sell or hold. Pure.
 */
import {
  accountOf,
  addYears,
  costOfShares,
  sharesLeft,
  valueOf,
  type LotRecord,
  type QuoteSummary,
  type SinceMark,
} from './shares.js';

/** The fund the same dollars are followed in. */
export const BENCHMARK = 'VOO';

/**
 * Why a lot can't be compared yet: its day isn't marked on the stock's prices or on the
 * benchmark's (both follow the next price refresh), or it's older than the price history.
 */
export type RecordWaiting = 'prices' | 'benchmark' | 'too-old';

export interface RecordRow {
  id: string;
  ticker: string;
  bought: string;
  /** What was paid for the whole lot. */
  costCents: number;
  sharesLeftE4: number;
  /** What its sold shares brought, in total. */
  soldCents: number;
  /** Shares still held at the last close, plus `soldCents`. Null without a price. */
  worthCents: number | null;
  /** The same with dividends counted as reinvested. Null while it waits. */
  withDividendsCents: number | null;
  /** The lot's dollars in the benchmark over the same days. Null while it waits. */
  benchmarkCents: number | null;
  /** `withDividendsCents` less `benchmarkCents`. */
  aheadCents: number | null;
  waiting: RecordWaiting | null;
  /**
   * A lot sold in full whose stock is no longer held or watched: its prices are gone, so the
   * dividends it paid while held aren't counted.
   */
  dividendsMissed: boolean;
}

export interface SatelliteRecord {
  /** Every lot that counts, oldest first. */
  rows: RecordRow[];
  /** Lots with a comparison; the totals below cover these only. */
  compared: number;
  /** Lots still waiting for a price refresh (or older than the price history). */
  waiting: number;
  costCents: number;
  worthCents: number;
  withDividendsCents: number;
  benchmarkCents: number;
  aheadCents: number;
  /** Ahead as a share of the benchmark side, in hundredths of a percent; null with nothing in it. */
  aheadBps: number | null;
  /** The day the earliest compared lot was bought. */
  from: string | null;
  /** The close the benchmark side stands at. */
  asOf: string | null;
  /** Whole months from `from` to `asOf`. */
  months: number | null;
  /** What the lots' sales over the last 12 months brought. */
  soldLast12MonthsCents: number;
}

/** Dividends reinvested since a day, as a growth factor: total return over price return. */
const dividends = (m: SinceMark) => m.total / m.price;

function rowOf(
  id: string,
  lot: LotRecord,
  stock: QuoteSummary | undefined,
  benchmark: QuoteSummary | undefined,
): RecordRow {
  const left = sharesLeft(lot);
  const soldCents = lot.sales.reduce((n, s) => n + s.proceedsCents, 0);
  const held = left > 0 && stock ? valueOf(left, stock.closeCents) : null;
  // Sold in full and its prices dropped: the proceeds stand as they are.
  const gone = left === 0 && !stock;

  // Held in an object: it is set from inside `mark`.
  const state: { waiting: RecordWaiting | null } = { waiting: null };
  const mark = (q: QuoteSummary | undefined, day: string, which: 'prices' | 'benchmark') => {
    const m = q?.since?.[day];
    if (m === null) state.waiting ??= 'too-old';
    else if (m === undefined) state.waiting ??= which;
    return m ?? null;
  };
  const stock0 = gone ? null : mark(stock, lot.date, 'prices');
  const bench0 = mark(benchmark, lot.date, 'benchmark');

  let own = 0;
  let fund = 0;
  if (left > 0) {
    if (held !== null && stock0) own += held * dividends(stock0);
    if (bench0) fund += costOfShares(lot, left) * bench0.total;
  }
  for (const s of lot.sales) {
    const stock1 = gone ? null : mark(stock, s.date, 'prices');
    const bench1 = mark(benchmark, s.date, 'benchmark');
    if (gone) own += s.proceedsCents;
    else if (stock0 && stock1) own += s.proceedsCents * (dividends(stock0) / dividends(stock1));
    if (bench0 && bench1) fund += costOfShares(lot, s.sharesE4) * (bench0.total / bench1.total);
  }

  const { waiting } = state;
  const compared = waiting === null;
  const withDividendsCents = compared ? Math.round(own) : null;
  const benchmarkCents = compared ? Math.round(fund) : null;
  return {
    id,
    ticker: lot.ticker,
    bought: lot.date,
    costCents: lot.costCents,
    sharesLeftE4: left,
    soldCents,
    worthCents: left === 0 ? soldCents : held === null ? null : held + soldCents,
    withDividendsCents,
    benchmarkCents,
    aheadCents:
      withDividendsCents === null || benchmarkCents === null
        ? null
        : withDividendsCents - benchmarkCents,
    waiting,
    dividendsMissed: gone && lot.sales.length > 0,
  };
}

/** Whole months from one day to another (0 when the second isn't later). */
export function wholeMonths(from: string, to: string): number {
  const months =
    (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
    (Number(to.slice(5, 7)) - Number(from.slice(5, 7))) -
    (to.slice(8, 10) < from.slice(8, 10) ? 1 : 0);
  return Math.max(0, months);
}

/**
 * The lots that count as your own stock picks: held in a Roth IRA, and not the benchmark itself,
 * a fund named in one of your buckets, or a stock held apart.
 */
export function inSatellite(
  lot: Pick<LotRecord, 'ticker' | 'account'>,
  funds: ReadonlySet<string>,
  apart: ReadonlySet<string>,
): boolean {
  return (
    accountOf(lot) === 'roth' &&
    lot.ticker !== BENCHMARK &&
    !funds.has(lot.ticker) &&
    !apart.has(lot.ticker)
  );
}

export function satelliteRecord(input: {
  lots: readonly { id: string; data: LotRecord }[];
  quotes: ReadonlyMap<string, QuoteSummary>;
  /** Which lots count (see inSatellite). */
  counts: (lot: LotRecord) => boolean;
  today: string;
}): SatelliteRecord {
  const benchmark = input.quotes.get(BENCHMARK);
  const lots = input.lots.filter((l) => input.counts(l.data));
  const rows = lots
    .map((l) => rowOf(l.id, l.data, input.quotes.get(l.data.ticker), benchmark))
    .sort((a, b) => a.bought.localeCompare(b.bought) || a.ticker.localeCompare(b.ticker));
  const done = rows.filter((r) => r.waiting === null);
  const sum = (pick: (r: RecordRow) => number | null) =>
    done.reduce((n, r) => n + (pick(r) ?? 0), 0);
  const benchmarkCents = sum((r) => r.benchmarkCents);
  const aheadCents = sum((r) => r.aheadCents);
  const from = done.map((r) => r.bought).sort()[0] ?? null;
  const asOf = benchmark?.asOf ?? null;
  const yearAgo = addYears(input.today, -1);
  return {
    rows,
    compared: done.length,
    waiting: rows.length - done.length,
    costCents: sum((r) => r.costCents),
    worthCents: sum((r) => r.worthCents),
    withDividendsCents: sum((r) => r.withDividendsCents),
    benchmarkCents,
    aheadCents,
    aheadBps: benchmarkCents > 0 ? Math.round((aheadCents / benchmarkCents) * 10_000) : null,
    from,
    asOf,
    months: from !== null && asOf !== null ? wholeMonths(from, asOf) : null,
    soldLast12MonthsCents: lots.reduce(
      (n, l) => n + l.data.sales.reduce((m, s) => m + (s.date > yearAgo ? s.proceedsCents : 0), 0),
      0,
    ),
  };
}
