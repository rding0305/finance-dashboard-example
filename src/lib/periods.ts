/**
 * Periods for Insights (this month, the last 3, 6 or 12 months, or any run of months) and the
 * months the Month picker offers. Everything here works in whole months, matching how
 * transactions are stored and loaded.
 */
import { spendingByCategory } from './budget.js';
import { categoryParts, type CategoryIndex } from './categories.js';
import { addMonths, monthOf } from './dates.js';
import { MAX_MONTHS_PER_READ } from './dataSchemas.js';
import { monthName } from './headline.js';
import type { TxnRecord } from './plaidSchemas.js';

export type PeriodKind = 'month' | '3' | '6' | '12' | 'custom';

/** An inclusive run of months, "YYYY-MM". */
export interface MonthRange {
  from: string;
  to: string;
}

/** How far back the pickers go: Plaid gives up to two years of history. */
export const PICKABLE_MONTHS = 24;

export function presetRange(kind: Exclude<PeriodKind, 'custom'>, thisMonth: string): MonthRange {
  const count = kind === 'month' ? 1 : Number(kind);
  return { from: addMonths(thisMonth, 1 - count), to: thisMonth };
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Null when the range is usable, otherwise what to fix. */
export function checkCustom(from: string, to: string, thisMonth: string): string | null {
  if (from > to) return 'The first month must come before the last.';
  if (to > thisMonth) return "The last month can't be in the future.";
  if (monthsBetween(from, to).length > MAX_MONTHS_PER_READ) {
    return `Pick ${String(MAX_MONTHS_PER_READ)} months or fewer.`;
  }
  return null;
}

/** The months the pickers offer: the last 24, oldest first. */
export function pickableMonths(thisMonth: string): string[] {
  return monthsBetween(addMonths(thisMonth, 1 - PICKABLE_MONTHS), thisMonth);
}

const labelOf = (month: string, withYear: boolean) =>
  withYear ? `${monthName(month)} ${month.slice(0, 4)}` : monthName(month);

/** The period as words that finish "You spent $X …". */
export function periodPhrase(range: MonthRange, thisMonth: string): string {
  const sameYear = range.from.slice(0, 4) === range.to.slice(0, 4);
  const yearNeeded = !sameYear || range.to.slice(0, 4) !== thisMonth.slice(0, 4);
  if (range.from === range.to) {
    return range.to === thisMonth
      ? `in ${monthName(range.to)} so far`
      : `in ${labelOf(range.to, yearNeeded)}`;
  }
  if (range.to === thisMonth)
    return `over the last ${String(monthsBetween(range.from, range.to).length)} months`;
  return `from ${labelOf(range.from, !sameYear)} to ${labelOf(range.to, yearNeeded)}`;
}

type Txn = Pick<TxnRecord, 'user' | 'plaid'>;

export interface PeriodTotals {
  spendingCents: number;
  incomeCents: number;
  /** Income minus spending; transfers and loan payments are in neither. */
  netCents: number;
  /** Spending per month, averaged over the period's months. */
  perMonthCents: number;
  /** Spending by category over the period, largest first, spending only. */
  byCategory: [string, number][];
}

export function periodTotals(
  txns: readonly Txn[],
  months: readonly string[],
  categories: CategoryIndex,
): PeriodTotals {
  const byCategory = new Map<string, number>();
  for (const month of months) {
    for (const [key, cents] of spendingByCategory(txns, month, categories)) {
      byCategory.set(key, (byCategory.get(key) ?? 0) + cents);
    }
  }
  const inPeriod = new Set(months);
  let incomeCents = 0;
  for (const t of txns) {
    if (!inPeriod.has(monthOf(t.plaid.date))) continue;
    for (const part of categoryParts(t)) {
      if (categories.get(part.category).kind === 'income') incomeCents += part.cents;
    }
  }
  const spendingCents = [...byCategory.values()].reduce((s, c) => s + c, 0);
  return {
    spendingCents,
    incomeCents,
    netCents: incomeCents - spendingCents,
    perMonthCents: months.length > 0 ? Math.round(spendingCents / months.length) : 0,
    byCategory: [...byCategory].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]),
  };
}

/**
 * The months to load next: every month asked for, then the newest of those already loaded, up to
 * the 13 one read allows. Returns `loaded` itself when nothing new is needed. (Keeping only the
 * newest 13 would drop an older month the moment it was asked for, so it would never load.)
 */
export function withMonthsToLoad(
  loaded: readonly string[],
  wanted: readonly string[],
): readonly string[] {
  if (wanted.every((m) => loaded.includes(m))) return loaded;
  const asked = [...new Set(wanted)].sort().slice(-MAX_MONTHS_PER_READ);
  const rest = loaded
    .filter((m) => !asked.includes(m))
    .sort()
    .reverse();
  return [...asked, ...rest].slice(0, MAX_MONTHS_PER_READ).sort();
}
