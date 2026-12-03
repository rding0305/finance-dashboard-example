/**
 * The Month tab's sentences, built only from computed numbers: the headline, and each budget line's
 * standing against an even pace. Whole dollars, rounded down for the daily allowance so it never
 * promises more than is there.
 */
import type { BudgetLine, BudgetSummary } from './budget.js';
import { formatCents } from './money.js';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function monthName(month: string): string {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
}

const dollars = (cents: number) =>
  formatCents(Math.floor(Math.abs(cents) / 100) * 100, { wholeDollars: true, sign: 'never' });

export function headline(s: BudgetSummary): string {
  if (s.totalLimitCents <= 0) {
    return s.timing === 'past'
      ? `In ${monthName(s.month)} you spent ${dollars(s.totalSpentCents)}.`
      : 'Set a monthly budget to see what you can spend each day.';
  }
  if (s.timing === 'past') {
    const over = s.budgetedSpentCents - s.totalLimitCents;
    return over > 0
      ? `In ${monthName(s.month)} you spent ${dollars(s.budgetedSpentCents)} of ${dollars(s.totalLimitCents)}, ${dollars(over)} over budget.`
      : `In ${monthName(s.month)} you spent ${dollars(s.budgetedSpentCents)} of ${dollars(s.totalLimitCents)}.`;
  }
  if (s.timing === 'future') {
    return `${monthName(s.month)}'s budget is ${dollars(s.totalLimitCents)}.`;
  }
  if (s.totalLeftCents < 0) return `You're ${dollars(s.totalLeftCents)} over this month's budget.`;
  const perDay = s.totalPerDayCents ?? 0;
  if (perDay < 100) return "You've used this month's budget.";
  return s.daysLeft === 1
    ? `You can spend ${dollars(perDay)} today.`
    : `You can spend ${dollars(perDay)} a day for the next ${String(s.daysLeft)} days.`;
}

/**
 * How a budget line stands against an even pace through its limit by the end of today, the mark on
 * its bar: "$30 more than an even pace". This month only, and not once the line is over (then the
 * amount over says it). Whole dollars, rounded down; under a dollar either way is "on" it.
 */
export function evenPaceWords(line: BudgetLine, timing: BudgetSummary['timing']): string | null {
  if (timing !== 'current' || line.over) return null;
  const gap = line.spentCents - line.paceCents;
  if (Math.abs(gap) < 100) return 'on an even pace';
  return `${dollars(gap)} ${gap > 0 ? 'more' : 'less'} than an even pace`;
}
