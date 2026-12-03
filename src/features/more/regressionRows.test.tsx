import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROW_SORT,
  filterOptions,
  filterRows,
  firstDirectionDesc,
  orderRows,
  type TableRow,
} from './regressionRows';

const make = (
  label: string,
  fitted: number,
  residual: number,
  rank: number,
  badges: string[] = [],
  tags: string[] = [],
  index = 0,
): TableRow => ({
  index,
  row: { rowLabel: label, actual: fitted + residual, fitted, residual },
  rank,
  badges: badges.map((b) => ({ label: b, tone: 'pine' as const })),
  tags,
});

const rows = [
  make('NVDA', 10, 2, 3, [], [], 0),
  make('COXX', 30, -1, 1, ['Buy'], ['Held'], 1),
  make('aapl', 20, 5, 2, ['Trim'], [], 2),
  make('BRK.B', 5, 0, 4, ['Buy', 'Trim'], [], 3),
];
const labels = (list: TableRow[]) => list.map((r) => r.row.rowLabel);

describe('row table ordering', () => {
  it('starts with fitted, highest first, which is rank #1 first', () => {
    expect(labels(orderRows(rows, DEFAULT_ROW_SORT))).toEqual(['COXX', 'aapl', 'NVDA', 'BRK.B']);
    expect(labels(orderRows(rows, { key: 'rank', desc: false }))).toEqual(
      labels(orderRows(rows, DEFAULT_ROW_SORT)),
    );
  });

  it('sorts by any column either way', () => {
    expect(labels(orderRows(rows, { key: 'row', desc: false }))).toEqual([
      'aapl',
      'BRK.B',
      'COXX',
      'NVDA',
    ]);
    expect(labels(orderRows(rows, { key: 'residual', desc: true }))).toEqual([
      'aapl',
      'NVDA',
      'BRK.B',
      'COXX',
    ]);
    expect(labels(orderRows(rows, { key: 'actual', desc: false }))).toEqual([
      'BRK.B',
      'NVDA',
      'aapl',
      'COXX',
    ]);
  });

  it('sorts by badges, rows without any last either way', () => {
    expect(labels(orderRows(rows, { key: 'badges', desc: false }))).toEqual([
      'COXX',
      'BRK.B',
      'aapl',
      'NVDA',
    ]);
    expect(labels(orderRows(rows, { key: 'badges', desc: true }))).toEqual([
      'aapl',
      'BRK.B',
      'COXX',
      'NVDA',
    ]);
  });

  it('sorts names and ranks up first, numbers down first', () => {
    expect(firstDirectionDesc('rank')).toBe(false);
    expect(firstDirectionDesc('row')).toBe(false);
    expect(firstDirectionDesc('fitted')).toBe(true);
    expect(firstDirectionDesc('residual')).toBe(true);
  });
});

describe('row table filtering', () => {
  it('searches row names in any case, and filters by tag or badge', () => {
    expect(labels(filterRows(rows, 'co', { kind: 'all' }))).toEqual(['COXX']);
    expect(labels(filterRows(rows, ' AAP ', { kind: 'all' }))).toEqual(['aapl']);
    expect(labels(filterRows(rows, '', { kind: 'tag', label: 'Held' }))).toEqual(['COXX']);
    expect(labels(filterRows(rows, '', { kind: 'badge', label: 'Trim' }))).toEqual([
      'aapl',
      'BRK.B',
    ]);
    expect(filterRows(rows, 'nvda', { kind: 'badge', label: 'Buy' })).toEqual([]);
  });

  it('offers All, the tags rows have, and every configured badge label', () => {
    expect(filterOptions(rows, ['Buy', 'Trim', 'Watch', 'Buy'])).toEqual([
      { kind: 'all' },
      { kind: 'tag', label: 'Held' },
      { kind: 'badge', label: 'Buy' },
      { kind: 'badge', label: 'Trim' },
      { kind: 'badge', label: 'Watch' },
    ]);
    expect(filterOptions([], [])).toEqual([{ kind: 'all' }]);
  });
});
