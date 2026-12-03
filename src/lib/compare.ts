/**
 * Compare, on a Log entry: spending and income in the weeks before a date against the weeks from
 * it on, per week (the after side may still be short). Transfers and card or loan payments count
 * as neither, as everywhere else.
 */
import { categoryParts, type CategoryIndex } from './categories.js';
import { monthOf } from './dates.js';
import { monthsBetween } from './periods.js';
import type { TxnRecord } from './plaidSchemas.js';

export const COMPARE_WEEKS = [4, 8, 12] as const;
export type CompareWeeks = (typeof COMPARE_WEEKS)[number];

const DAY_MS = 86_400_000;
const toDay = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
const fromDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return fromDay(toDay(date) + days * DAY_MS);
}

export interface Side {
  days: number;
  spentCents: number;
  incomeCents: number;
  /** Per 7 days; null when the side has no days yet. */
  perWeek: { spentCents: number; incomeCents: number; leftOverCents: number } | null;
}

function side(
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[],
  from: string,
  /** Exclusive. */
  until: string,
  categories: CategoryIndex,
): Side {
  let spentCents = 0;
  let incomeCents = 0;
  for (const t of txns) {
    if (t.plaid.date < from || t.plaid.date >= until) continue;
    for (const part of categoryParts(t)) {
      if (categories.isSpending(part.category)) spentCents -= part.cents;
      else if (categories.get(part.category).kind === 'income') incomeCents += part.cents;
    }
  }
  const days = Math.max(0, Math.round((toDay(until) - toDay(from)) / DAY_MS));
  const week = (cents: number) => Math.round((cents * 7) / days);
  return {
    days,
    spentCents,
    incomeCents,
    perWeek:
      days === 0
        ? null
        : {
            spentCents: week(spentCents),
            incomeCents: week(incomeCents),
            leftOverCents: week(incomeCents - spentCents),
          },
  };
}

export function compareAround(input: {
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[];
  date: string;
  weeks: CompareWeeks;
  categories: CategoryIndex;
  today: string;
}): { before: Side; after: Side; afterShortByDays: number } {
  const span = input.weeks * 7;
  const tomorrow = addDays(input.today, 1);
  const fullEnd = addDays(input.date, span);
  const end = fullEnd < tomorrow ? fullEnd : input.date > tomorrow ? input.date : tomorrow;
  const before = side(input.txns, addDays(input.date, -span), input.date, input.categories);
  const after = side(input.txns, input.date, end, input.categories);
  return { before, after, afterShortByDays: span - after.days };
}

/** The months the widest comparison (12 weeks each side) reads, up to this month. */
export function monthsToCompare(date: string, today: string): string[] {
  const span = Math.max(...COMPARE_WEEKS) * 7;
  const last = addDays(date, span);
  return monthsBetween(monthOf(addDays(date, -span)), monthOf(last < today ? last : today));
}
