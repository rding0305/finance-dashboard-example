/**
 * The saving target (docs/BUDGET_SPEC.md): what the household means to keep each month, the money
 * that leaves for flexible spending, and the two checks against it. Every number the Month
 * screen's "Saving target" section shows comes from here.
 *
 *   Regular take-home - saving target - required loan payments - bills expected - set-asides
 *     = flexible total
 *
 * Kept in a month is income less all spending less required loan payments. Money moved to savings,
 * put toward a goal or paid on a card is a transfer, so it's in neither side.
 */
import { rolloverMonths, spendingByCategory, type Limits } from './budget.js';
import { categoryParts, type BudgetKind, type CategoryIndex } from './categories.js';
import { daysInMonth, monthOf } from './dates.js';
import { findPaychecks, takeHomePerMonth, type Paycheck } from './paychecks.js';
import type { TxnRecord } from './plaidSchemas.js';

type Txn = Pick<TxnRecord, 'user' | 'plaid'>;

/** The first month the saving target counts for (decision 6). */
export const SAVING_TARGET_FROM = '2026-12';

interface LoanAccount {
  closed: boolean;
  plaid: { type: string };
  manual?: { minimumCents?: number | undefined } | undefined;
}

/**
 * Required loan payments a month: the payment typed on each open loan added by hand. A card's
 * typed minimum isn't one: what the card bought was already counted as spending.
 */
export const isRequiredLoan = (a: LoanAccount): boolean =>
  !a.closed && a.plaid.type === 'loan' && (a.manual?.minimumCents ?? 0) > 0;

export function requiredLoanPayments(accounts: readonly LoanAccount[]): {
  cents: number;
  loans: number;
} {
  const typed = accounts.filter(isRequiredLoan);
  return {
    cents: typed.reduce((s, a) => s + (a.manual?.minimumCents ?? 0), 0),
    loans: typed.length,
  };
}

/**
 * Regular take-home as it stood in `month`: the paychecks found from everything up to the
 * month's last day (an earlier month) or today (this month, or one still to come), each spread
 * over a year. A month still to come is read as of today, as a report's facts read it: as of its
 * own last day, pay that is arriving on time would look as if it had stopped. (Month doesn't show
 * months ahead, so only a caller planning for next month meets this.)
 */
export function regularTakeHome(
  txns: readonly Txn[],
  month: string,
  today: string,
  categories: CategoryIndex,
): { cents: number; paychecks: Paycheck[] } {
  const monthEnd = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
  const asOf = monthEnd < today ? monthEnd : today;
  const paychecks = findPaychecks(
    txns.filter((t) => t.plaid.date <= asOf),
    asOf,
    categories,
  );
  return { cents: takeHomePerMonth(paychecks), paychecks };
}

/** A month's limits added up by budget kind (spending categories with a limit only). */
export function limitsByKind(
  limits: Limits,
  categories: CategoryIndex,
): Record<BudgetKind, number> {
  const out: Record<BudgetKind, number> = { flexible: 0, setAside: 0, bills: 0 };
  for (const [key, cents] of Object.entries(limits)) {
    if (cents > 0 && categories.isSpending(key)) out[categories.budgetKind(key)] += cents;
  }
  return out;
}

export interface FlexiblePlan {
  takeHomeCents: number;
  targetCents: number;
  loanCents: number;
  /** The amounts set on bills categories: what they're expected to come to. */
  billsCents: number;
  /** The monthly amounts set on set-aside categories. */
  setAsideCents: number;
  /** Take-home less the target, loans, bills and set-asides. Negative: they don't fit. */
  flexibleTotalCents: number;
  /** The limits on flexible categories, added up. */
  flexibleLimitsCents: number;
  /** Flexible total less those limits: positive isn't given to any line, negative is too much. */
  unassignedCents: number;
}

export function flexiblePlan(input: {
  takeHomeCents: number;
  targetCents: number;
  loanCents: number;
  /** The household's limits for the month, before anything carried in. */
  limits: Limits;
  categories: CategoryIndex;
}): FlexiblePlan {
  const { takeHomeCents, targetCents, loanCents } = input;
  const byKind = limitsByKind(input.limits, input.categories);
  const flexibleTotalCents =
    takeHomeCents - targetCents - loanCents - byKind.bills - byKind.setAside;
  return {
    takeHomeCents,
    targetCents,
    loanCents,
    billsCents: byKind.bills,
    setAsideCents: byKind.setAside,
    flexibleTotalCents,
    flexibleLimitsCents: byKind.flexible,
    unassignedCents: flexibleTotalCents - byKind.flexible,
  };
}

export interface MonthKept {
  month: string;
  incomeCents: number;
  /** Spending by budget kind; a category without a limit counts under its kind all the same. */
  spentCents: Record<BudgetKind, number>;
  loanCents: number;
  /** Income less bills, flexible spending and loan payments: what's left before set-asides. */
  leftCents: number;
  /** The target plus the month's set-aside amounts: what has to be left. */
  neededCents: number;
  /** Left less needed: positive is above the target, negative is short. */
  aboveCents: number;
  /** Income less all spending (set-asides included) less loan payments. */
  keptCents: number;
}

/** One month against the target (section 5's monthly check), and what was actually kept. */
export function monthKept(input: {
  month: string;
  txns: readonly Txn[];
  categories: CategoryIndex;
  loanCents: number;
  targetCents: number;
  /** The month's set-aside amounts. */
  setAsideCents: number;
}): MonthKept {
  const { month, txns, categories, loanCents } = input;
  const spentCents: Record<BudgetKind, number> = { flexible: 0, setAside: 0, bills: 0 };
  for (const [key, cents] of spendingByCategory(txns, month, categories)) {
    spentCents[categories.budgetKind(key)] += cents;
  }
  let incomeCents = 0;
  for (const t of txns) {
    if (monthOf(t.plaid.date) !== month) continue;
    for (const part of categoryParts(t)) {
      if (categories.get(part.category).kind === 'income') incomeCents += part.cents;
    }
  }
  const leftCents = incomeCents - spentCents.bills - spentCents.flexible - loanCents;
  const neededCents = input.targetCents + input.setAsideCents;
  return {
    month,
    incomeCents,
    spentCents,
    loanCents,
    leftCents,
    neededCents,
    aboveCents: leftCents - neededCents,
    keptCents: leftCents - spentCents.setAside,
  };
}

/**
 * The finished months of `month`'s budget year that the target counts for, oldest first, up to
 * and including `month` itself once it's over.
 */
export function finishedTargetMonths(month: string, thisMonth: string): string[] {
  return [...rolloverMonths(month), month].filter((m) => m >= SAVING_TARGET_FROM && m < thisMonth);
}

export interface YearKept {
  months: string[];
  /** What was actually kept over those months, every dollar of spending counted. */
  keptCents: number;
  /** The target times the number of months. */
  targetCents: number;
  aboveCents: number;
}

/** The budget year so far (section 5's second check): no adjustments, so nothing can hide. */
export function yearKept(months: readonly MonthKept[], targetCents: number): YearKept {
  const keptCents = months.reduce((s, m) => s + m.keptCents, 0);
  const total = targetCents * months.length;
  return {
    months: months.map((m) => m.month),
    keptCents,
    targetCents: total,
    aboveCents: keptCents - total,
  };
}
