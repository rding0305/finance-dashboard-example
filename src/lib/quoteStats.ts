/**
 * The published numbers for one stock, worked out from its daily price history (Tiingo) and its
 * filings (SEC): the 52-week range, total returns, dividends over 12 months, price-to-earnings now
 * and on average over 5 years, and the price-history and filing figures in fundamentals.ts. Pure;
 * the server calls it after fetching.
 *
 * Splits: Tiingo's `close` is as traded and `splitFactor` marks a split day; an SEC figure is in
 * the share terms of the day it was filed. Both are brought to today's share terms before
 * dividing, so a 10-for-1 split doesn't make the ratio jump tenfold.
 */
import { addMonths } from './dates.js';
import { designMFigures, monthEndDate, monthlyReturns } from './designM.js';
import type { MarketFactors } from './marketFactors.js';
import { designMValues } from './snapshots.js';
import { filedBy, fundamentals, priceHistoryStats, type FilingFacts } from './fundamentals.js';
import { addDays, addYears, type QuoteSummary, type SinceMark } from './shares.js';

export interface DailyBar {
  date: string;
  /** As traded, dollars. */
  close: number;
  /** Adjusted for splits and dividends (dividends reinvested), dollars. */
  adjClose: number;
  /** Dividend paid per share that day, dollars. */
  divCash: number;
  /** 1 on most days; 10 on the day of a 10-for-1 split. */
  splitFactor: number;
}

export interface EpsFact {
  /** Period start and end. */
  start: string;
  end: string;
  /** Diluted earnings per share, dollars, in the share terms of the day it was filed. */
  val: number;
  filed: string;
}

const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;
const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);
const toCents = (dollars: number) => Math.round(dollars * 100);
const ratioBps = (r: number) => Math.round(r * 10_000);

/** Splits after a date multiplied together: how many of today's shares one share then became. */
function splitsAfter(bars: readonly DailyBar[], date: string): number {
  let factor = 1;
  for (const b of bars) if (b.date > date && b.splitFactor !== 1) factor *= b.splitFactor;
  return factor;
}

