/**
 * The monthly summary's numbers: income, spending and net; the budget; top merchants; recurring
 * and unusual charges; balances. Built from the same tested functions as the screens.
 *
 * From December 2026 the budget is by kind, as on Month: `kinds` holds the flexible lines, bills
 * and set-asides, and `budget` is the flexible part (its spending totals still cover everything).
 */
import {
  budgetByKind,
  budgetSummary,
  KINDS_FROM,
  type BudgetSummary,
  type KindBudget,
  type Limits,
} from './budget.js';
import { categoryParts, type CategoryIndex } from './categories.js';
import { daysInMonth, monthOf } from './dates.js';
import {
  findRecurring,
  findUnusual,
  merchantKey,
  type IdTxn,
  type Recurring,
  type Unusual,
} from './insights.js';
import { netWorth, type NetWorth } from './networth.js';
import type { AccountRecord } from './plaidSchemas.js';

export interface MonthSummary {
  month: string;
  incomeCents: number;
  spendingCents: number;
  /** Income minus spending (transfers and loan payments excluded from both). */
  netCents: number;
  budget: BudgetSummary;
  /** The budget by kind; null for a month before December 2026. */
  kinds: KindBudget | null;
  topMerchants: { merchant: string; cents: number; count: number }[];
  recurring: Recurring[];
  unusual: Unusual[];
  worth: NetWorth;
}

export function monthSummary(input: {
  month: string;
  today: string;
  txns: readonly IdTxn[];
  /** A month's limits, for the same view the transactions are for. */
  limitsFor: (month: string) => Limits;
  categories: CategoryIndex;
  accounts: readonly AccountRecord[];
  unusualThresholdCents: number;
}): MonthSummary {
  const { month, today, txns, limitsFor, categories } = input;
  const inMonth = txns.filter((t) => monthOf(t.data.plaid.date) === month);

  let incomeCents = 0;
  for (const t of inMonth) {
    for (const part of categoryParts(t.data)) {
      if (categories.get(part.category).kind === 'income') incomeCents += part.cents;
    }
  }

  const records = txns.map((t) => t.data);
  const kinds =
    month >= KINDS_FROM
      ? budgetByKind({ month, today, txns: records, limitsFor, categories })
      : null;
  const budget =
    kinds?.flexible ??
    budgetSummary({ month, today, txns: records, limits: limitsFor(month), categories });

  const merchants = new Map<string, { merchant: string; cents: number; count: number }>();
  for (const t of inMonth) {
    const spent = categoryParts(t.data)
      .filter((p) => categories.isSpending(p.category))
      .reduce((s, p) => s - p.cents, 0);
    if (spent <= 0) continue;
    const key = merchantKey(t.data);
    const entry = merchants.get(key) ?? {
      merchant: t.data.plaid.merchant ?? t.data.plaid.name,
      cents: 0,
      count: 0,
    };
    entry.cents += spent;
    entry.count++;
    merchants.set(key, entry);
  }
  const topMerchants = [...merchants.values()]
    .sort((a, b) => b.cents - a.cents || a.merchant.localeCompare(b.merchant))
    .slice(0, 5);

  // Recurring as of the month's end (or today, for the current month).
  const monthEnd = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
  const asOf = monthEnd < today ? monthEnd : today;
  const recurring = findRecurring(
    txns.filter((t) => t.data.plaid.date <= asOf).map((t) => t.data),
    asOf,
  );
  const unusual = findUnusual(
    txns.filter((t) => t.data.plaid.date <= monthEnd),
    { since: `${month}-01`, thresholdCents: input.unusualThresholdCents, categories },
  );

  return {
    month,
    incomeCents,
    spendingCents: budget.totalSpentCents,
    netCents: incomeCents - budget.totalSpentCents,
    budget,
    kinds,
    topMerchants,
    recurring,
    unusual,
    worth: netWorth(input.accounts),
  };
}
