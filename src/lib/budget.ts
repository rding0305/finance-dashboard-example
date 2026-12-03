/**
 * Month budgets: what was spent per category, the limit, what's left, what's left per day (days
 * remaining counting today, in New York time) and the pace tick (where spending "should" be by
 * today). Every number the Month screen shows comes from here.
 *
 * Spending is money out, as positive cents. Refunds in a spending category reduce it. Split parts
 * count toward their own categories. Income and transfer categories never count.
 *
 * From December 2026 a category is budgeted by its kind (docs/BUDGET_SPEC.md):
 * - Flexible: a limit for the month, with a daily pace. Nothing carries: what isn't spent is
 *   extra kept that month, and overspending shows that month.
 * - Bills: an amount expected each month. No limit and no pace; the difference is a fact.
 * - Set-aside: a yearly amount, a twelfth added each month. What a month doesn't spend carries
 *   into the next, and overspending comes off it, so a cost every few months (a $500 refill each
 *   quarter) is covered by the quieter months before it. It starts again each November, when
 *   the budget year does.
 * A category's amount is kept per month whatever its kind; a set-aside's yearly amount is twelve
 * of them.
 *
 * A move takes an amount from one flexible line and gives it to another, for one month only
 * (a weekly report proposes them). The limits every screen reads already include the month's
 * moves; `withoutMoves` gives back the limits as they were set, which next month starts from.
 */
import { categoryParts, type BudgetKind, type CategoryIndex } from './categories.js';
import { addMonths, daysInMonth, daysLeftInMonth, monthOf } from './dates.js';
import type { BudgetOwner, Owner } from './commonSchemas.js';
import type { TxnRecord } from './plaidSchemas.js';

/** Limits per category key, in cents, for one month. */
export type Limits = Readonly<Record<string, number>>;
export type OwnerLimits = Record<BudgetOwner, Limits>;

/**
 * Whether the joint limits count toward Combined: only while something is shared (an open account
 * marked joint), or before the two names are set, when the joint budget is the household's only
 * one. Without a joint account they would budget spending that can't happen, so Combined is just
 * the two people's limits added up.
 */
export function jointBudgetInUse(
  accounts: readonly { user: { owner?: Owner | undefined }; closed: boolean }[],
  namesSet: boolean,
): boolean {
  return !namesSet || accounts.some((a) => !a.closed && a.user.owner === 'joint');
}

/** The household (Combined) limits: each person's added up, plus the joint ones if they count. */
export function householdLimits(byOwner: OwnerLimits, withJoint: boolean): Limits {
  const out: Record<string, number> = {};
  const owners: BudgetOwner[] = withJoint ? ['p1', 'p2', 'joint'] : ['p1', 'p2'];
  for (const owner of owners) {
    for (const [key, cents] of Object.entries(byOwner[owner])) out[key] = (out[key] ?? 0) + cents;
  }
  return out;
}

/** An amount moved from one flexible line to another, for the month it's kept under. */
export interface BudgetMove {
  /** Where it came from (a report and its line), so the same move isn't made twice. */
  key: string;
  from: string;
  to: string;
  cents: number;
}

/** Limits with moves applied, keeping any line a move would take below zero as it comes out. */
export function afterMoves(limits: Limits, moves: readonly BudgetMove[]): Record<string, number> {
  const out: Record<string, number> = { ...limits };
  for (const m of moves) {
    out[m.from] = (out[m.from] ?? 0) - m.cents;
    out[m.to] = (out[m.to] ?? 0) + m.cents;
  }
  return out;
}

const positive = (limits: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(limits).filter(([, cents]) => cents > 0));

/** A month's limits in force: the limits as set, with that month's moves. */
export const withMoves = (limits: Limits, moves: readonly BudgetMove[]) =>
  positive(afterMoves(limits, moves));

/** The limits as they were set, from the limits in force and the moves in them. */
export const withoutMoves = (limits: Limits, moves: readonly BudgetMove[]) =>
  positive(
    afterMoves(
      limits,
      moves.map((m) => ({ ...m, from: m.to, to: m.from })),
    ),
  );

/** The month each budget year starts (November), and the first month anything carries from. */
export const BUDGET_YEAR_START_MONTH = 11;
export const ROLLOVER_FROM = '2026-12';
/** The first month categories are budgeted by kind (decision 6 of the spec). */
export const KINDS_FROM = ROLLOVER_FROM;

/** The earlier months of `month`'s budget year, oldest first: their leftovers carry into it. */
export function rolloverMonths(month: string): string[] {
  const year = Number(month.slice(0, 4));
  const start = BUDGET_YEAR_START_MONTH;
  const yearStart = `${String(Number(month.slice(5, 7)) >= start ? year : year - 1)}-${String(start).padStart(2, '0')}`;
  const out: string[] = [];
  for (
    let m = yearStart < ROLLOVER_FROM ? ROLLOVER_FROM : yearStart;
    m < month;
    m = addMonths(m, 1)
  )
    out.push(m);
  return out;
}

