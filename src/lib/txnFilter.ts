/**
 * Search and filters for the Transactions screen, in one pure, tested place. Results are newest
 * first; pending charges sort above posted ones on the same day.
 */
import { categoryParts, isUncategorized } from './categories.js';
import type { TxnRecord } from './plaidSchemas.js';

export interface TxnFilter {
  /** Matches description, merchant and notes, ignoring case. */
  search?: string | undefined;
  accountId?: string | undefined;
  /** Matches the transaction's category, or any part of a split. */
  category?: string | undefined;
  /** Inclusive YYYY-MM-DD bounds. */
  from?: string | undefined;
  to?: string | undefined;
  uncategorizedOnly?: boolean | undefined;
}

export interface TxnRow {
  id: string;
  data: TxnRecord;
}

function matchesSearch(txn: TxnRecord, needle: string): boolean {
  const hay = [txn.plaid.name, txn.plaid.merchant ?? '', txn.user.notes ?? '']
    .join('\n')
    .toLocaleLowerCase('en-US');
  return hay.includes(needle);
}

export function filterTxns(rows: readonly TxnRow[], filter: TxnFilter): TxnRow[] {
  const needle = filter.search?.trim().toLocaleLowerCase('en-US') ?? '';
  return rows
    .filter(({ data }) => {
      if (needle && !matchesSearch(data, needle)) return false;
      if (filter.accountId && data.plaid.accountId !== filter.accountId) return false;
      if (filter.category && !categoryParts(data).some((p) => p.category === filter.category)) {
        return false;
      }
      if (filter.from && data.plaid.date < filter.from) return false;
      if (filter.to && data.plaid.date > filter.to) return false;
      if (filter.uncategorizedOnly && !isUncategorized(data)) return false;
      return true;
    })
    .sort(
      (a, b) =>
        b.data.plaid.date.localeCompare(a.data.plaid.date) ||
        Number(b.data.plaid.pending) - Number(a.data.plaid.pending) ||
        a.data.plaid.name.localeCompare(b.data.plaid.name) ||
        a.id.localeCompare(b.id),
    );
}

/** Group sorted rows by date, keeping order. */
export function groupByDate(rows: readonly TxnRow[]): { date: string; rows: TxnRow[] }[] {
  const groups: { date: string; rows: TxnRow[] }[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last?.date === row.data.plaid.date) last.rows.push(row);
    else groups.push({ date: row.data.plaid.date, rows: [row] });
  }
  return groups;
}
