/**
 * Ordering and filtering for the Regression Explorer's row table: each row with its rank (by
 * fitted value, #1 the highest), badges and tags; sorting by any column; a search on the row's
 * name; and one filter at a time by tag (e.g. Held) or badge label. Pure.
 */
import type { FittedRow } from '../../lib/regression';
import type { Badge } from './regressionBadges';

export type RowSortKey = 'rank' | 'row' | 'actual' | 'fitted' | 'residual' | 'badges';
export interface RowSort {
  key: RowSortKey;
  desc: boolean;
}

/** Fitted, highest first: #1 at the top. */
export const DEFAULT_ROW_SORT: RowSort = { key: 'fitted', desc: true };

/** The direction a column sorts in when first clicked: names and ranks up, numbers down. */
export const firstDirectionDesc = (key: RowSortKey) =>
  key !== 'rank' && key !== 'row' && key !== 'badges';

export interface TableRow {
  /** Place in the fit's rows. */
  index: number;
  row: FittedRow;
  rank: number;
  badges: readonly Badge[];
  tags: readonly string[];
}

/** One filter at a time: everything, a tag (from the data), or a badge label. */
export type RowFilter = { kind: 'all' } | { kind: 'tag' | 'badge'; label: string };

const badgeText = (r: TableRow) => r.badges.map((b) => b.label).join(', ');

/** Rows in the chosen order; ties keep the fit's order. Rows without badges sort last either way. */
export function orderRows(rows: readonly TableRow[], sort: RowSort): TableRow[] {
  const sign = sort.desc ? -1 : 1;
  const by = (a: TableRow, b: TableRow): number => {
    switch (sort.key) {
      case 'rank':
        return sign * (a.rank - b.rank);
      case 'row':
        return sign * a.row.rowLabel.localeCompare(b.row.rowLabel, 'en', { numeric: true });
      case 'badges': {
        const x = badgeText(a);
        const y = badgeText(b);
        if (!x || !y) return (x ? 0 : 1) - (y ? 0 : 1);
        return sign * x.localeCompare(y, 'en');
      }
      default:
        return sign * (a.row[sort.key] - b.row[sort.key]);
    }
  };
  return [...rows].sort((a, b) => by(a, b) || a.index - b.index);
}

/** Rows whose name contains the search (any case) and that pass the filter. */
export function filterRows(
  rows: readonly TableRow[],
  query: string,
  filter: RowFilter,
): TableRow[] {
  const q = query.trim().toLocaleLowerCase();
  return rows.filter((r) => {
    if (q && !r.row.rowLabel.toLocaleLowerCase().includes(q)) return false;
    if (filter.kind === 'tag') return r.tags.includes(filter.label);
    if (filter.kind === 'badge') return r.badges.some((b) => b.label === filter.label);
    return true;
  });
}

/** The filter pills: All, each tag some row has, then each badge label configured. */
export function filterOptions(
  rows: readonly TableRow[],
  badgeLabels: readonly string[],
): RowFilter[] {
  const tags = [...new Set(rows.flatMap((r) => r.tags))];
  return [
    { kind: 'all' },
    ...tags.map((label) => ({ kind: 'tag' as const, label })),
    ...[...new Set(badgeLabels)].map((label) => ({ kind: 'badge' as const, label })),
  ];
}
