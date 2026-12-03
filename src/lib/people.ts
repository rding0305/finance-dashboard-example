/**
 * The person switcher: whose money a screen shows. Each account has an owner (one of the two
 * people, or joint); a person's view holds only their own accounts and those accounts'
 * transactions, so the two people's views never count the same money twice. Joint accounts, and
 * accounts nobody owns yet, show in Combined only.
 */
import type { People } from './commonSchemas.js';
import type { AccountRow, DataResponse } from './dataSchemas.js';

export type View = 'combined' | 'p1' | 'p2';
export const VIEWS: readonly View[] = ['p1', 'p2', 'combined'];

export function isView(value: unknown): value is View {
  return value === 'p1' || value === 'p2' || value === 'combined';
}

/** The person's name, or "Combined" (also when the names aren't set yet). */
export function viewName(view: View, people: People | null): string {
  return view === 'combined' || !people ? 'Combined' : people[view];
}

/**
 * The data one view shows. Combined is everything, unchanged. A person's view narrows accounts
 * and transactions; banks, categories, rules and budgets stay as they are (banks so a bank that
 * needs reconnecting is still flagged; budgets because they're household-wide).
 */
export function scopeData(data: DataResponse, view: View): DataResponse {
  if (view === 'combined') return data;
  const accounts = data.accounts.filter((a) => a.user.owner === view);
  const ids = new Set(accounts.map((a) => a.id));
  return {
    ...data,
    accounts,
    transactions: data.transactions.filter((t) => ids.has(t.data.plaid.accountId)),
  };
}

/** Open accounts nobody owns yet: they show only in Combined until someone picks an owner. */
export function unownedAccounts(accounts: readonly AccountRow[]): number {
  return accounts.filter((a) => !a.closed && a.user.owner === undefined).length;
}