/** The last bar on or before a date, or undefined if the history doesn't reach back that far. */
function barOnOrBefore(bars: readonly DailyBar[], date: string): DailyBar | undefined {
  let found: DailyBar | undefined;
  for (const b of bars) {
    if (b.date > date) break;
    found = b;
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Earnings per share over the last four quarters

interface Quarter {
  end: string;
  /** In today's share terms. */
  eps: number;
  filed: string;
}

/**
 * Quarterly diluted EPS, in today's share terms. Filings report a quarter as a 3-month period,
 * but the fourth quarter usually only appears inside the full year, so it's the year less its
 * first nine months. When a period was filed more than once (next year's filing repeats it, or
 * restates it), the latest figure wins, but the quarter counts as known from its first filing: a
 * past date's earnings are the ones published by then.
 */
export function quarterlyEps(facts: readonly EpsFact[], bars: readonly DailyBar[]): Quarter[] {
  const latest = new Map<string, EpsFact & { firstFiled: string }>();
  for (const f of facts) {
    const key = `${f.start}/${f.end}`;
    const seen = latest.get(key);
    const firstFiled = seen && seen.firstFiled < f.filed ? seen.firstFiled : f.filed;
    if (!seen || f.filed > seen.filed) latest.set(key, { ...f, firstFiled });
    else seen.firstFiled = firstFiled;
  }
  const adjusted = [...latest.values()].map((f) => ({
    ...f,
    // The figure is in the share terms of its own filing.
    eps: f.val / splitsAfter(bars, f.filed),
    days: daysBetween(f.start, f.end),
    filed: f.firstFiled,
  }));
  const quarters = new Map<string, Quarter>();
  for (const f of adjusted) {
    if (f.days >= 80 && f.days <= 100)
      quarters.set(f.end, { end: f.end, eps: f.eps, filed: f.filed });
  }
  for (const year of adjusted.filter((f) => f.days >= 350 && f.days <= 380)) {
    if (quarters.has(year.end)) continue;
    const nine = adjusted.find(
      (f) => f.start === year.start && f.days >= 260 && f.days <= 285 && f.end < year.end,
    );
    if (nine) {
      quarters.set(year.end, { end: year.end, eps: year.eps - nine.eps, filed: year.filed });
      continue;
    }
    const inside = [...quarters.values()].filter((q) => q.end > year.start && q.end < year.end);
    if (inside.length === 3) {
      const sum = inside.reduce((n, q) => n + q.eps, 0);
      quarters.set(year.end, { end: year.end, eps: year.eps - sum, filed: year.filed });
    }
  }
  return [...quarters.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/**
 * EPS over the four quarters known on a date (filed by then), or null if those four quarters
 * aren't consecutive or the newest is more than half a year old.
 */
export function ttmEpsOn(quarters: readonly Quarter[], date: string): number | null {
  const known = quarters.filter((q) => q.filed <= date && q.end <= date);
  const last4 = known.slice(-4);
  if (last4.length < 4) return null;
  const [first, , , newest] = last4;
  if (!first || !newest) return null;
  const span = daysBetween(first.end, newest.end);
  if (span < 250 || span > 300) return null;
  if (daysBetween(newest.end, date) > 200) return null;
  return last4.reduce((n, q) => n + q.eps, 0);
}

// ---------------------------------------------------------------------------------------------
// The summary

export interface StatsInput {
  ticker: string;
  name: string | null;
  /** Oldest first. */
  bars: readonly DailyBar[];
  /** Null when there are no SEC filings to use, or earnings aren't set up. */
  eps: readonly EpsFact[] | null;
  /** The company's other XBRL facts, for the filing ratios; null or left out when there are none. */
  filings?: FilingFacts | null;
  /** The SEC industry code; null when the SEC has none, left out when not looked up yet. */
  sic?: number | null | undefined;
  earningsSetUp: boolean;
  fetchedAt: string;
  /** The market factors residual momentum needs; null or left out when they aren't stored yet. */
  factors?: MarketFactors | null;
  /** The market's total return by month, for months the factors aren't published for yet. */
  market?: Readonly<Record<string, number>> | null;
  /** The days lots of it were bought or sold (every lot's, for the benchmark): see sinceMarks. */
  markDates?: readonly string[];
}

/** Month ends (the last trading day of each month) over the last five years. */
function monthEnds(bars: readonly DailyBar[], from: string): DailyBar[] {
  const ends: DailyBar[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const next = bars[i + 1];
    if (!b || b.date < from) continue;
    if (next?.date.slice(0, 7) !== b.date.slice(0, 7)) ends.push(b);
  }
  return ends;
}

/**
 * The score's figures as they stood at the last close of the month before the latest bar's: the
 * price figures from the bars up to that close, the filing figures from what had been filed by
 * it, at that close. Undefined when the bars don't reach into that month.
 */
function monthEndFigures(
  bars: readonly DailyBar[],
  input: Pick<StatsInput, 'filings' | 'sic' | 'factors' | 'market'>,
): QuoteSummary['monthEnd'] {
  const last = bars.at(-1);
  if (!last) return undefined;
  const month = addMonths(last.date.slice(0, 7), -1);
  const upTo = bars.filter((b) => b.date.slice(0, 7) <= month);
  const end = upTo.at(-1);
  if (end?.date.slice(0, 7) !== month) return undefined;
  // Design M's figures are for the month's last calendar day, as the research worked them out.
  const designM = designMFigures({
    t: monthEndDate(month),
    bars: upTo,
    filings: input.filings ?? null,
    factors: input.factors ?? null,
    market: input.market ?? null,
  });
  return {
    month,
    asOf: end.date,
    history: priceHistoryStats(upTo.map((b) => b.adjClose)),
    fundamentals: fundamentals(input.filings ? filedBy(input.filings, end.date) : null, {
      asOf: end.date,
      close: end.close,
      splitsAfter: (date) => splitsAfter(upTo, date),
      sic: input.sic,
    }),
    ...(designM ? { designM: designMValues(designM) } : {}),
    totalReturn: sixPlaces(monthlyReturns(upTo).get(month) ?? null),
    priceReturn: sixPlaces(monthPriceReturn(upTo, month)),
  };
}

/**
 * A month's return on price alone: from the last close of the month before to the month's last
 * close, with any split in the month taken out. Null when the bars don't reach the month before.
 */
function monthPriceReturn(bars: readonly DailyBar[], month: string): number | null {
  const before = bars.filter((b) => b.date.slice(0, 7) < month).at(-1);
  const inMonth = bars.filter((b) => b.date.slice(0, 7) === month);
  const end = inMonth.at(-1);
  if (!before || !end || before.date.slice(0, 7) !== addMonths(month, -1) || before.close <= 0) {
    return null;
  }
  const splits = inMonth.reduce((f, b) => f * (b.splitFactor || 1), 1);
  return (end.close * splits) / before.close - 1;
}

/** Six decimal places: more than a monthly return needs, and it keeps the stored record small. */
function sixPlaces(n: number | null): number | null {
  return n === null || !Number.isFinite(n) ? null : Math.round(n * 1e6) / 1e6;
}

/**
 * How far the price has come since the close on or before each of `dates`, to the latest close:
 * with dividends reinvested (`total`) and on price alone in today's share terms (`price`). A day
 * after the latest close is left out (its close isn't in yet); a day the history doesn't reach
 * back to is null. `bars` oldest first.
 */
export function sinceMarks(
  bars: readonly DailyBar[],
  dates: readonly string[],
): Record<string, SinceMark | null> {
  const out: Record<string, SinceMark | null> = {};
  const last = bars.at(-1);
  if (!last) return out;
  for (const date of new Set(dates)) {
    if (date > last.date) continue;
    const then = barOnOrBefore(bars, date);
    const total = then && then.adjClose > 0 ? sixPlaces(last.adjClose / then.adjClose) : null;
    const price =
      then && then.close > 0
        ? sixPlaces((last.close * splitsAfter(bars, then.date)) / then.close)
        : null;
    out[date] =
      total !== null && total > 0 && price !== null && price > 0 ? { total, price } : null;
  }
  return out;
}

/** The summary shown on the watchlist, or null with no price history at all. */
export function quoteStats(input: StatsInput): QuoteSummary | null {
  const bars = [...input.bars].sort((a, b) => a.date.localeCompare(b.date));
  const last = bars.at(-1);
  if (!last) return null;
  const asOf = last.date;

  // Closes over the last year in today's share terms, for the range and dividends.
  const yearAgo = addYears(asOf, -1);
  const year = bars.filter((b) => b.date > yearAgo);
  const closes = year.map((b) => b.close / splitsAfter(bars, b.date));
  const dividends = year.reduce((n, b) => n + b.divCash / splitsAfter(bars, b.date), 0);

  const totalReturn = (years: number) => {
    const then = barOnOrBefore(bars, addYears(asOf, -years));
    // The history must reach the date itself, not just start a little after it.
    if (!then || daysBetween(then.date, addYears(asOf, -years)) > 7 || then.adjClose <= 0) {
      return null;
    }
    return ratioBps(last.adjClose / then.adjClose - 1);
  };

  let pe: QuoteSummary['pe'];
  if (!input.earningsSetUp) pe = { now: null, avg5y: null, note: 'not-set-up' };
  else if (!input.eps || input.eps.length === 0)
    pe = { now: null, avg5y: null, note: 'no-filings' };
  else {
    const quarters = quarterlyEps(input.eps, bars);
    const peOn = (b: DailyBar) => {
      const ttm = ttmEpsOn(quarters, b.date);
      if (ttm === null || ttm <= 0) return { ttm, pe: null };
      return { ttm, pe: b.close / splitsAfter(bars, b.date) / ttm };
    };
    const now = peOn(last);
    const history = monthEnds(bars, addYears(asOf, -5))
      .map((b) => peOn(b).pe)
      .filter((p): p is number => p !== null);
    pe = {
      now: now.pe === null ? null : Math.round(now.pe * 100),
      // At least two years of months, or the average says little.
      avg5y:
        history.length >= 24
          ? Math.round((history.reduce((a, b) => a + b, 0) / history.length) * 100)
          : null,
      note: now.ttm !== null && now.ttm <= 0 ? 'losses' : null,
    };
  }

  const monthEnd = monthEndFigures(bars, input);
  const designM = designMFigures({
    t: asOf,
    bars,
    filings: input.filings ?? null,
    factors: input.factors ?? null,
    market: input.market ?? null,
  });
  return {
    ticker: input.ticker,
    name: input.name,
    ...(input.sic === undefined ? {} : { sic: input.sic }),
    fetchedAt: input.fetchedAt,
    asOf,
    closeCents: toCents(last.close),
    yearLowCents: toCents(Math.min(...closes)),
    yearHighCents: toCents(Math.max(...closes)),
    returnBps: { y1: totalReturn(1), y3: totalReturn(3), y5: totalReturn(5) },
    dividend12mCents: toCents(dividends),
    pe,
    history: priceHistoryStats(bars.map((b) => b.adjClose)),
    fundamentals: fundamentals(input.filings ?? null, {
      asOf,
      close: last.close,
      splitsAfter: (date) => splitsAfter(bars, date),
      sic: input.sic,
    }),
    ...(designM ? { designM } : {}),
    ...(monthEnd ? { monthEnd } : {}),
    ...(input.markDates ? { since: sinceMarks(bars, input.markDates) } : {}),
  };
}

/** The first day of history to ask for: five years back, plus a margin for weekends and holidays. */
export const historyStart = (today: string) => addDays(addYears(today, -5), -10);

/** The close (cents) on a date, or the last trading day before it. */
export function closeOnOrBefore(bars: readonly DailyBar[], date: string): number | null {
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const bar = barOnOrBefore(sorted, date);
  return bar && daysBetween(bar.date, date) <= 7 ? toCents(bar.close) : null;
}