/**
 * What carries into `month` for each set-aside category: over the earlier months of its budget
 * year, each month's amount minus that month's spending (negative when it paid out more than was
 * added). A month counts for a category only if it had an amount then. Flexible and bills
 * categories never carry. `limitsFor` gives a month's limits for the same view the transactions
 * are for.
 */
export function carryInto(
  month: string,
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[],
  limitsFor: (month: string) => Limits,
  categories: CategoryIndex,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of rolloverMonths(month)) {
    const spent = spendingByCategory(txns, m, categories);
    for (const [key, limit] of Object.entries(limitsFor(m))) {
      if (limit <= 0 || !categories.isSpending(key)) continue;
      if (categories.budgetKind(key) !== 'setAside') continue;
      out[key] = (out[key] ?? 0) + limit - (spent.get(key) ?? 0);
    }
  }
  return out;
}

export interface BudgetLine {
  category: string;
  name: string;
  spentCents: number;
  /** This month's limit plus what carried in (never below 0). */
  limitCents: number;
  /** What carried in from earlier months of the budget year: negative when they overspent. */
  carriedCents: number;
  leftCents: number;
  /** Left divided by the days remaining (current month only; null when over or not current). */
  perDayCents: number | null;
  /** Where spending would be at an even pace by the end of today. */
  paceCents: number;
  over: boolean;
}

export interface BudgetSummary {
  month: string;
  /** Where "today" falls relative to the month. */
  timing: 'past' | 'current' | 'future';
  /** Days left including today (current month only, else 0). */
  daysLeft: number;
  lines: BudgetLine[];
  /** Spending in categories without a limit (its own row; doesn't count against the limits). */
  unbudgetedCents: number;
  /** Spending in categories that have a limit. */
  budgetedSpentCents: number;
  /** All spending, budgeted or not. */
  totalSpentCents: number;
  totalLimitCents: number;
  /** Limits minus budgeted spending. */
  totalLeftCents: number;
  totalPerDayCents: number | null;
}

/**
 * Every part of a transaction that counts as spending in a month, with the amount it adds
 * (positive = spent; a refund is negative). The one place that decides what counts: category totals
 * are built from these, and the Month screen lists them under each category, so a list always adds
 * up to its total.
 */
export function spendingParts<T extends Pick<TxnRecord, 'user' | 'plaid'>>(
  txns: readonly T[],
  month: string,
  categories: CategoryIndex,
): { txn: T; category: string; spentCents: number }[] {
  const out: { txn: T; category: string; spentCents: number }[] = [];
  for (const txn of txns) {
    if (monthOf(txn.plaid.date) !== month) continue;
    for (const part of categoryParts(txn)) {
      if (categories.isSpending(part.category)) {
        out.push({ txn, category: part.category, spentCents: -part.cents });
      }
    }
  }
  return out;
}

/** Spending per category for one month (positive = spent; refunds reduce it). */
export function spendingByCategory(
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[],
  month: string,
  categories: CategoryIndex,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const part of spendingParts(txns, month, categories)) {
    out.set(part.category, (out.get(part.category) ?? 0) + part.spentCents);
  }
  return out;
}

function perDay(leftCents: number, daysLeft: number): number | null {
  if (daysLeft <= 0 || leftCents <= 0) return null;
  return Math.floor(leftCents / daysLeft);
}

