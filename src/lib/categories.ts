/**
 * Categories: the starting list is Plaid's primary personal-finance categories under friendlier
 * names; the household can rename them and add its own. Transfers, loan payments and income are
 * never spending, so a card payment isn't counted twice and a paycheck doesn't offset spending.
 */
import { z } from 'zod';
import { categoryKeySchema, type TxnRecord } from './plaidSchemas.js';

export type CategoryKind = 'spending' | 'income' | 'transfer';

/**
 * How a spending category sits in the budget (docs/BUDGET_SPEC.md): flexible spending has a
 * monthly limit, a set-aside is a cost that arrives in lumps and is counted over the budget year,
 * and bills are about the same most months.
 */
export const BUDGET_KINDS = ['flexible', 'setAside', 'bills'] as const;
export type BudgetKind = (typeof BUDGET_KINDS)[number];

export const categorySchema = z.object({
  key: categoryKeySchema,
  name: z.string().trim().min(1).max(40),
  kind: z.enum(['spending', 'income', 'transfer']),
  /** Spending categories only. Unset: the starting kind for its key (flexible for your own). */
  budgetKind: z.enum(BUDGET_KINDS).optional(),
});
export type Category = z.infer<typeof categorySchema>;

/** The category for anything Plaid couldn't categorize and nobody has set. */
export const OTHER = 'OTHER';

export const DEFAULT_CATEGORIES: readonly Category[] = [
  { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
  { key: 'GENERAL_MERCHANDISE', name: 'Shopping', kind: 'spending' },
  { key: 'RENT_AND_UTILITIES', name: 'Rent & utilities', kind: 'spending' },
  { key: 'TRANSPORTATION', name: 'Transportation', kind: 'spending' },
  { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
  { key: 'ENTERTAINMENT', name: 'Entertainment', kind: 'spending' },
  { key: 'MEDICAL', name: 'Medical', kind: 'spending' },
  { key: 'PERSONAL_CARE', name: 'Personal care', kind: 'spending' },
  { key: 'HOME_IMPROVEMENT', name: 'Home improvement', kind: 'spending' },
  { key: 'GENERAL_SERVICES', name: 'Services', kind: 'spending' },
  { key: 'GOVERNMENT_AND_NON_PROFIT', name: 'Government & nonprofit', kind: 'spending' },
  { key: 'BANK_FEES', name: 'Bank fees', kind: 'spending' },
  { key: OTHER, name: 'Other', kind: 'spending' },
  { key: 'INCOME', name: 'Income', kind: 'income' },
  { key: 'TRANSFER_IN', name: 'Transfers in', kind: 'transfer' },
  { key: 'TRANSFER_OUT', name: 'Transfers out', kind: 'transfer' },
  { key: 'LOAN_PAYMENTS', name: 'Loan payments', kind: 'transfer' },
  { key: 'LOAN_DISBURSEMENTS', name: 'Loan disbursements', kind: 'transfer' },
];

/** The starting budget kind of the built-in categories that aren't flexible. */
const STARTING_BUDGET_KINDS: Readonly<Record<string, BudgetKind>> = {
  MEDICAL: 'setAside',
  TRAVEL: 'setAside',
  HOME_IMPROVEMENT: 'setAside',
  GOVERNMENT_AND_NON_PROFIT: 'setAside',
  RENT_AND_UTILITIES: 'bills',
};

/** A category's budget kind: the one chosen for it, else its starting kind, else flexible. */
export const budgetKindOf = (category: Pick<Category, 'key' | 'budgetKind'>): BudgetKind =>
  category.budgetKind ?? STARTING_BUDGET_KINDS[category.key] ?? 'flexible';

/** A lookup that also copes with keys no longer in the list (shown by a readable name). */
export function categoryIndex(categories: readonly Category[]) {
  const byKey = new Map(categories.map((c) => [c.key, c]));
  return {
    get(key: string): Category {
      return (
        byKey.get(key) ?? {
          key,
          name: key.charAt(0) + key.slice(1).toLowerCase().replaceAll('_', ' '),
          kind: 'spending',
        }
      );
    },
    isSpending(key: string): boolean {
      return this.get(key).kind === 'spending';
    },
    budgetKind(key: string): BudgetKind {
      return budgetKindOf(this.get(key));
    },
  };
}
export type CategoryIndex = ReturnType<typeof categoryIndex>;

/** The category a transaction counts under: yours (or a rule's), else Plaid's, else Other. */
export function categoryOf(txn: Pick<TxnRecord, 'user' | 'plaid'>): string {
  return txn.user.category ?? txn.plaid.category ?? OTHER;
}

/** Nobody (no rule, no person, not Plaid) has given it a category. */
export function isUncategorized(txn: Pick<TxnRecord, 'user' | 'plaid'>): boolean {
  return txn.user.category === undefined && txn.plaid.category === null && !txn.user.split;
}

/** How a transaction's amount divides across categories: its split parts, or all of it in one. */
export function categoryParts(
  txn: Pick<TxnRecord, 'user' | 'plaid'>,
): { category: string; cents: number }[] {
  return txn.user.split ?? [{ category: categoryOf(txn), cents: txn.plaid.cents }];
}

/** A key for a new custom category, unique among the existing ones. */
export function newCategoryKey(name: string, existing: readonly Category[]): string {
  const base =
    'C_' +
    (name
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toUpperCase()
      .slice(0, 40) || 'CUSTOM');
  const taken = new Set(existing.map((c) => c.key));
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${String(n)}`;
  return key;
}