export function budgetSummary(input: {
  month: string;
  today: string;
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[];
  limits: Limits;
  categories: CategoryIndex;
  /** What carries in per category (carryInto); none when left out. */
  carry?: Readonly<Record<string, number>>;
}): BudgetSummary {
  const { month, today, txns, limits: base, categories, carry = {} } = input;
  const thisMonth = monthOf(today);
  const timing = month < thisMonth ? 'past' : month > thisMonth ? 'future' : 'current';
  const days = daysInMonth(month);
  const daysLeft = timing === 'current' ? daysLeftInMonth(today) : 0;
  // How far through the month we are by the end of today.
  const elapsed = timing === 'past' ? 1 : timing === 'future' ? 0 : (days - daysLeft + 1) / days;

  const spent = spendingByCategory(txns, month, categories);
  const lines: BudgetLine[] = Object.entries(base)
    .filter(([key, limit]) => limit > 0 && categories.isSpending(key))
    .map(([key, baseLimit]) => {
      const carriedCents = carry[key] ?? 0;
      const limit = Math.max(0, baseLimit + carriedCents);
      const spentCents = spent.get(key) ?? 0;
      const leftCents = limit - spentCents;
      return {
        category: key,
        name: categories.get(key).name,
        spentCents,
        limitCents: limit,
        carriedCents,
        leftCents,
        perDayCents: timing === 'current' ? perDay(leftCents, daysLeft) : null,
        paceCents: Math.round(limit * elapsed),
        over: spentCents > limit,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const budgeted = new Set(lines.map((l) => l.category));
  let unbudgetedCents = 0;
  let totalSpentCents = 0;
  for (const [key, cents] of spent) {
    totalSpentCents += cents;
    if (!budgeted.has(key)) unbudgetedCents += cents;
  }
  const totalLimitCents = lines.reduce((sum, l) => sum + l.limitCents, 0);
  const budgetedSpentCents = totalSpentCents - unbudgetedCents;
  const totalLeftCents = totalLimitCents - budgetedSpentCents;
  return {
    month,
    timing,
    daysLeft,
    lines,
    unbudgetedCents,
    budgetedSpentCents,
    totalSpentCents,
    totalLimitCents,
    totalLeftCents,
    totalPerDayCents: timing === 'current' ? perDay(totalLeftCents, daysLeft) : null,
  };
}

/** A bills category in one month: what was expected against what was paid. */
export interface BillLine {
  category: string;
  name: string;
  expectedCents: number;
  paidCents: number;
  /** Paid less expected: positive is more than expected. */
  differenceCents: number;
}

/** A set-aside category: a running count over the budget year, not a limit for the month. */
export interface SetAsideLine {
  category: string;
  name: string;
  /** This month's amount: a twelfth of the yearly one. */
  monthlyCents: number;
  yearlyCents: number;
  /** How many months of this budget year have added to it, this one included. */
  months: number;
  /** Added over those months. */
  addedCents: number;
  /** Spent over the same months. */
  spentCents: number;
  spentThisMonthCents: number;
  /** Added less spent: negative when it has paid out more than was added so far. */
  insideCents: number;
}

export interface KindBudget {
  /**
   * The flexible lines and their totals, which the headline and the daily allowance come from.
   * `unbudgetedCents` and `totalSpentCents` cover every category, whatever its kind.
   */
  flexible: BudgetSummary;
  bills: BillLine[];
  setAsides: SetAsideLine[];
}

/** A month's budget by kind: flexible lines, bills and set-asides (the Month screen from December 2026). */
export function budgetByKind(input: {
  month: string;
  today: string;
  txns: readonly Pick<TxnRecord, 'user' | 'plaid'>[];
  /** A month's limits, for the same view the transactions are for. */
  limitsFor: (month: string) => Limits;
  categories: CategoryIndex;
}): KindBudget {
  const { month, today, txns, limitsFor, categories } = input;
  const amounts = Object.entries(limitsFor(month)).filter(
    ([key, cents]) => cents > 0 && categories.isSpending(key),
  );
  const ofKind = (kind: BudgetKind) =>
    amounts.filter(([key]) => categories.budgetKind(key) === kind);
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
  const spent = spendingByCategory(txns, month, categories);

  const flexible = budgetSummary({
    month,
    today,
    txns,
    limits: Object.fromEntries(ofKind('flexible')),
    categories,
  });
  const set = new Set(amounts.map(([key]) => key));
  let unbudgetedCents = 0;
  for (const [key, cents] of spent) if (!set.has(key)) unbudgetedCents += cents;

  const bills = ofKind('bills')
    .map(([key, expectedCents]): BillLine => {
      const paidCents = spent.get(key) ?? 0;
      return {
        category: key,
        name: categories.get(key).name,
        expectedCents,
        paidCents,
        differenceCents: paidCents - expectedCents,
      };
    })
    .sort(byName);

  const yearSoFar = [...rolloverMonths(month), month];
  const spentIn = new Map(yearSoFar.map((m) => [m, spendingByCategory(txns, m, categories)]));
  const setAsides = ofKind('setAside')
    .map(([key, monthlyCents]): SetAsideLine => {
      let months = 0;
      let addedCents = 0;
      let spentCents = 0;
      for (const m of yearSoFar) {
        const amount = limitsFor(m)[key] ?? 0;
        if (amount <= 0) continue;
        months += 1;
        addedCents += amount;
        spentCents += spentIn.get(m)?.get(key) ?? 0;
      }
      return {
        category: key,
        name: categories.get(key).name,
        monthlyCents,
        yearlyCents: monthlyCents * 12,
        months,
        addedCents,
        spentCents,
        spentThisMonthCents: spent.get(key) ?? 0,
        insideCents: addedCents - spentCents,
      };
    })
    .sort(byName);

  return { flexible: { ...flexible, unbudgetedCents }, bills, setAsides };
}

/**
 * A set-aside's yearly amount as a person types it, to the amount kept for each month: a twelfth,
 * to the cent. And back: twelve of them, shown as the whole dollars typed when the twelfths
 * don't divide evenly ($1,000 a year is $83.33 a month, which is $999.96).
 */
export const monthlyFromYearly = (yearlyCents: number): number => Math.round(yearlyCents / 12);
export function yearlyFromMonthly(monthlyCents: number): number {
  const exact = monthlyCents * 12;
  const whole = Math.round(exact / 100) * 100;
  return Math.abs(exact - whole) <= 6 ? whole : exact;
}
